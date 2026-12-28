import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import {
  extractPageDiffs,
  extractPageDiffsHybrid,
  preparePagePair,
  rankGlobalDiffs,
  type CvModule,
} from '../src/core/cvDiff';
import { diffTokens } from '../src/core/hybridDiff';
import {
  extractPageTextTokens,
  openPdfDocument,
  renderPdfPageToRgba,
} from '../src/core/pdfRenderCore';
import {
  DEFAULT_COMPARE_PARAMS,
  type CompareParams,
  type NormalizedBox,
  type PagePairMeta,
  type PageTextToken,
} from '../src/core/types';

const TEST_DATA_DIR = path.resolve(__dirname, '..', 'test-data');
const gtRaw = JSON.parse(fs.readFileSync(path.join(TEST_DATA_DIR, 'ground_truth.json'), 'utf-8'));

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
  return inter / gtArea >= 0.2 || inter / detArea >= 0.25;
}

function makeTok(text: string, idx: number, lineIndex = 0): PageTextToken {
  return {
    text,
    box: { x: 0.1 + idx * 0.02, y: 0.1 + lineIndex * 0.03, w: 0.018, h: 0.02 },
    lineIndex,
    blockIndex: 0,
  };
}

function wrapLines(text: string, charsPerLine: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += charsPerLine) {
    lines.push(text.slice(i, i + charsPerLine));
  }
  return lines;
}

function buildPdfBytes(
  drawFn: (dev: mupdf.Device, font: mupdf.Font, hasCjk: boolean) => void,
): Uint8Array {
  const kaiPath = 'C:/Windows/Fonts/kaiu.ttf';
  const msjhPath = 'C:/Windows/Fonts/msjh.ttc';
  const cjkPath = fs.existsSync(kaiPath) ? kaiPath : fs.existsSync(msjhPath) ? msjhPath : null;
  const font = cjkPath
    ? new mupdf.Font(cjkPath === kaiPath ? 'DFKai-SB' : 'Microsoft JhengHei', fs.readFileSync(cjkPath))
    : new mupdf.Font('Helvetica');

  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, 'pdf', '');
  try {
    const dev = writer.beginPage([0, 0, 595, 842]);
    try {
      drawFn(dev, font, Boolean(cjkPath));
    } finally {
      writer.endPage();
    }
    writer.close();
    return new Uint8Array(buf.asUint8Array());
  } finally {
    font.destroy();
  }
}

function drawLines(
  dev: mupdf.Device,
  font: mupdf.Font,
  lines: string[],
  x: number,
  startY: number,
  fontSize: number,
  lineHeight: number,
) {
  for (let i = 0; i < lines.length; i++) {
    const txt = new mupdf.Text();
    txt.showString(font, [fontSize, 0, 0, -fontSize, x, startY + i * lineHeight], lines[i]);
    dev.fillText(txt, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
  }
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

describe('hybridDiff unit tests', () => {
  it('diffTokens handles identical, insert, delete, replace, and maxD bailout', () => {
    const base = ['甲', '方', '應', '於', '三', '日', '內'].map((c, i) => makeTok(c, i));
    const same = diffTokens(base, base)!;
    expect(same.every((op) => op.type === 'equal')).toBe(true);
    expect(same.length).toBe(base.length);

    const inserted = ['甲', '方', '必', '應', '於', '三', '日', '內'].map((c, i) => makeTok(c, i));
    const insOps = diffTokens(base, inserted)!;
    expect(insOps.filter((op) => op.type === 'insert').length).toBe(1);
    expect(insOps.filter((op) => op.type === 'delete').length).toBe(0);

    const deleted = ['甲', '方', '於', '三', '日', '內'].map((c, i) => makeTok(c, i));
    const delOps = diffTokens(base, deleted)!;
    expect(delOps.filter((op) => op.type === 'delete').length).toBe(1);
    expect(delOps.filter((op) => op.type === 'insert').length).toBe(0);

    const replaced = ['甲', '方', '應', '於', '五', '日', '內'].map((c, i) => makeTok(c, i));
    const repOps = diffTokens(base, replaced)!;
    expect(repOps.filter((op) => op.type === 'delete').length).toBe(1);
    expect(repOps.filter((op) => op.type === 'insert').length).toBe(1);

    // Bailout when two very long sequences are completely disjoint
    const longA = Array.from({ length: 2800 }, (_, i) => makeTok(`A${i}`, i % 30, Math.floor(i / 30)));
    const longB = Array.from({ length: 2800 }, (_, i) => makeTok(`B${i}`, i % 30, Math.floor(i / 30)));
    expect(diffTokens(longA, longB)).toBeNull();
  });

  it('extractPageTextTokens merges ASCII words and keeps CJK/punctuation as single tokens', () => {
    const bytes = buildPdfBytes((dev, font) => {
      drawLines(dev, font, ['Hello world 123, test!'], 60, 120, 14, 24);
    });
    const doc = openPdfDocument(mupdf, bytes).doc!;
    try {
      const data = extractPageTextTokens(mupdf, doc, 0);
      expect(data.tokens.map((t) => t.text)).toEqual(['Hello', 'world', '123', ',', 'test', '!']);
      expect(data.charCount).toBe(19);
    } finally {
      doc.destroy();
    }
  });
});

describe('hybrid comparison end-to-end', () => {
  const hybridParams: CompareParams = { ...DEFAULT_COMPARE_PARAMS, hybridMode: true };

  it('suppresses paragraph reflow caused by 1 inserted char and reports exact text insert', () => {
    const cjkBase =
      '本契約之所有條款均經雙方充分審閱與合意訂定甲方應於收到乙方發票後三十日內完成驗收付款事宜若有任何爭議雙方應優先以誠信原則協商解決協商不成時同意以臺灣新竹地方法院為第一審管轄法院此外契約履行期間所產生之技術文件及相關資料均應依保密約定妥善保管';
    const cjkEdited =
      '本契約之所有條款均經雙方充分審閱與合意訂定。甲方應於收到乙方發票後三十日內完成驗收付款事宜若有任何爭議雙方應優先以誠信原則協商解決協商不成時同意以臺灣新竹地方法院為第一審管轄法院此外契約履行期間所產生之技術文件及相關資料均應依保密約定妥善保管';

    const leftBytes = buildPdfBytes((dev, font, hasCjk) => {
      const text = hasCjk ? cjkBase : 'alpha beta gamma delta '.repeat(8).trim();
      const lines = hasCjk ? wrapLines(text, 24) : wrapLines(text, 44);
      drawLines(dev, font, lines, 60, 120, 14, 28);
    });
    const rightBytes = buildPdfBytes((dev, font, hasCjk) => {
      const text = hasCjk ? cjkEdited : 'alpha X beta gamma delta '.repeat(1) + 'alpha beta gamma delta '.repeat(7).trim();
      const lines = hasCjk ? wrapLines(text, 24) : wrapLines(text, 44);
      drawLines(dev, font, lines, 60, 120, 14, 28);
    });

    const leftDoc = openPdfDocument(mupdf, leftBytes).doc!;
    const rightDoc = openPdfDocument(mupdf, rightBytes).doc!;
    try {
      const lPage = renderPdfPageToRgba(mupdf, leftDoc, 0, DEFAULT_COMPARE_PARAMS.dpi);
      const rPage = renderPdfPageToRgba(mupdf, rightDoc, 0, DEFAULT_COMPARE_PARAMS.dpi);
      const prepared = preparePagePair(
        cv,
        0,
        lPage.rgba,
        lPage.width,
        lPage.height,
        rPage.rgba,
        rPage.width,
        rPage.height,
        DEFAULT_COMPARE_PARAMS.dpi,
      );

      // Default pure visual CV flags multiple reflowed lines / huge block
      const visualOnly = extractPageDiffs(cv, prepared, DEFAULT_COMPARE_PARAMS);
      expect(visualOnly.length).toBeGreaterThanOrEqual(1);
      const totalVisHeight = visualOnly.reduce((s, d) => s + d.leftBox.h, 0);
      expect(totalVisHeight).toBeGreaterThan(0.08);

      // Hybrid mode isolates ONLY the 1 inserted character
      const lText = extractPageTextTokens(mupdf, leftDoc, 0);
      const rText = extractPageTextTokens(mupdf, rightDoc, 0);
      const hybridRes = extractPageDiffsHybrid(cv, prepared, hybridParams, lText, rText);

      expect(hybridRes.hybridStatus).toBe('active');
      expect(hybridRes.reflowSuppressedCount).toBeGreaterThan(20);
      expect(hybridRes.diffs.length).toBe(1);
      expect(hybridRes.diffs[0].source).toBe('text');
      expect(hybridRes.diffs[0].textChangeType).toBe('insert');
      expect(hybridRes.diffs[0].rightText).toBe('。');
      // Located on line 1 (y ~ 120 / 842 ≈ 0.14)
      expect(hybridRes.diffs[0].rightBox.y).toBeLessThan(0.18);
    } finally {
      leftDoc.destroy();
      rightDoc.destroy();
    }
  });

  it('keeps non-text visual graphic detection alongside reflowed text insert', () => {
    const baseText =
      '甲方應於收到乙方發票後三十日內完成驗收付款事宜若有任何爭議雙方應優先以誠信原則協商解決協商不成時同意以臺灣新竹地方法院為第一審管轄法院此外契約履行期間所產生之技術文件及相關資料均應依保密約定妥善保管';
    const editedText =
      '甲方須應於收到乙方發票後三十日內完成驗收付款事宜若有任何爭議雙方應優先以誠信原則協商解決協商不成時同意以臺灣新竹地方法院為第一審管轄法院此外契約履行期間所產生之技術文件及相關資料均應依保密約定妥善保管';

    const leftBytes = buildPdfBytes((dev, font) => {
      drawLines(dev, font, ['第一條 契約總則與權利義務'], 60, 75, 16, 28);
      drawLines(dev, font, wrapLines(baseText, 24), 60, 120, 14, 28);
      drawLines(dev, font, ['第 1 頁 / 共 1 頁'], 60, 780, 12, 20);
    });
    const rightBytes = buildPdfBytes((dev, font) => {
      drawLines(dev, font, ['第一條 契約總則與權利義務'], 60, 75, 16, 28);
      drawLines(dev, font, wrapLines(editedText, 24), 60, 120, 14, 28);
      drawLines(dev, font, ['第 1 頁 / 共 1 頁'], 60, 780, 12, 20);
      // Add a filled rectangle stamp in lower margin
      const pathObj = new mupdf.Path();
      pathObj.rect(420, 620, 500, 690);
      dev.fillPath(pathObj, false, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0.85, 0.15, 0.15], 1);
    });

    const leftDoc = openPdfDocument(mupdf, leftBytes).doc!;
    const rightDoc = openPdfDocument(mupdf, rightBytes).doc!;
    try {
      const lPage = renderPdfPageToRgba(mupdf, leftDoc, 0, DEFAULT_COMPARE_PARAMS.dpi);
      const rPage = renderPdfPageToRgba(mupdf, rightDoc, 0, DEFAULT_COMPARE_PARAMS.dpi);
      const prepared = preparePagePair(
        cv,
        0,
        lPage.rgba,
        lPage.width,
        lPage.height,
        rPage.rgba,
        rPage.width,
        rPage.height,
        DEFAULT_COMPARE_PARAMS.dpi,
      );
      const lText = extractPageTextTokens(mupdf, leftDoc, 0);
      const rText = extractPageTextTokens(mupdf, rightDoc, 0);

      const hybridRes = extractPageDiffsHybrid(cv, prepared, hybridParams, lText, rText);
      expect(hybridRes.hybridStatus).toBe('active');
      expect(hybridRes.reflowSuppressedCount).toBeGreaterThan(20);

      const textDiffs = hybridRes.diffs.filter((d) => d.source === 'text');
      const visualDiffs = hybridRes.diffs.filter((d) => d.source === 'visual');
      expect(textDiffs.length).toBe(1);
      expect(textDiffs[0].rightText).toBe('須');
      expect(visualDiffs.length).toBe(1);
      expect(boxesMatch(visualDiffs[0].leftBox, { x: 420 / 595, y: 620 / 842, w: 80 / 595, h: 70 / 842 })).toBe(true);
    } finally {
      leftDoc.destroy();
      rightDoc.destroy();
    }
  });

  it('detects visual marks drawn over stationary unchanged text', () => {
    const lines = [
      '第一條契約總價金為新臺幣一百萬元整',
      '第二條付款方式依驗收完成進度分期給付',
      '第三條本契約自簽署之日起正式生效',
    ];
    const leftBytes = buildPdfBytes((dev, font) => {
      drawLines(dev, font, lines, 60, 140, 16, 36);
    });
    const rightBytes = buildPdfBytes((dev, font) => {
      drawLines(dev, font, lines, 60, 140, 16, 36);
      // Draw a thick black strikethrough across line 2
      const pathObj = new mupdf.Path();
      pathObj.rect(120, 168, 260, 174);
      dev.fillPath(pathObj, false, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
    });

    const leftDoc = openPdfDocument(mupdf, leftBytes).doc!;
    const rightDoc = openPdfDocument(mupdf, rightBytes).doc!;
    try {
      const lPage = renderPdfPageToRgba(mupdf, leftDoc, 0, DEFAULT_COMPARE_PARAMS.dpi);
      const rPage = renderPdfPageToRgba(mupdf, rightDoc, 0, DEFAULT_COMPARE_PARAMS.dpi);
      const prepared = preparePagePair(
        cv,
        0,
        lPage.rgba,
        lPage.width,
        lPage.height,
        rPage.rgba,
        rPage.width,
        rPage.height,
        DEFAULT_COMPARE_PARAMS.dpi,
      );
      const lText = extractPageTextTokens(mupdf, leftDoc, 0);
      const rText = extractPageTextTokens(mupdf, rightDoc, 0);

      const hybridRes = extractPageDiffsHybrid(cv, prepared, hybridParams, lText, rText);
      expect(hybridRes.hybridStatus).toBe('active');
      expect(hybridRes.reflowSuppressedCount).toBe(0);
      expect(hybridRes.diffs.length).toBeGreaterThanOrEqual(1);
      expect(hybridRes.diffs.every((d) => d.source === 'visual')).toBe(true);
      expect(
        hybridRes.diffs.some((d) =>
          boxesMatch(d.leftBox, { x: 120 / 595, y: 164 / 842, w: 140 / 595, h: 14 / 842 }),
        ),
      ).toBe(true);
    } finally {
      leftDoc.destroy();
      rightDoc.destroy();
    }
  });

  it('automatically falls back to visual CV on scanned PDFs without text layer', () => {
    const leftBytes = new Uint8Array(
      fs.readFileSync(path.join(TEST_DATA_DIR, '02_scanned_skew_left.pdf')),
    );
    const rightBytes = new Uint8Array(
      fs.readFileSync(path.join(TEST_DATA_DIR, '02_scanned_skew_right.pdf')),
    );
    const leftDoc = openPdfDocument(mupdf, leftBytes).doc!;
    const rightDoc = openPdfDocument(mupdf, rightBytes).doc!;
    try {
      const lPage = renderPdfPageToRgba(mupdf, leftDoc, 0, DEFAULT_COMPARE_PARAMS.dpi);
      const rPage = renderPdfPageToRgba(mupdf, rightDoc, 0, DEFAULT_COMPARE_PARAMS.dpi);
      const prepared = preparePagePair(
        cv,
        0,
        lPage.rgba,
        lPage.width,
        lPage.height,
        rPage.rgba,
        rPage.width,
        rPage.height,
        DEFAULT_COMPARE_PARAMS.dpi,
      );
      const lText = extractPageTextTokens(mupdf, leftDoc, 0);
      const rText = extractPageTextTokens(mupdf, rightDoc, 0);

      const pureRes = extractPageDiffs(cv, prepared, DEFAULT_COMPARE_PARAMS);
      const hybridRes = extractPageDiffsHybrid(cv, prepared, hybridParams, lText, rText);

      expect(hybridRes.hybridStatus).toBe('fallback-no-text');
      expect(hybridRes.reflowSuppressedCount).toBe(0);
      expect(hybridRes.diffs.length).toBe(pureRes.length);
    } finally {
      leftDoc.destroy();
      rightDoc.destroy();
    }
  });

  it('01_digital_contract runs hybrid cleanly and preserves major ground-truth edits', () => {
    const suite = gtRaw.suites.find((s: { name: string }) => s.name === '01_digital_contract');
    const leftBytes = new Uint8Array(fs.readFileSync(path.join(TEST_DATA_DIR, suite.left)));
    const rightBytes = new Uint8Array(fs.readFileSync(path.join(TEST_DATA_DIR, suite.right)));
    const leftDoc = openPdfDocument(mupdf, leftBytes).doc!;
    const rightDoc = openPdfDocument(mupdf, rightBytes).doc!;
    try {
      const pageCount = leftDoc.countPages();
      const pageMetas: PagePairMeta[] = [];
      const pageDiffLists = [];

      for (let i = 0; i < pageCount; i++) {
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
        const lText = extractPageTextTokens(mupdf, leftDoc, i);
        const rText = extractPageTextTokens(mupdf, rightDoc, i);
        const hybridRes = extractPageDiffsHybrid(cv, prepared, hybridParams, lText, rText);
        expect(hybridRes.hybridStatus).toBe('active');
        pageDiffLists.push(hybridRes.diffs);
        pageMetas.push({
          pageIndex: i,
          status: 'matched',
          leftWidth: lPage.width,
          leftHeight: lPage.height,
          rightWidth: rPage.width,
          rightHeight: rPage.height,
          alignment: prepared.alignment,
          hybridStatus: hybridRes.hybridStatus,
          reflowSuppressedCount: hybridRes.reflowSuppressedCount,
        });
      }

      const ranked = rankGlobalDiffs(pageDiffLists, pageMetas);
      const majorEdits = suite.edits.filter((e: { major: boolean }) => e.major);
      const missed: string[] = [];
      for (const gt of majorEdits) {
        const hit = ranked.allDiffs.some(
          (d) => d.pageIndex === gt.pageIndex && boxesMatch(d.leftBox, gt.box),
        );
        if (!hit) missed.push(gt.name);
      }
      console.log(
        '[01_digital_contract HYBRID] total:',
        ranked.totalCount,
        'reflowSuppressed:',
        pageMetas.map((m) => m.reflowSuppressedCount),
        'missed:',
        missed,
      );
      expect(missed).toEqual([]);
    } finally {
      leftDoc.destroy();
      rightDoc.destroy();
    }
  });
});
