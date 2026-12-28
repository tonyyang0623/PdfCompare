import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import {
  extractPageDiffs,
  preparePagePair,
  rankGlobalDiffs,
  type CvModule,
} from '../src/core/cvDiff';
import { openPdfDocument, renderPdfPageToRgba } from '../src/core/pdfRenderCore';
import {
  DEFAULT_COMPARE_PARAMS,
  type NormalizedBox,
  type PagePairMeta,
  type RawPageDiff,
} from '../src/core/types';

interface GroundTruthEdit {
  name: string;
  pageIndex: number;
  box: NormalizedBox;
  kind?: 'diff' | 'extra-left' | 'extra-right';
  major: boolean;
}

interface GroundTruthSuite {
  name: string;
  left: string;
  right: string;
  edits: GroundTruthEdit[];
  expectMinTop10?: number;
  expectedAngleDeg?: number;
  maxFalsePositives?: number;
  maxTotalDiffs?: number;
  expectZeroDiffPages?: number[];
  expectExactPageCounts: [number, number];
}

const TEST_DATA_DIR = path.resolve(__dirname, '..', 'test-data');
const gtRaw = JSON.parse(fs.readFileSync(path.join(TEST_DATA_DIR, 'ground_truth.json'), 'utf-8'));
const suites: GroundTruthSuite[] = gtRaw.suites;

function boxOverlapArea(a: NormalizedBox, b: NormalizedBox): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

function boxesMatch(det: NormalizedBox, gt: NormalizedBox): boolean {
  const inter = boxOverlapArea(det, gt);
  if (inter <= 0) return false;
  const gtArea = Math.max(1e-6, gt.w * gt.h);
  const detArea = Math.max(1e-6, det.w * det.h);
  // Consider matched if overlap covers at least 20% of GT OR 25% of detected box
  return inter / gtArea >= 0.2 || inter / detArea >= 0.25;
}

let cv: CvModule;

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const mod = require('@techstark/opencv-js');
  if (mod && typeof mod.then === 'function') {
    await new Promise<void>((resolve, reject) => {
      mod.then((resolved: CvModule) => {
        cv = resolved;
        resolve();
      }, reject);
    });
  } else {
    cv = mod;
  }
});

function runSuite(suite: GroundTruthSuite) {
  const leftBytes = new Uint8Array(fs.readFileSync(path.join(TEST_DATA_DIR, suite.left)));
  const rightBytes = new Uint8Array(fs.readFileSync(path.join(TEST_DATA_DIR, suite.right)));

  const leftOpen = openPdfDocument(mupdf, leftBytes);
  const rightOpen = openPdfDocument(mupdf, rightBytes);
  expect(leftOpen.result.status).toBe('ok');
  expect(rightOpen.result.status).toBe('ok');
  const leftDoc = leftOpen.doc!;
  const rightDoc = rightOpen.doc!;

  try {
    const leftCount = leftDoc.countPages();
    const rightCount = rightDoc.countPages();
    expect([leftCount, rightCount]).toEqual(suite.expectExactPageCounts);

    const totalPages = Math.max(leftCount, rightCount);
    const pageMetas: PagePairMeta[] = [];
    const pageDiffLists: RawPageDiff[][] = [];

    for (let i = 0; i < totalPages; i++) {
      const hasLeft = i < leftCount;
      const hasRight = i < rightCount;

      if (hasLeft && hasRight) {
        const lPage = renderPdfPageToRgba(mupdf, leftDoc, i, DEFAULT_COMPARE_PARAMS.dpi);
        const rPage = renderPdfPageToRgba(mupdf, rightDoc, i, DEFAULT_COMPARE_PARAMS.dpi);
        const prepared = preparePagePair(
          cv,
          i,
          lPage.rgba,
          lPage.width,
          lPage.height,
          rPage.rgba,
          rPage.width,
          rPage.height,
          DEFAULT_COMPARE_PARAMS.dpi,
        );
        const rawDiffs = extractPageDiffs(cv, prepared, DEFAULT_COMPARE_PARAMS);
        pageDiffLists.push(rawDiffs);
        pageMetas.push({
          pageIndex: i,
          status: 'matched',
          leftWidth: lPage.width,
          leftHeight: lPage.height,
          rightWidth: rPage.width,
          rightHeight: rPage.height,
          alignment: prepared.alignment,
        });
      } else if (hasLeft) {
        const lPage = renderPdfPageToRgba(mupdf, leftDoc, i, DEFAULT_COMPARE_PARAMS.dpi);
        pageMetas.push({
          pageIndex: i,
          status: 'extra-left',
          leftWidth: lPage.width,
          leftHeight: lPage.height,
          rightWidth: 0,
          rightHeight: 0,
          alignment: null,
        });
      } else {
        const rPage = renderPdfPageToRgba(mupdf, rightDoc, i, DEFAULT_COMPARE_PARAMS.dpi);
        pageMetas.push({
          pageIndex: i,
          status: 'extra-right',
          leftWidth: 0,
          leftHeight: 0,
          rightWidth: rPage.width,
          rightHeight: rPage.height,
          alignment: null,
        });
      }
    }

    const ranked = rankGlobalDiffs(pageDiffLists, pageMetas);
    return { pageMetas, ranked };
  } finally {
    leftDoc.destroy();
    rightDoc.destroy();
  }
}

describe('PDF visual comparison engine (ground truth)', () => {
  it('01_digital_contract: detects major edits and ranks global Top 10', () => {
    const suite = suites.find((s) => s.name === '01_digital_contract')!;
    const { pageMetas, ranked } = runSuite(suite);

    console.log(
      '[01_digital_contract] total:',
      ranked.totalCount,
      'top10:',
      ranked.top10Diffs.map((d) => `#${d.rank} p${d.pageIndex + 1} score=${Math.round(d.score)} px=${d.changedPixels}`),
      'alignments:',
      pageMetas.map((m) => m.alignment?.method),
    );

    expect(ranked.top10Diffs.length).toBe(suite.expectMinTop10 ?? 10);

    // Every major ground-truth edit must overlap at least one detected diff
    const majorEdits = suite.edits.filter((e) => e.major);
    const missedMajor: string[] = [];
    for (const gt of majorEdits) {
      const matched = ranked.allDiffs.some(
        (d) => d.pageIndex === gt.pageIndex && boxesMatch(d.leftBox, gt.box),
      );
      if (!matched) missedMajor.push(gt.name);
    }
    expect(missedMajor).toEqual([]);

    // The largest paragraph rewrite and notice box should be in Top 5
    const top5 = ranked.top10Diffs.slice(0, 5);
    const paraGt = suite.edits.find((e) => e.name === 'p1_paragraph_rewrite')!;
    const noticeGt = suite.edits.find((e) => e.name === 'p1_added_notice_box')!;
    expect(top5.some((d) => d.pageIndex === paraGt.pageIndex && boxesMatch(d.leftBox, paraGt.box))).toBe(true);
    expect(top5.some((d) => d.pageIndex === noticeGt.pageIndex && boxesMatch(d.leftBox, noticeGt.box))).toBe(true);
  });

  it('02_scanned_skew: aligns skewed scan (+1.8 deg), suppresses dust, detects all 5 edits', () => {
    const suite = suites.find((s) => s.name === '02_scanned_skew')!;
    const { pageMetas, ranked } = runSuite(suite);

    console.log(
      '[02_scanned_skew] total:',
      ranked.totalCount,
      'alignments:',
      pageMetas.map((m) => ({
        p: m.pageIndex + 1,
        method: m.alignment?.method,
        angle: m.alignment?.angleDeg.toFixed(2),
        nccB: m.alignment?.nccBefore.toFixed(3),
        nccA: m.alignment?.nccAfter.toFixed(3),
      })),
      'diffs:',
      ranked.allDiffs.map((d) => `#${d.rank} p${d.pageIndex + 1} (${d.leftBox.x.toFixed(2)},${d.leftBox.y.toFixed(2)},${d.leftBox.w.toFixed(2)},${d.leftBox.h.toFixed(2)}) px=${d.changedPixels}`),
    );

    for (const meta of pageMetas) {
      expect(meta.alignment?.applied).toBe(true);
      expect(meta.alignment!.nccAfter).toBeGreaterThan(meta.alignment!.nccBefore);
      // Note: warping Right onto Left reverses the +1.8 deg skew -> angleDeg ~ -1.8 deg
      expect(Math.abs(Math.abs(meta.alignment!.angleDeg) - Math.abs(suite.expectedAngleDeg!))).toBeLessThan(0.8);
    }

    const missed: string[] = [];
    for (const gt of suite.edits) {
      const hit = ranked.top10Diffs.some(
        (d) => d.pageIndex === gt.pageIndex && boxesMatch(d.leftBox, gt.box),
      );
      if (!hit) missed.push(gt.name);
    }
    expect(missed).toEqual([]);

    const falsePositives = ranked.allDiffs.filter(
      (d) => !suite.edits.some((gt) => d.pageIndex === gt.pageIndex && boxesMatch(d.leftBox, gt.box)),
    );
    console.log('[02_scanned_skew] false positives:', falsePositives.length);
    expect(falsePositives.length).toBeLessThanOrEqual(suite.maxFalsePositives ?? 2);
  });

  it('03_digital_vs_scanned: aligns digital vs scan (-1.2 deg) and catches all 3 edits', () => {
    const suite = suites.find((s) => s.name === '03_digital_vs_scanned')!;
    const { pageMetas, ranked } = runSuite(suite);

    console.log(
      '[03_digital_vs_scanned] total:',
      ranked.totalCount,
      'alignment:',
      pageMetas[0].alignment,
      'diffs:',
      ranked.allDiffs.map((d) => `#${d.rank} (${d.leftBox.x.toFixed(2)},${d.leftBox.y.toFixed(2)},${d.leftBox.w.toFixed(2)},${d.leftBox.h.toFixed(2)}) px=${d.changedPixels}`),
    );

    expect(pageMetas[0].alignment?.applied).toBe(true);
    expect(pageMetas[0].alignment!.nccAfter).toBeGreaterThan(pageMetas[0].alignment!.nccBefore);

    const missed: string[] = [];
    for (const gt of suite.edits) {
      const hit = ranked.top10Diffs.some(
        (d) => d.pageIndex === gt.pageIndex && boxesMatch(d.leftBox, gt.box),
      );
      if (!hit) missed.push(gt.name);
    }
    expect(missed).toEqual([]);

    const falsePositives = ranked.allDiffs.filter(
      (d) => !suite.edits.some((gt) => d.pageIndex === gt.pageIndex && boxesMatch(d.leftBox, gt.box)),
    );
    expect(falsePositives.length).toBeLessThanOrEqual(suite.maxFalsePositives ?? 2);
  });

  it('04_color_tint: ignores matched-luminance color & paper tint shifts, catches structural edit #1', () => {
    const suite = suites.find((s) => s.name === '04_color_tint')!;
    const { ranked } = runSuite(suite);

    console.log(
      '[04_color_tint] total:',
      ranked.totalCount,
      'diffs:',
      ranked.allDiffs.map((d) => `#${d.rank} (${d.leftBox.x.toFixed(2)},${d.leftBox.y.toFixed(2)},${d.leftBox.w.toFixed(2)},${d.leftBox.h.toFixed(2)}) px=${d.changedPixels}`),
    );

    expect(ranked.totalCount).toBeGreaterThanOrEqual(1);
    expect(ranked.totalCount).toBeLessThanOrEqual(suite.maxTotalDiffs ?? 2);
    const gt = suite.edits[0];
    expect(boxesMatch(ranked.top10Diffs[0].leftBox, gt.box)).toBe(true);
  });

  it('05_page_mismatch: marks extra right page, catches page 1 edit, zero diffs on page 2', () => {
    const suite = suites.find((s) => s.name === '05_page_mismatch')!;
    const { ranked } = runSuite(suite);

    console.log(
      '[05_page_mismatch] total:',
      ranked.totalCount,
      'diffs:',
      ranked.allDiffs.map((d) => `#${d.rank} p${d.pageIndex + 1} kind=${d.kind} px=${d.changedPixels}`),
    );

    const extraDiff = ranked.top10Diffs.find((d) => d.pageIndex === 2 && d.kind === 'extra-right');
    expect(extraDiff).toBeDefined();

    const p1Gt = suite.edits.find((e) => e.name === 'p1_budget_amount')!;
    const p1Hit = ranked.top10Diffs.some(
      (d) => d.pageIndex === 0 && boxesMatch(d.leftBox, p1Gt.box),
    );
    expect(p1Hit).toBe(true);

    for (const zeroPage of suite.expectZeroDiffPages ?? []) {
      const countOnPage = ranked.allDiffs.filter((d) => d.pageIndex === zeroPage).length;
      expect(countOnPage).toBe(0);
    }
  });

  it('06_kai_digital_vs_scanned: eliminates stroke-weight, contrast & local warp false positives while keeping real edits', () => {
    const W = 1241;
    const H = 1754;
    const kaiPath = 'C:/Windows/Fonts/kaiu.ttf';
    const msjhPath = 'C:/Windows/Fonts/msjh.ttc';
    const fontPath = fs.existsSync(kaiPath) ? kaiPath : msjhPath;
    const fontData = fs.readFileSync(fontPath);
    const font = new mupdf.Font(fs.existsSync(kaiPath) ? 'DFKai-SB' : 'Microsoft JhengHei', fontData);

    const renderContractPage = (lines: Array<{ x: number; y: number; size: number; text: string }>): Uint8ClampedArray => {
      const pm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, W, H], true);
      pm.clear(255);
      const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pm);
      try {
        for (const item of lines) {
          const txt = new mupdf.Text();
          txt.showString(font, [item.size, 0, 0, -item.size, item.x, item.y], item.text);
          dev.fillText(txt, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
        }
      } finally {
        dev.close();
      }
      const pixels = new Uint8ClampedArray(pm.getPixels());
      pm.destroy();
      return pixels;
    };

    const buildLines = (variant: 'left' | 'right' | 'tiny') => {
      const version = variant === 'tiny' ? '(114.01.26修正)V2' : '(113.12.26修正)V1';
      const opening =
        variant === 'right'
          ? [
              '新竹市政府(以下簡稱機關)及得標廠商叡揚資訊股份有限公司(以下簡稱廠',
              '商)茲為辦理【新竹市政府管考系統增修維運案】(以下簡稱本案)，雙方同意',
              '依政府採購法(以下簡稱採購法)及其主管機關訂定之規定訂定本契約，共同',
              '遵守，其條款如下：',
            ]
          : [
              '新竹市政府(以下簡稱機關)及得標廠商____________(以下簡稱廠商)茲',
              '為辦理【新竹市政府管考系統增修維運案】(以下簡稱本案)，雙方同意依',
              '政府採購法(以下簡稱採購法)及其主管機關訂定之規定訂定本契約，共同',
              '遵守，其條款如下：',
            ];

      return [
        { x: 460, y: 120, size: 42, text: '資訊服務採購契約' },
        { x: 865, y: 185, size: 22, text: version },
        { x: 135, y: 235, size: 25, text: opening[0] },
        { x: 135, y: 280, size: 25, text: opening[1] },
        { x: 135, y: 325, size: 25, text: opening[2] },
        { x: 135, y: 370, size: 25, text: opening[3] },
        { x: 135, y: 440, size: 26, text: '第一條 契約文件及效力' },
        { x: 165, y: 495, size: 23, text: '(一)契約包括下列文件：' },
        { x: 205, y: 545, size: 23, text: '1. 招標文件及其變更或補充。' },
        { x: 205, y: 595, size: 23, text: '2. 投標文件及其變更或補充。' },
        { x: 205, y: 645, size: 23, text: '3. 決標文件及其變更或補充。' },
        { x: 205, y: 695, size: 23, text: '4. 契約本文、附件及其變更或補充。' },
        { x: 205, y: 745, size: 23, text: '5. 依契約所提出之履約文件或資料。' },
        { x: 165, y: 805, size: 23, text: '(二)契約文件，包括以書面、錄音、錄影、照相、微縮、電子' },
        { x: 205, y: 855, size: 23, text: '數位資料或樣品等方式呈現之原件或複製品。' },
        { x: 165, y: 915, size: 23, text: '(三)契約所含各種文件之內容如有不一致之處，除另有規定外' },
        { x: 205, y: 965, size: 23, text: '1. 招標文件內之投標須知及契約條款優於其他附記之條款。' },
        { x: 205, y: 1015, size: 23, text: '2. 招標文件之內容優於投標文件之內容。' },
        { x: 205, y: 1065, size: 23, text: '3. 文件經機關審定之日期較新者優於審定日期較舊者。' },
        { x: 205, y: 1115, size: 23, text: '4. 大比例尺圖者優於小比例尺圖者。' },
        { x: 205, y: 1165, size: 23, text: '5. 決標紀錄之內容優於開標或議價紀錄之內容。' },
        { x: 205, y: 1215, size: 23, text: '6. 標價清單之品項名稱、規格、數量優於其他文件。' },
        { x: 205, y: 1265, size: 23, text: '7. 同一優先順位文件，屬機關文件者以對廠商有利者為準。' },
        { x: 165, y: 1330, size: 23, text: '(四)契約文件之一切約定得互為補充，應依公平合理原則解釋。' },
      ];
    };

    const simulateHarshScan = (srcRgba: Uint8ClampedArray): Uint8ClampedArray => {
      const srcMat = cv.matFromArray(H, W, cv.CV_8UC4, srcRgba);
      const gray = new cv.Mat();
      const thick = new cv.Mat();
      const contrasted = new cv.Mat();
      const blurred = new cv.Mat();
      const warped = new cv.Mat();
      const outRgba = new cv.Mat();
      const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3));

      const srcCorners = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, W, 0, W, H, 0, H]);
      // ~0.25 deg skew + slight keystone (~3px top-edge offset)
      const dstCorners = cv.matFromArray(4, 1, cv.CV_32FC2, [3, -2, W - 1, 3, W - 3, H - 1, 1, H - 2]);
      const persp = cv.getPerspectiveTransform(srcCorners, dstCorners);

      try {
        cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY);
        // Thicken ink strokes (erode bright background by 1px radius)
        cv.erode(gray, thick, kernel);
        // High-contrast darkening (anti-aliased gray strokes pushed toward solid black)
        const srcD: Uint8Array = thick.data;
        contrasted.create(H, W, cv.CV_8UC1);
        const dstD: Uint8Array = contrasted.data;
        for (let i = 0; i < W * H; i++) {
          const v = srcD[i];
          dstD[i] = v < 190 ? Math.max(0, Math.round((v - 90) * 0.45)) : Math.min(255, Math.round(v * 0.99));
        }
        cv.GaussianBlur(contrasted, blurred, new cv.Size(3, 3), 0.65);
        cv.warpPerspective(
          blurred,
          warped,
          persp,
          new cv.Size(W, H),
          cv.INTER_LINEAR,
          cv.BORDER_CONSTANT,
          new cv.Scalar(255),
        );
        // Deterministic light paper grain
        const wd: Uint8Array = warped.data;
        let seed = 1337;
        for (let i = 0; i < W * H; i++) {
          seed = (seed * 1103515245 + 12345) & 0x7fffffff;
          const n = ((seed >> 16) % 7) - 3;
          const v = wd[i] + n;
          wd[i] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
        cv.cvtColor(warped, outRgba, cv.COLOR_GRAY2RGBA);
        return new Uint8ClampedArray(outRgba.data);
      } finally {
        srcMat.delete();
        gray.delete();
        thick.delete();
        contrasted.delete();
        blurred.delete();
        warped.delete();
        outRgba.delete();
        kernel.delete();
        srcCorners.delete();
        dstCorners.delete();
        persp.delete();
      }
    };

    try {
      const leftRgba = renderContractPage(buildLines('left'));

      // Check 1: Opening paragraph edit only (zero false positives elsewhere)
      const rightScan = simulateHarshScan(renderContractPage(buildLines('right')));
      const prep1 = preparePagePair(cv, 0, leftRgba, W, H, rightScan, W, H, DEFAULT_COMPARE_PARAMS.dpi);
      const diffs1 = extractPageDiffs(cv, prep1, DEFAULT_COMPARE_PARAMS);
      const meta1: PagePairMeta = {
        pageIndex: 0,
        status: 'matched',
        leftWidth: W,
        leftHeight: H,
        rightWidth: W,
        rightHeight: H,
        alignment: prep1.alignment,
      };
      const ranked1 = rankGlobalDiffs([diffs1], [meta1]);

      console.log(
        '[06_kai_digital_vs_scanned] alignment:',
        prep1.alignment,
        'total:',
        ranked1.totalCount,
        'diffs:',
        ranked1.allDiffs.map((d) => ({
          rank: d.rank,
          y: `${d.leftBox.y.toFixed(3)}..${(d.leftBox.y + d.leftBox.h).toFixed(3)}`,
          px: d.changedPixels,
        })),
      );

      // Real edit lies in opening paragraph (y ~ 0.11 .. 0.23)
      const openingBox: NormalizedBox = { x: 0.08, y: 0.115, w: 0.84, h: 0.115 };
      expect(ranked1.allDiffs.some((d) => boxesMatch(d.leftBox, openingBox))).toBe(true);

      // Title (y < 0.09), version tag (y ~ 0.09..0.11), Article 1 & identical clauses (y > 0.23) must have 0 false positives
      const falsePositives = ranked1.allDiffs.filter(
        (d) => d.leftBox.y < 0.11 || d.leftBox.y + d.leftBox.h > 0.235,
      );
      expect(falsePositives).toEqual([]);

      // Check 2: Tiny 1-digit edit (113 -> 114) on same harsh scan must still be detected
      const tinyScan = simulateHarshScan(renderContractPage(buildLines('tiny')));
      const prep2 = preparePagePair(cv, 0, leftRgba, W, H, tinyScan, W, H, DEFAULT_COMPARE_PARAMS.dpi);
      const diffs2 = extractPageDiffs(cv, prep2, DEFAULT_COMPARE_PARAMS);
      const versionBox: NormalizedBox = { x: 0.68, y: 0.09, w: 0.22, h: 0.03 };

      console.log(
        '[06_kai_tiny_digit] alignment:',
        prep2.alignment,
        'total:',
        diffs2.length,
        'diffs:',
        diffs2.map((d) => ({
          x: d.leftBox.x.toFixed(3),
          y: d.leftBox.y.toFixed(3),
          w: d.leftBox.w.toFixed(3),
          h: d.leftBox.h.toFixed(3),
          px: d.changedPixels,
        })),
      );

      expect(prep2.alignment.applied).toBe(true);
      expect(diffs2.some((d) => boxesMatch(d.leftBox, versionBox))).toBe(true);
      const tinyFalsePositives = diffs2.filter((d) => !boxesMatch(d.leftBox, versionBox));
      expect(tinyFalsePositives).toEqual([]);
    } finally {
      font.destroy();
    }
  });
});
