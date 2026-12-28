import { computeDiffScore } from './diffRanking';
import type {
  CompareDpi,
  CompareParams,
  NormalizedBox,
  PageTextData,
  PageTextToken,
  RawPageDiff,
  TextChangeType,
} from './types';

export type Mat3x3 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export type TokenDiffOp =
  | { type: 'equal'; leftIdx: number; rightIdx: number }
  | { type: 'delete'; leftIdx: number }
  | { type: 'insert'; rightIdx: number };

export interface HybridPreparedGeometry {
  pageIndex: number;
  width: number;
  height: number;
  rightOrigWidth: number;
  rightOrigHeight: number;
  dpi: CompareDpi;
  leftNorm: Uint8Array;
  rightAlignedNorm: Uint8Array;
  mTotal: Mat3x3;
  mInv: Mat3x3;
}

export interface HybridTextAnalysis {
  textDiffs: RawPageDiff[];
  suppressMask: Uint8Array;
  reflowSuppressedCount: number;
}

export const MIN_HYBRID_CHARS = 10;

const ASCII_WORD_RE = /^[A-Za-z0-9]+$/;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function applyTransformPoint(m: Mat3x3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8];
  if (Math.abs(w) < 1e-9) {
    return [x, y];
  }
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

export function canUseHybridOnPage(left: PageTextData, right: PageTextData): boolean {
  return (
    left.charCount >= MIN_HYBRID_CHARS &&
    right.charCount >= MIN_HYBRID_CHARS &&
    left.tokens.length > 0 &&
    right.tokens.length > 0
  );
}

export function projectNormalizedBox(
  m: Mat3x3,
  box: NormalizedBox,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): NormalizedBox {
  const x0 = box.x * srcW;
  const y0 = box.y * srcH;
  const x1 = (box.x + box.w) * srcW;
  const y1 = (box.y + box.h) * srcH;
  const corners: Array<[number, number]> = [
    applyTransformPoint(m, x0, y0),
    applyTransformPoint(m, x1, y0),
    applyTransformPoint(m, x1, y1),
    applyTransformPoint(m, x0, y1),
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of corners) {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  const nx0 = clamp01(minX / dstW);
  const ny0 = clamp01(minY / dstH);
  const nx1 = clamp01(maxX / dstW);
  const ny1 = clamp01(maxY / dstH);
  return {
    x: nx0,
    y: ny0,
    w: Math.max(0.002, nx1 - nx0),
    h: Math.max(0.002, ny1 - ny0),
  };
}

/**
 * Myers O(ND) diff on normalized token sequences with common prefix/suffix trimming.
 * Returns null if edit distance exceeds maxD so callers can gracefully fall back to CV.
 */
export function diffTokens(left: PageTextToken[], right: PageTextToken[]): TokenDiffOp[] | null {
  const a = left.map((t) => t.text.normalize('NFC'));
  const b = right.map((t) => t.text.normalize('NFC'));

  const nFull = a.length;
  const mFull = b.length;

  let prefix = 0;
  const minLen = Math.min(nFull, mFull);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[nFull - 1 - suffix] === b[mFull - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ops: TokenDiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'equal', leftIdx: i, rightIdx: i });
  }

  const n = nFull - prefix - suffix;
  const m = mFull - prefix - suffix;

  if (n === 0 || m === 0) {
    for (let i = 0; i < n; i++) {
      ops.push({ type: 'delete', leftIdx: prefix + i });
    }
    for (let j = 0; j < m; j++) {
      ops.push({ type: 'insert', rightIdx: prefix + j });
    }
    for (let s = 0; s < suffix; s++) {
      ops.push({
        type: 'equal',
        leftIdx: nFull - suffix + s,
        rightIdx: mFull - suffix + s,
      });
    }
    return ops;
  }

  const maxD = Math.min(2500, Math.max(400, Math.ceil((n + m) * 0.45)));
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[prefix + x] === b[prefix + y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    trace.push(v.slice(offset - d, offset + d + 1));
    if (foundD >= 0) break;
  }

  if (foundD < 0) {
    return null;
  }

  // Backtrack from (n, m) through saved slices
  const midOps: TokenDiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const prevSlice = trace[d - 1];
    const k = x - y;
    const prevKVal = (kk: number) => prevSlice[kk + (d - 1)];

    let prevK: number;
    if (k === -d || (k !== d && prevKVal(k - 1) < prevKVal(k + 1))) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevKVal(prevK);
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      midOps.push({ type: 'equal', leftIdx: prefix + x, rightIdx: prefix + y });
    }
    if (x === prevX) {
      y -= 1;
      midOps.push({ type: 'insert', rightIdx: prefix + y });
    } else {
      x -= 1;
      midOps.push({ type: 'delete', leftIdx: prefix + x });
    }
  }
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    midOps.push({ type: 'equal', leftIdx: prefix + x, rightIdx: prefix + y });
  }
  midOps.reverse();

  for (const op of midOps) {
    ops.push(op);
  }
  for (let s = 0; s < suffix; s++) {
    ops.push({
      type: 'equal',
      leftIdx: nFull - suffix + s,
      rightIdx: mFull - suffix + s,
    });
  }

  return ops;
}

function unionBoxes(boxes: NormalizedBox[]): NormalizedBox | null {
  if (boxes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.w > maxX) maxX = b.x + b.w;
    if (b.y + b.h > maxY) maxY = b.y + b.h;
  }
  return {
    x: clamp01(minX),
    y: clamp01(minY),
    w: Math.max(0.002, clamp01(maxX) - clamp01(minX)),
    h: Math.max(0.002, clamp01(maxY) - clamp01(minY)),
  };
}

function padBox(box: NormalizedBox, padPx: number, w: number, h: number): NormalizedBox {
  const dx = padPx / w;
  const dy = padPx / h;
  const x0 = clamp01(box.x - dx);
  const y0 = clamp01(box.y - dy);
  const x1 = clamp01(box.x + box.w + dx);
  const y1 = clamp01(box.y + box.h + dy);
  return {
    x: x0,
    y: y0,
    w: Math.max(0.002, x1 - x0),
    h: Math.max(0.002, y1 - y0),
  };
}

function boxVertDistance(a: NormalizedBox, b: NormalizedBox): number {
  if (a.y + a.h < b.y) return b.y - (a.y + a.h);
  if (b.y + b.h < a.y) return a.y - (b.y + b.h);
  return 0;
}

function boxHorizGap(a: NormalizedBox, b: NormalizedBox): number {
  if (a.x + a.w < b.x) return b.x - (a.x + a.w);
  if (b.x + b.w < a.x) return a.x - (b.x + b.w);
  return 0;
}

function boxOverlapArea(a: NormalizedBox, b: NormalizedBox): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

function formatTokenPreview(tokens: PageTextToken[], maxLen = 120): string {
  if (tokens.length === 0) return '';
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i].text;
    if (i > 0) {
      const prev = tokens[i - 1].text;
      if (ASCII_WORD_RE.test(prev) && ASCII_WORD_RE.test(cur)) {
        out += ' ';
      }
    }
    out += cur;
    if (out.length > maxLen) {
      return `${out.slice(0, maxLen)}…`;
    }
  }
  return out;
}

interface RawHunk {
  leftIndices: number[];
  rightIndices: number[];
  prevEqual: { leftIdx: number; rightIdx: number } | null;
  nextEqual: { leftIdx: number; rightIdx: number } | null;
  betweenOps: Array<{ leftIdx: number; rightIdx: number; reflowed: boolean }>;
  anchorBox: NormalizedBox | null;
}

function measureInkInBoxes(
  grayData: Uint8Array,
  w: number,
  h: number,
  boxes: NormalizedBox[],
  hist: Uint32Array,
): { px: number; sum: number } {
  let px = 0;
  let sum = 0;
  for (const box of boxes) {
    const x0 = Math.max(0, Math.floor(box.x * w));
    const y0 = Math.max(0, Math.floor(box.y * h));
    const x1 = Math.min(w - 1, Math.ceil((box.x + box.w) * w));
    const y1 = Math.min(h - 1, Math.ceil((box.y + box.h) * h));
    for (let y = y0; y <= y1; y++) {
      const rowOff = y * w;
      for (let x = x0; x <= x1; x++) {
        const ink = 255 - grayData[rowOff + x];
        if (ink >= 40) {
          px += 1;
          sum += ink;
          hist[ink] += 1;
        }
      }
    }
  }
  return { px, sum };
}

function percentileFromHist(hist: Uint32Array, total: number, q: number): number {
  if (total <= 0) return 0;
  const target = Math.ceil(total * q);
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) return v;
  }
  return 255;
}

function buildCaretBoxBefore(target: NormalizedBox): NormalizedBox {
  const cw = Math.max(0.012, target.h * 0.6);
  const x = clamp01(target.x - cw * 0.5);
  return {
    x,
    y: target.y,
    w: Math.min(cw, 1 - x),
    h: target.h,
  };
}

function buildCaretBoxAfter(target: NormalizedBox): NormalizedBox {
  const cw = Math.max(0.012, target.h * 0.6);
  const x = clamp01(target.x + target.w - cw * 0.2);
  return {
    x,
    y: target.y,
    w: Math.min(cw, 1 - x),
    h: target.h,
  };
}

export function analyzeHybridPageText(
  leftText: PageTextData,
  rightText: PageTextData,
  prepared: HybridPreparedGeometry,
  params: CompareParams,
): HybridTextAnalysis | null {
  const ops = diffTokens(leftText.tokens, rightText.tokens);
  if (!ops) return null;

  const { width: w, height: h, rightOrigWidth, rightOrigHeight, dpi } = prepared;
  const dpiScale = dpi / 150;
  const stationaryTolPx = Math.max(2, Math.round(2 * dpiScale));

  const rightAlignedBoxes = rightText.tokens.map((tok) =>
    projectNormalizedBox(prepared.mTotal, tok.box, rightOrigWidth, rightOrigHeight, w, h),
  );

  const suppressBoxes: NormalizedBox[] = [];
  let reflowSuppressedCount = 0;

  // Mark equal tokens as stationary vs reflowed
  const eqReflowed = new Map<string, boolean>();
  for (const op of ops) {
    if (op.type === 'equal') {
      const lBox = leftText.tokens[op.leftIdx].box;
      const rBox = rightAlignedBoxes[op.rightIdx];
      const dxCenter = Math.abs(lBox.x + lBox.w * 0.5 - (rBox.x + rBox.w * 0.5)) * w;
      const dyCenter = Math.abs(lBox.y + lBox.h * 0.5 - (rBox.y + rBox.h * 0.5)) * h;
      const dxEdge = Math.abs(lBox.x - rBox.x) * w;
      const dyEdge = Math.abs(lBox.y - rBox.y) * h;
      const moved =
        Math.max(dxCenter, dyCenter) > stationaryTolPx ||
        Math.max(dxEdge, dyEdge) > stationaryTolPx + 1;
      eqReflowed.set(`${op.leftIdx}:${op.rightIdx}`, moved);
      if (moved) {
        suppressBoxes.push(lBox, rBox);
        reflowSuppressedCount += 1;
      }
    } else if (op.type === 'delete') {
      suppressBoxes.push(leftText.tokens[op.leftIdx].box);
    } else {
      suppressBoxes.push(rightAlignedBoxes[op.rightIdx]);
    }
  }

  // Group contiguous non-equal ops into raw hunks
  const rawHunks: RawHunk[] = [];
  let lastEqual: { leftIdx: number; rightIdx: number } | null = null;
  let pendingBetween: Array<{ leftIdx: number; rightIdx: number; reflowed: boolean }> = [];
  let curHunk: RawHunk | null = null;

  for (const op of ops) {
    if (op.type === 'equal') {
      if (curHunk) {
        curHunk.nextEqual = { leftIdx: op.leftIdx, rightIdx: op.rightIdx };
        rawHunks.push(curHunk);
        curHunk = null;
        pendingBetween = [];
      }
      const reflowed = eqReflowed.get(`${op.leftIdx}:${op.rightIdx}`) ?? false;
      pendingBetween.push({ leftIdx: op.leftIdx, rightIdx: op.rightIdx, reflowed });
      lastEqual = { leftIdx: op.leftIdx, rightIdx: op.rightIdx };
    } else {
      if (!curHunk) {
        curHunk = {
          leftIndices: [],
          rightIndices: [],
          prevEqual: lastEqual,
          nextEqual: null,
          betweenOps: pendingBetween,
          anchorBox: null,
        };
        pendingBetween = [];
      }
      if (op.type === 'delete') curHunk.leftIndices.push(op.leftIdx);
      else curHunk.rightIndices.push(op.rightIdx);
    }
  }
  if (curHunk) {
    rawHunks.push(curHunk);
  }

  const getHunkAnchor = (hunk: RawHunk): NormalizedBox | null => {
    const boxes: NormalizedBox[] = [];
    for (const idx of hunk.leftIndices) boxes.push(leftText.tokens[idx].box);
    for (const idx of hunk.rightIndices) boxes.push(rightAlignedBoxes[idx]);
    return unionBoxes(boxes);
  };

  for (const hunk of rawHunks) {
    hunk.anchorBox = getHunkAnchor(hunk);
  }

  // Merge adjacent hunks separated by <= 3 stationary equal tokens on the same line
  const mergeMul = Math.max(0.4, Math.min(2.2, params.mergeDistance));
  const maxMergeGapX = (16 * dpiScale * mergeMul) / w;
  const mergedHunks: RawHunk[] = [];

  for (const hunk of rawHunks) {
    if (mergedHunks.length === 0) {
      mergedHunks.push(hunk);
      continue;
    }
    const prev = mergedHunks[mergedHunks.length - 1];
    const sep = hunk.betweenOps;
    const allStationary = sep.every((s) => !s.reflowed);
    const canCount = sep.length > 0 && sep.length <= 3;

    let canMerge = false;
    if (allStationary && canCount && prev.anchorBox && hunk.anchorBox) {
      const vDist = boxVertDistance(prev.anchorBox, hunk.anchorBox);
      const hGap = boxHorizGap(prev.anchorBox, hunk.anchorBox);
      const sameLineOverlap =
        Math.min(prev.anchorBox.y + prev.anchorBox.h, hunk.anchorBox.y + hunk.anchorBox.h) -
        Math.max(prev.anchorBox.y, hunk.anchorBox.y);
      if (vDist <= 0.05 && sameLineOverlap > 0 && hGap <= maxMergeGapX) {
        canMerge = true;
      }
    }

    if (canMerge) {
      prev.leftIndices.push(...sep.map((s) => s.leftIdx), ...hunk.leftIndices);
      prev.rightIndices.push(...sep.map((s) => s.rightIdx), ...hunk.rightIndices);
      prev.nextEqual = hunk.nextEqual;
      prev.anchorBox = getHunkAnchor(prev);
    } else {
      mergedHunks.push(hunk);
    }
  }

  // Build RawPageDiff items for each merged hunk
  const padPx = Math.round(3 * dpiScale);
  const minFloor = Math.round(24 * dpiScale * dpiScale);
  const textDiffs: RawPageDiff[] = [];

  for (let idx = 0; idx < mergedHunks.length; idx++) {
    const hunk = mergedHunks[idx];
    const leftTokens = hunk.leftIndices.map((i) => leftText.tokens[i]);
    const rightTokens = hunk.rightIndices.map((i) => rightText.tokens[i]);
    const hasLeft = leftTokens.length > 0;
    const hasRight = rightTokens.length > 0;
    if (!hasLeft && !hasRight) continue;

    const textChangeType: TextChangeType =
      hasLeft && hasRight ? 'replace' : hasLeft ? 'delete' : 'insert';

    const leftDelBoxes = leftTokens.map((t) => t.box);
    const rightInsBoxes = rightTokens.map((t) => t.box);
    const rightInsAlignedBoxes = hunk.rightIndices.map((i) => rightAlignedBoxes[i]);

    const leftUnion = unionBoxes(leftDelBoxes);
    const rightUnion = unionBoxes(rightInsBoxes);
    const rightAlignedUnion = unionBoxes(rightInsAlignedBoxes);

    let leftBox: NormalizedBox;
    let rightBox: NormalizedBox;
    let alignedBox: NormalizedBox;

    if (textChangeType === 'replace') {
      leftBox = leftUnion!;
      rightBox = rightUnion!;
      alignedBox =
        boxVertDistance(leftUnion!, rightAlignedUnion!) < 0.15
          ? unionBoxes([leftUnion!, rightAlignedUnion!])!
          : leftUnion!;
    } else if (textChangeType === 'insert') {
      rightBox = rightUnion!;
      if (hunk.prevEqual) {
        leftBox = buildCaretBoxAfter(leftText.tokens[hunk.prevEqual.leftIdx].box);
      } else if (hunk.nextEqual) {
        leftBox = buildCaretBoxBefore(leftText.tokens[hunk.nextEqual.leftIdx].box);
      } else {
        leftBox = rightAlignedUnion!;
      }
      alignedBox =
        boxVertDistance(leftBox, rightAlignedUnion!) < 0.15
          ? unionBoxes([leftBox, rightAlignedUnion!])!
          : rightAlignedUnion!;
    } else {
      leftBox = leftUnion!;
      if (hunk.prevEqual) {
        rightBox = buildCaretBoxAfter(rightText.tokens[hunk.prevEqual.rightIdx].box);
      } else if (hunk.nextEqual) {
        rightBox = buildCaretBoxBefore(rightText.tokens[hunk.nextEqual.rightIdx].box);
      } else {
        rightBox = projectNormalizedBox(prepared.mInv, leftBox, w, h, rightOrigWidth, rightOrigHeight);
      }
      alignedBox = leftBox;
    }

    const hist = new Uint32Array(256);
    const leftMeasure = measureInkInBoxes(prepared.leftNorm, w, h, leftDelBoxes, hist);
    const rightMeasure = measureInkInBoxes(
      prepared.rightAlignedNorm,
      w,
      h,
      rightInsAlignedBoxes,
      hist,
    );
    const measuredInkPx = leftMeasure.px + rightMeasure.px;
    const measuredInkSum = leftMeasure.sum + rightMeasure.sum;
    const measuredP90 = percentileFromHist(hist, measuredInkPx, 0.9);

    const changedPixels = Math.max(minFloor, measuredInkPx);
    const p90Intensity = Math.max(185, measuredP90);
    const meanIntensity = measuredInkPx > 0 ? measuredInkSum / measuredInkPx : p90Intensity;
    const score = computeDiffScore(changedPixels, p90Intensity, 'balanced');

    textDiffs.push({
      id: `p${prepared.pageIndex}-t${idx}`,
      pageIndex: prepared.pageIndex,
      kind: 'diff',
      leftBox: padBox(leftBox, padPx, w, h),
      rightBox: padBox(rightBox, padPx, rightOrigWidth, rightOrigHeight),
      alignedBox: padBox(alignedBox, padPx, w, h),
      score,
      changedPixels,
      meanIntensity,
      p90Intensity,
      source: 'text',
      textChangeType,
      leftText: hasLeft ? formatTokenPreview(leftTokens) : undefined,
      rightText: hasRight ? formatTokenPreview(rightTokens) : undefined,
    });
  }

  // Rasterize suppress boxes into w * h mask
  const suppressMask = new Uint8Array(w * h);
  const maskPadPx = Math.max(3, Math.round(3 * dpiScale));
  for (const box of suppressBoxes) {
    const x0 = Math.max(0, Math.floor(box.x * w) - maskPadPx);
    const y0 = Math.max(0, Math.floor(box.y * h) - maskPadPx);
    const x1 = Math.min(w - 1, Math.ceil((box.x + box.w) * w) + maskPadPx);
    const y1 = Math.min(h - 1, Math.ceil((box.y + box.h) * h) + maskPadPx);
    for (let y = y0; y <= y1; y++) {
      suppressMask.fill(1, y * w + x0, y * w + x1 + 1);
    }
  }

  return {
    textDiffs,
    suppressMask,
    reflowSuppressedCount,
  };
}

export function mergeVisualAndTextDiffs(
  visualDiffs: RawPageDiff[],
  textDiffs: RawPageDiff[],
): RawPageDiff[] {
  const usedText = new Set<number>();
  const combined: RawPageDiff[] = [];

  for (const vis of visualDiffs) {
    const matchedTextIndices: number[] = [];
    const visArea = Math.max(1e-6, vis.alignedBox.w * vis.alignedBox.h);

    for (let i = 0; i < textDiffs.length; i++) {
      if (usedText.has(i)) continue;
      const txt = textDiffs[i];
      const txtArea = Math.max(1e-6, txt.alignedBox.w * txt.alignedBox.h);
      const inter = boxOverlapArea(vis.alignedBox, txt.alignedBox);
      if (inter / Math.min(visArea, txtArea) >= 0.6) {
        matchedTextIndices.push(i);
      }
    }

    if (matchedTextIndices.length === 0) {
      combined.push({ ...vis, source: 'visual' });
      continue;
    }

    const leftBoxes: NormalizedBox[] = [vis.leftBox];
    const rightBoxes: NormalizedBox[] = [vis.rightBox];
    const alignedBoxes: NormalizedBox[] = [vis.alignedBox];
    let changedPixels = vis.changedPixels;
    let p90Intensity = vis.p90Intensity;
    let weightedSum = vis.meanIntensity * vis.changedPixels;
    const leftParts: string[] = [];
    const rightParts: string[] = [];
    let hasInsert = false;
    let hasDelete = false;

    for (const idx of matchedTextIndices) {
      usedText.add(idx);
      const txt = textDiffs[idx];
      leftBoxes.push(txt.leftBox);
      rightBoxes.push(txt.rightBox);
      alignedBoxes.push(txt.alignedBox);
      changedPixels += txt.changedPixels;
      weightedSum += txt.meanIntensity * txt.changedPixels;
      if (txt.p90Intensity > p90Intensity) p90Intensity = txt.p90Intensity;
      if (txt.leftText) {
        leftParts.push(txt.leftText);
        hasDelete = true;
      }
      if (txt.rightText) {
        rightParts.push(txt.rightText);
        hasInsert = true;
      }
      if (txt.textChangeType === 'insert') hasInsert = true;
      else if (txt.textChangeType === 'delete') hasDelete = true;
      else if (txt.textChangeType === 'replace') {
        hasInsert = true;
        hasDelete = true;
      }
    }

    const textChangeType: TextChangeType =
      hasInsert && hasDelete ? 'replace' : hasDelete ? 'delete' : 'insert';
    const score = computeDiffScore(changedPixels, p90Intensity, 'balanced');

    combined.push({
      ...vis,
      leftBox: unionBoxes(leftBoxes)!,
      rightBox: unionBoxes(rightBoxes)!,
      alignedBox: unionBoxes(alignedBoxes)!,
      changedPixels,
      meanIntensity: changedPixels > 0 ? weightedSum / changedPixels : p90Intensity,
      p90Intensity,
      score,
      source: 'text',
      textChangeType,
      leftText: leftParts.length > 0 ? leftParts.join(' / ') : undefined,
      rightText: rightParts.length > 0 ? rightParts.join(' / ') : undefined,
    });
  }

  for (let i = 0; i < textDiffs.length; i++) {
    if (!usedText.has(i)) {
      combined.push(textDiffs[i]);
    }
  }

  combined.sort((a, b) => b.score - a.score);
  return combined;
}
