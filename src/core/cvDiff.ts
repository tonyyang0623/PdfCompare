import { computeDiffScore, rankGlobalDiffs, sortAndRankDiffs } from './diffRanking';
import {
  analyzeHybridPageText,
  canUseHybridOnPage,
  mergeVisualAndTextDiffs,
} from './hybridDiff';
import type {
  AlignmentInfo,
  AlignmentMethod,
  CompareDpi,
  CompareParams,
  CropComparisonData,
  NormalizedBox,
  PageHybridStatus,
  PageTextData,
  RawPageDiff,
} from './types';

export { computeDiffScore, rankGlobalDiffs, sortAndRankDiffs };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CvModule = any;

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

const IDENTITY_3X3: Mat3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export interface PreparedPageData {
  pageIndex: number;
  width: number;
  height: number;
  rightOrigWidth: number;
  rightOrigHeight: number;
  dpi: CompareDpi;
  leftNorm: Uint8Array;
  rightAlignedNorm: Uint8Array;
  validMask: Uint8Array;
  mTotal: Mat3x3;
  mInv: Mat3x3;
  alignment: AlignmentInfo;
  isWarped: boolean;
}

export function multiply3x3(a: Mat3x3, b: Mat3x3): Mat3x3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export function invert3x3(m: Mat3x3): Mat3x3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return null;
  }
  const invDet = 1 / det;
  return [
    A * invDet,
    D * invDet,
    G * invDet,
    B * invDet,
    E * invDet,
    H * invDet,
    C * invDet,
    F * invDet,
    I * invDet,
  ];
}

export function transformPoint(m: Mat3x3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8];
  if (Math.abs(w) < 1e-9) {
    return [x, y];
  }
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

function maxCornerDisplacement(m: Mat3x3, w: number, h: number): number {
  const corners: Array<[number, number]> = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  let maxDist = 0;
  for (const [cx, cy] of corners) {
    const [px, py] = transformPoint(m, cx, cy);
    const d = Math.hypot(px - cx, py - cy);
    if (d > maxDist) maxDist = d;
  }
  return maxDist;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function normalizeBoxFromPx(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  w: number,
  h: number,
): NormalizedBox {
  const nx0 = clamp01(x0 / w);
  const ny0 = clamp01(y0 / h);
  const nx1 = clamp01(x1 / w);
  const ny1 = clamp01(y1 / h);
  return {
    x: nx0,
    y: ny0,
    w: Math.max(0.002, nx1 - nx0),
    h: Math.max(0.002, ny1 - ny0),
  };
}

function projectBoxToRight(
  mInv: Mat3x3,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rightOrigW: number,
  rightOrigH: number,
): NormalizedBox {
  const corners = [
    transformPoint(mInv, x0, y0),
    transformPoint(mInv, x1, y0),
    transformPoint(mInv, x1, y1),
    transformPoint(mInv, x0, y1),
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
  return normalizeBoxFromPx(minX, minY, maxX, maxY, rightOrigW, rightOrigH);
}

/**
 * Convert RGBA buffer to normalized grayscale, removing uneven yellow paper tint
 * and illumination gradients while guarding dark solid banners from washing out.
 */
function normalizePaperBackground(cv: CvModule, grayMat: CvModule): CvModule {
  const rows = grayMat.rows;
  const cols = grayMat.cols;
  const maxDim = Math.max(rows, cols);
  const dsScale = maxDim > 360 ? 360 / maxDim : 1;
  const dsW = Math.max(16, Math.round(cols * dsScale));
  const dsH = Math.max(16, Math.round(rows * dsScale));

  const small = new cv.Mat();
  const bgClosed = new cv.Mat();
  const bgBlur = new cv.Mat();
  const bgFull = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(15, 15));

  try {
    cv.resize(grayMat, small, new cv.Size(dsW, dsH), 0, 0, cv.INTER_AREA);
    cv.morphologyEx(small, bgClosed, cv.MORPH_CLOSE, kernel);
    cv.GaussianBlur(bgClosed, bgBlur, new cv.Size(21, 21), 0);
    cv.resize(bgBlur, bgFull, new cv.Size(cols, rows), 0, 0, cv.INTER_LINEAR);

    const srcData: Uint8Array = grayMat.data;
    const bgData: Uint8Array = bgFull.data;
    const out = new cv.Mat(rows, cols, cv.CV_8UC1);
    const outData: Uint8Array = out.data;
    const len = rows * cols;

    for (let i = 0; i < len; i++) {
      // Floor at 160 so dark headers/banners stay dark rather than blowing out to white
      const bgVal = bgData[i] < 160 ? 160 : bgData[i];
      const norm = (srcData[i] * 255) / bgVal;
      outData[i] = norm > 255 ? 255 : norm;
    }
    return out;
  } finally {
    small.delete();
    bgClosed.delete();
    bgBlur.delete();
    bgFull.delete();
    kernel.delete();
  }
}

/**
 * Compute Normalized Cross-Correlation on inverted ink maps (255 - gray)
 * ignoring zero-masked pixels.
 */
function computeInkNcc(leftData: Uint8Array, rightData: Uint8Array, maskData?: Uint8Array): number {
  const len = leftData.length;
  let sumL = 0;
  let sumR = 0;
  let count = 0;

  for (let i = 0; i < len; i++) {
    if (maskData && maskData[i] === 0) continue;
    sumL += 255 - leftData[i];
    sumR += 255 - rightData[i];
    count++;
  }
  if (count < 64) return 0;
  const meanL = sumL / count;
  const meanR = sumR / count;

  let num = 0;
  let denL = 0;
  let denR = 0;
  for (let i = 0; i < len; i++) {
    if (maskData && maskData[i] === 0) continue;
    const dl = 255 - leftData[i] - meanL;
    const dr = 255 - rightData[i] - meanR;
    num += dl * dr;
    denL += dl * dl;
    denR += dr * dr;
  }
  const denom = Math.sqrt(denL * denR);
  if (denom < 1e-6) return 1; // Both pages blank
  return num / denom;
}

function isReasonableMatrix(h: Mat3x3, w: number, hh: number): {
  ok: boolean;
  angleDeg: number;
  scale: number;
  dx: number;
  dy: number;
} {
  const det = h[0] * h[4] - h[1] * h[3];
  const sx = Math.hypot(h[0], h[3]);
  const sy = Math.hypot(h[1], h[4]);
  const scale = (sx + sy) * 0.5;
  const angleDeg = (Math.atan2(h[3], h[0]) * 180) / Math.PI;
  const dx = h[2];
  const dy = h[5];

  if (!h.every((v) => Number.isFinite(v))) {
    return { ok: false, angleDeg: 0, scale: 1, dx: 0, dy: 0 };
  }
  if (det <= 0.65 || det >= 1.45) {
    return { ok: false, angleDeg, scale, dx, dy };
  }
  if (sx < 0.85 || sx > 1.15 || sy < 0.85 || sy > 1.15) {
    return { ok: false, angleDeg, scale, dx, dy };
  }
  if (Math.abs(sx - sy) > 0.06) {
    return { ok: false, angleDeg, scale, dx, dy };
  }
  if (Math.abs(angleDeg) > 15) {
    return { ok: false, angleDeg, scale, dx, dy };
  }
  if (Math.abs(h[6]) > 3e-4 || Math.abs(h[7]) > 3e-4) {
    return { ok: false, angleDeg, scale, dx, dy };
  }
  if (Math.abs(dx) > w * 0.25 || Math.abs(dy) > hh * 0.25) {
    return { ok: false, angleDeg, scale, dx, dy };
  }
  // Check corners stay roughly inside plausible bounds
  const p0 = transformPoint(h, 0, 0);
  const p1 = transformPoint(h, w, 0);
  const p2 = transformPoint(h, w, hh);
  const p3 = transformPoint(h, 0, hh);
  const margin = Math.max(w, hh) * 0.3;
  for (const [px, py] of [p0, p1, p2, p3]) {
    if (px < -margin || px > w + margin || py < -margin || py > hh + margin) {
      return { ok: false, angleDeg, scale, dx, dy };
    }
  }
  return { ok: true, angleDeg, scale, dx, dy };
}

function estimateNccForTransform(
  cv: CvModule,
  leftDs: CvModule,
  rightDs: CvModule,
  hFull: Mat3x3,
  dsScaleX: number,
  dsScaleY: number,
): number {
  const sMat: Mat3x3 = [dsScaleX, 0, 0, 0, dsScaleY, 0, 0, 0, 1];
  const sInv = invert3x3(sMat);
  if (!sInv) return -1;
  const hDs = multiply3x3(multiply3x3(sMat, hFull), sInv);

  const warped = new cv.Mat();
  const mask = new cv.Mat();
  const ones = new cv.Mat(rightDs.rows, rightDs.cols, cv.CV_8UC1, new cv.Scalar(255));
  const hMat = cv.matFromArray(3, 3, cv.CV_64F, hDs);
  try {
    const dsize = new cv.Size(leftDs.cols, leftDs.rows);
    cv.warpPerspective(
      rightDs,
      warped,
      hMat,
      dsize,
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      new cv.Scalar(255),
    );
    cv.warpPerspective(ones, mask, hMat, dsize, cv.INTER_NEAREST, cv.BORDER_CONSTANT, new cv.Scalar(0));
    return computeInkNcc(leftDs.data, warped.data, mask.data);
  } finally {
    warped.delete();
    mask.delete();
    ones.delete();
    hMat.delete();
  }
}

function refineWithEcc(
  cv: CvModule,
  leftDsBlur: CvModule,
  rightDsBlur: CvModule,
  initialHFull: Mat3x3,
  dsScaleX: number,
  dsScaleY: number,
  w: number,
  h: number,
  motionType: number,
  maxIters: number,
): Mat3x3 | null {
  const sMat: Mat3x3 = [dsScaleX, 0, 0, 0, dsScaleY, 0, 0, 0, 1];
  const sInv = invert3x3(sMat);
  if (!sInv) return null;

  const hDs = multiply3x3(multiply3x3(sMat, initialHFull), sInv);
  const wInit = invert3x3(hDs);
  if (!wInit) return null;

  const isHomography = motionType === cv.MOTION_HOMOGRAPHY;
  const warpMat = isHomography
    ? cv.matFromArray(3, 3, cv.CV_32F, [
        wInit[0],
        wInit[1],
        wInit[2],
        wInit[3],
        wInit[4],
        wInit[5],
        wInit[6],
        wInit[7],
        wInit[8],
      ])
    : cv.matFromArray(2, 3, cv.CV_32F, [
        wInit[0],
        wInit[1],
        wInit[2],
        wInit[3],
        wInit[4],
        wInit[5],
      ]);
  const maskMat = new cv.Mat();

  try {
    const epsFlag = cv.TermCriteria_EPS ?? 2;
    const countFlag = cv.TermCriteria_COUNT ?? 1;
    const criteria = new cv.TermCriteria(epsFlag | countFlag, maxIters, 1e-4);
    cv.findTransformECC(leftDsBlur, rightDsBlur, warpMat, motionType, criteria, maskMat, 5);

    const d: Float32Array = warpMat.data32F;
    const wOut: Mat3x3 = isHomography
      ? [d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8]]
      : [d[0], d[1], d[2], d[3], d[4], d[5], 0, 0, 1];
    if (!wOut.every((v) => Number.isFinite(v))) {
      return null;
    }

    const hDsRefined = invert3x3(wOut);
    if (!hDsRefined) return null;

    let candH = multiply3x3(multiply3x3(sInv, hDsRefined), sMat);
    if (isHomography && Math.abs(candH[8]) > 1e-9) {
      const inv8 = 1 / candH[8];
      candH = candH.map((v) => v * inv8) as Mat3x3;
    }

    if (!isReasonableMatrix(candH, w, h).ok) {
      return null;
    }
    if (isHomography && (Math.abs(candH[6]) > 2e-4 || Math.abs(candH[7]) > 2e-4)) {
      return null;
    }
    return candH;
  } catch {
    return null;
  } finally {
    warpMat.delete();
    maskMat.delete();
  }
}

function estimateRegistration(
  cv: CvModule,
  leftNorm: CvModule,
  rightResizedNorm: CvModule,
): { hReg: Mat3x3; info: AlignmentInfo } {
  const w = leftNorm.cols;
  const h = leftNorm.rows;
  const dsMax = 800;
  const dsFactor = Math.max(w, h) > dsMax ? dsMax / Math.max(w, h) : 1;
  const dsW = Math.max(32, Math.round(w * dsFactor));
  const dsH = Math.max(32, Math.round(h * dsFactor));
  const dsScaleX = dsW / w;
  const dsScaleY = dsH / h;

  const leftDs = new cv.Mat();
  const rightDs = new cv.Mat();
  const leftDsBlur = new cv.Mat();
  const rightDsBlur = new cv.Mat();

  try {
    cv.resize(leftNorm, leftDs, new cv.Size(dsW, dsH), 0, 0, cv.INTER_AREA);
    cv.resize(rightResizedNorm, rightDs, new cv.Size(dsW, dsH), 0, 0, cv.INTER_AREA);
    cv.GaussianBlur(leftDs, leftDsBlur, new cv.Size(5, 5), 1.2);
    cv.GaussianBlur(rightDs, rightDsBlur, new cv.Size(5, 5), 1.2);

    const nccBefore = computeInkNcc(leftDsBlur.data, rightDsBlur.data);

    // Fast path: virtually pixel-identical (skip registration overhead)
    if (nccBefore >= 0.995) {
      return {
        hReg: IDENTITY_3X3,
        info: {
          method: 'identity',
          dx: 0,
          dy: 0,
          angleDeg: 0,
          scale: 1,
          nccBefore,
          nccAfter: nccBefore,
          inliers: 0,
          applied: false,
        },
      };
    }

    const minGainFromIdentity = Math.max(0.004, Math.min(0.015, (1 - nccBefore) * 0.18));

    // Feature-based registration via ORB + BFMatcher at higher resolution
    const regMax = 1400;
    const regFactor = Math.max(w, h) > regMax ? regMax / Math.max(w, h) : 1;
    const regW = Math.max(64, Math.round(w * regFactor));
    const regH = Math.max(64, Math.round(h * regFactor));
    const regToFullX = w / regW;
    const regToFullY = h / regH;
    const ransacThresh = Math.max(2.5, Math.min(4.0, 2.5 * (Math.max(w, h) / 1754)));

    const leftReg = new cv.Mat();
    const rightReg = new cv.Mat();
    const kpL = new cv.KeyPointVector();
    const kpR = new cv.KeyPointVector();
    const descL = new cv.Mat();
    const descR = new cv.Mat();
    const matchesVec = new cv.DMatchVectorVector();
    const orb = new cv.ORB(3000);
    const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);

    let bestH: Mat3x3 = IDENTITY_3X3;
    let bestMethod: AlignmentMethod = 'identity';
    let bestNcc = nccBefore;
    let bestInliers = 0;

    try {
      cv.resize(leftNorm, leftReg, new cv.Size(regW, regH), 0, 0, cv.INTER_AREA);
      cv.resize(rightResizedNorm, rightReg, new cv.Size(regW, regH), 0, 0, cv.INTER_AREA);

      const emptyMask = new cv.Mat();
      try {
        orb.detectAndCompute(leftReg, emptyMask, kpL, descL);
        orb.detectAndCompute(rightReg, emptyMask, kpR, descR);
      } finally {
        emptyMask.delete();
      }

      if (descL.rows >= 8 && descR.rows >= 8) {
        matcher.knnMatch(descR, descL, matchesVec, 2);

        const srcPts: number[] = [];
        const dstPts: number[] = [];
        const nMatches = matchesVec.size();
        for (let i = 0; i < nMatches; i++) {
          const pair = matchesVec.get(i);
          if (pair.size() >= 2) {
            const m0 = pair.get(0);
            const m1 = pair.get(1);
            if (m0.distance < 0.78 * m1.distance) {
              const pr = kpR.get(m0.queryIdx).pt;
              const pl = kpL.get(m0.trainIdx).pt;
              srcPts.push(pr.x * regToFullX, pr.y * regToFullY);
              dstPts.push(pl.x * regToFullX, pl.y * regToFullY);
            }
          }
          pair.delete();
        }

        const numGood = srcPts.length / 2;
        if (numGood >= 6) {
          const srcMat = cv.matFromArray(numGood, 1, cv.CV_32FC2, srcPts);
          const dstMat = cv.matFromArray(numGood, 1, cv.CV_32FC2, dstPts);

          // 1) Try RANSAC 2D Affine
          const inliersAff = new cv.Mat();
          let affMat: CvModule | null = null;
          try {
            affMat = cv.estimateAffine2D(
              srcMat,
              dstMat,
              inliersAff,
              cv.RANSAC,
              ransacThresh,
              2000,
              0.99,
              10,
            );
            if (affMat && !affMat.empty() && affMat.rows === 2 && affMat.cols === 3) {
              const d = affMat.data64F;
              const candH: Mat3x3 = [d[0], d[1], d[2], d[3], d[4], d[5], 0, 0, 1];
              const check = isReasonableMatrix(candH, w, h);
              if (check.ok) {
                let inl = 0;
                for (let k = 0; k < inliersAff.rows; k++) {
                  if (inliersAff.data[k] !== 0) inl++;
                }
                const candNcc = estimateNccForTransform(
                  cv,
                  leftDsBlur,
                  rightDsBlur,
                  candH,
                  dsScaleX,
                  dsScaleY,
                );
                if (
                  inl >= 6 &&
                  maxCornerDisplacement(candH, w, h) >= 0.6 &&
                  candNcc > nccBefore + minGainFromIdentity &&
                  candNcc > bestNcc
                ) {
                  bestH = candH;
                  bestMethod = 'orb-affine';
                  bestNcc = candNcc;
                  bestInliers = inl;
                }
              }
            }
          } finally {
            inliersAff.delete();
            if (affMat) affMat.delete();
          }

          // 2) Try RANSAC Homography whenever slight perspective/keystone may remain
          if (numGood >= 12 && bestNcc < 0.99) {
            const inliersH = new cv.Mat();
            let hMat: CvModule | null = null;
            try {
              hMat = cv.findHomography(srcMat, dstMat, cv.RANSAC, ransacThresh + 0.5, inliersH);
              if (hMat && !hMat.empty() && hMat.rows === 3 && hMat.cols === 3) {
                const d = hMat.data64F;
                const candH: Mat3x3 = [d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8]];
                const check = isReasonableMatrix(candH, w, h);
                if (check.ok) {
                  let inl = 0;
                  for (let k = 0; k < inliersH.rows; k++) {
                    if (inliersH.data[k] !== 0) inl++;
                  }
                  const candNcc = estimateNccForTransform(
                    cv,
                    leftDsBlur,
                    rightDsBlur,
                    candH,
                    dsScaleX,
                    dsScaleY,
                  );
                  const minGain = bestMethod === 'identity' ? minGainFromIdentity : 0.006;
                  const dispOk =
                    bestMethod !== 'identity' || maxCornerDisplacement(candH, w, h) >= 0.6;
                  if (inl >= 10 && dispOk && candNcc > bestNcc + minGain) {
                    bestH = candH;
                    bestMethod = 'orb-homography';
                    bestNcc = candNcc;
                    bestInliers = inl;
                  }
                }
              }
            } finally {
              inliersH.delete();
              if (hMat) hMat.delete();
            }
          }

          srcMat.delete();
          dstMat.delete();
        }
      }
    } finally {
      leftReg.delete();
      rightReg.delete();
      kpL.delete();
      kpR.delete();
      descL.delete();
      descR.delete();
      matchesVec.delete();
      orb.delete();
      matcher.delete();
    }

    // 3) Fallback: translation via matchTemplate on central crop if ORB didn't improve NCC
    if (bestMethod === 'identity' && nccBefore < 0.92) {
      const marginX = Math.max(12, Math.round(dsW * 0.12));
      const marginY = Math.max(12, Math.round(dsH * 0.12));
      if (dsW - marginX * 2 > 48 && dsH - marginY * 2 > 48) {
        const tplRect = new cv.Rect(marginX, marginY, dsW - marginX * 2, dsH - marginY * 2);
        const tpl = rightDsBlur.roi(tplRect);
        const res = new cv.Mat();
        try {
          cv.matchTemplate(leftDsBlur, tpl, res, cv.TM_CCOEFF_NORMED);
          const minMax = cv.minMaxLoc(res);
          const shiftXDs = minMax.maxLoc.x - marginX;
          const shiftYDs = minMax.maxLoc.y - marginY;
          const dxFull = shiftXDs / dsScaleX;
          const dyFull = shiftYDs / dsScaleY;
          const candH: Mat3x3 = [1, 0, dxFull, 0, 1, dyFull, 0, 0, 1];
          const candNcc = estimateNccForTransform(
            cv,
            leftDsBlur,
            rightDsBlur,
            candH,
            dsScaleX,
            dsScaleY,
          );
          if (
            maxCornerDisplacement(candH, w, h) >= 0.6 &&
            candNcc > bestNcc + 0.03
          ) {
            bestH = candH;
            bestMethod = 'translation';
            bestNcc = candNcc;
            bestInliers = 0;
          }
        } finally {
          tpl.delete();
          res.delete();
        }
      }
    }

    // 4) Sub-pixel ECC refinement (affine, then homography if keystone remains)
    if (bestNcc < 0.995) {
      const affEccH = refineWithEcc(
        cv,
        leftDsBlur,
        rightDsBlur,
        bestH,
        dsScaleX,
        dsScaleY,
        w,
        h,
        cv.MOTION_AFFINE,
        40,
      );
      if (affEccH) {
        const candNcc = estimateNccForTransform(
          cv,
          leftDsBlur,
          rightDsBlur,
          affEccH,
          dsScaleX,
          dsScaleY,
        );
        const accepted =
          bestMethod === 'identity'
            ? maxCornerDisplacement(affEccH, w, h) >= 0.6 &&
              candNcc > nccBefore + minGainFromIdentity
            : candNcc > bestNcc + 0.002;
        if (accepted) {
          bestH = affEccH;
          bestMethod = bestMethod === 'identity' ? 'orb-affine' : bestMethod;
          bestNcc = candNcc;
        }
      }

      if (bestNcc < 0.985) {
        const homEccH = refineWithEcc(
          cv,
          leftDsBlur,
          rightDsBlur,
          bestH,
          dsScaleX,
          dsScaleY,
          w,
          h,
          cv.MOTION_HOMOGRAPHY,
          35,
        );
        if (homEccH) {
          const candNcc = estimateNccForTransform(
            cv,
            leftDsBlur,
            rightDsBlur,
            homEccH,
            dsScaleX,
            dsScaleY,
          );
          const accepted =
            bestMethod === 'identity'
              ? maxCornerDisplacement(homEccH, w, h) >= 0.6 &&
                candNcc > nccBefore + minGainFromIdentity + 0.002
              : candNcc > bestNcc + 0.004;
          if (accepted) {
            bestH = homEccH;
            bestMethod = 'orb-homography';
            bestNcc = candNcc;
          }
        }
      }
    }

    if (bestMethod === 'identity') {
      return {
        hReg: IDENTITY_3X3,
        info: {
          method: 'identity',
          dx: 0,
          dy: 0,
          angleDeg: 0,
          scale: 1,
          nccBefore,
          nccAfter: nccBefore,
          inliers: 0,
          applied: false,
        },
      };
    }

    const stats = isReasonableMatrix(bestH, w, h);
    return {
      hReg: bestH,
      info: {
        method: bestMethod,
        dx: stats.dx,
        dy: stats.dy,
        angleDeg: stats.angleDeg,
        scale: stats.scale,
        nccBefore,
        nccAfter: bestNcc,
        inliers: bestInliers,
        applied: true,
      },
    };
  } finally {
    leftDs.delete();
    rightDs.delete();
    leftDsBlur.delete();
    rightDsBlur.delete();
  }
}

export function preparePagePair(
  cv: CvModule,
  pageIndex: number,
  leftRgba: Uint8ClampedArray,
  leftW: number,
  leftH: number,
  rightRgba: Uint8ClampedArray,
  rightW: number,
  rightH: number,
  dpi: CompareDpi,
): PreparedPageData {
  const leftMat = cv.matFromArray(leftH, leftW, cv.CV_8UC4, leftRgba);
  const rightMat = cv.matFromArray(rightH, rightW, cv.CV_8UC4, rightRgba);
  const leftGray = new cv.Mat();
  const rightGray = new cv.Mat();
  const rightResized = new cv.Mat();

  let leftNormMat: CvModule | null = null;
  let rightNormMat: CvModule | null = null;
  let rightAlignedMat: CvModule | null = null;
  let validMaskMat: CvModule | null = null;

  try {
    cv.cvtColor(leftMat, leftGray, cv.COLOR_RGBA2GRAY);
    cv.cvtColor(rightMat, rightGray, cv.COLOR_RGBA2GRAY);

    // Pre-resize Right into Left dimensions (scale matrix S maps original Right -> canvas)
    let sx = 1;
    let sy = 1;
    if (rightW !== leftW || rightH !== leftH) {
      sx = leftW / rightW;
      sy = leftH / rightH;
      cv.resize(rightGray, rightResized, new cv.Size(leftW, leftH), 0, 0, cv.INTER_AREA);
    } else {
      rightGray.copyTo(rightResized);
    }
    const sMat: Mat3x3 = [sx, 0, 0, 0, sy, 0, 0, 0, 1];

    leftNormMat = normalizePaperBackground(cv, leftGray);
    rightNormMat = normalizePaperBackground(cv, rightResized);

    const { hReg, info } = estimateRegistration(cv, leftNormMat, rightNormMat);
    const mTotal = multiply3x3(hReg, sMat);
    const mInv = invert3x3(mTotal) ?? IDENTITY_3X3;

    const isWarped = info.applied;
    rightAlignedMat = new cv.Mat();
    validMaskMat = new cv.Mat(leftH, leftW, cv.CV_8UC1, new cv.Scalar(255));

    if (isWarped) {
      const hMat = cv.matFromArray(3, 3, cv.CV_64F, hReg);
      const ones = new cv.Mat(leftH, leftW, cv.CV_8UC1, new cv.Scalar(255));
      const erodeKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 15));
      try {
        const dsize = new cv.Size(leftW, leftH);
        cv.warpPerspective(
          rightNormMat,
          rightAlignedMat,
          hMat,
          dsize,
          cv.INTER_LINEAR,
          cv.BORDER_CONSTANT,
          new cv.Scalar(255),
        );
        cv.warpPerspective(
          ones,
          validMaskMat,
          hMat,
          dsize,
          cv.INTER_NEAREST,
          cv.BORDER_CONSTANT,
          new cv.Scalar(0),
        );
        cv.erode(
          validMaskMat,
          validMaskMat,
          erodeKernel,
          new cv.Point(-1, -1),
          1,
          cv.BORDER_CONSTANT,
          new cv.Scalar(0),
        );
        // Also zero out a small outer frame strip on warped scans to avoid scan-edge crop slivers
        const borderPx = Math.max(6, Math.round(6 * (dpi / 150)));
        const vm: Uint8Array = validMaskMat.data;
        for (let y = 0; y < leftH; y++) {
          const rowOff = y * leftW;
          if (y < borderPx || y >= leftH - borderPx) {
            vm.fill(0, rowOff, rowOff + leftW);
          } else {
            for (let x = 0; x < borderPx; x++) {
              vm[rowOff + x] = 0;
              vm[rowOff + leftW - 1 - x] = 0;
            }
          }
        }
      } finally {
        hMat.delete();
        ones.delete();
        erodeKernel.delete();
      }
    } else {
      rightNormMat.copyTo(rightAlignedMat);
    }

    // Copy to plain JS Uint8Array so no WASM cv.Mat stays cached between runs
    return {
      pageIndex,
      width: leftW,
      height: leftH,
      rightOrigWidth: rightW,
      rightOrigHeight: rightH,
      dpi,
      leftNorm: new Uint8Array(leftNormMat.data),
      rightAlignedNorm: new Uint8Array(rightAlignedMat.data),
      validMask: new Uint8Array(validMaskMat.data),
      mTotal,
      mInv,
      alignment: info,
      isWarped,
    };
  } finally {
    leftMat.delete();
    rightMat.delete();
    leftGray.delete();
    rightGray.delete();
    rightResized.delete();
    if (leftNormMat) leftNormMat.delete();
    if (rightNormMat) rightNormMat.delete();
    if (rightAlignedMat) rightAlignedMat.delete();
    if (validMaskMat) validMaskMat.delete();
  }
}

function separableMinMax2D(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number,
): { minOut: Uint8Array; maxOut: Uint8Array } {
  const len = w * h;
  const tmpMin = new Uint8Array(len);
  const tmpMax = new Uint8Array(len);
  const minOut = new Uint8Array(len);
  const maxOut = new Uint8Array(len);

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const xStart = x - radius < 0 ? 0 : x - radius;
      const xEnd = x + radius >= w ? w - 1 : x + radius;
      let mn = 255;
      let mx = 0;
      for (let xx = xStart; xx <= xEnd; xx++) {
        const v = src[rowOff + xx];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      tmpMin[rowOff + x] = mn;
      tmpMax[rowOff + x] = mx;
    }
  }

  for (let y = 0; y < h; y++) {
    const yStart = y - radius < 0 ? 0 : y - radius;
    const yEnd = y + radius >= h ? h - 1 : y + radius;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      let mn = 255;
      let mx = 0;
      for (let yy = yStart; yy <= yEnd; yy++) {
        const idx = yy * w + x;
        const vMin = tmpMin[idx];
        const vMax = tmpMax[idx];
        if (vMin < mn) mn = vMin;
        if (vMax > mx) mx = vMax;
      }
      minOut[rowOff + x] = mn;
      maxOut[rowOff + x] = mx;
    }
  }

  return { minOut, maxOut };
}

function binaryOpenRect(bin: Uint8Array, w: number, h: number, kSize: number): Uint8Array {
  const len = w * h;
  if (kSize <= 1) return bin;
  const anchor = Math.floor(kSize / 2);
  const lo = -anchor;
  const hi = kSize - 1 - anchor;

  const eroded = new Uint8Array(len);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let ok = 1;
      for (let ky = lo; ky <= hi && ok; ky++) {
        const yy = y + ky;
        if (yy < 0 || yy >= h) {
          ok = 0;
          break;
        }
        const rowOff = yy * w;
        for (let kx = lo; kx <= hi; kx++) {
          const xx = x + kx;
          if (xx < 0 || xx >= w || bin[rowOff + xx] === 0) {
            ok = 0;
            break;
          }
        }
      }
      eroded[y * w + x] = ok;
    }
  }

  const out = new Uint8Array(len);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let hit = 0;
      for (let ky = lo; ky <= hi && !hit; ky++) {
        const yy = y + ky;
        if (yy < 0 || yy >= h) continue;
        const rowOff = yy * w;
        for (let kx = lo; kx <= hi; kx++) {
          const xx = x + kx;
          if (xx >= 0 && xx < w && eroded[rowOff + xx] !== 0) {
            hit = 1;
            break;
          }
        }
      }
      out[y * w + x] = hit;
    }
  }

  return out;
}

function estimateStrokeInkLevel(
  grayData: Uint8Array,
  stride: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const hist = new Uint32Array(256);
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    const rowOff = y * stride;
    for (let x = x0; x <= x1; x++) {
      const ink = 255 - grayData[rowOff + x];
      if (ink >= 30) {
        hist[ink] += 1;
        total += 1;
      }
    }
  }
  if (total < 16) return 200;
  const target = Math.ceil(total * 0.85);
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) return v;
  }
  return 200;
}

function percentileFromHist(
  hist: Uint32Array,
  offset: number,
  total: number,
  q: number,
): number {
  if (total <= 0) return 0;
  const target = Math.ceil(total * q);
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[offset + v];
    if (acc >= target) return v;
  }
  return 255;
}

interface CandidateVerifyResult {
  keep: boolean;
  changedPixels?: number;
  intensitySum?: number;
  p90Intensity?: number;
  tightBounds?: { x0: number; y0: number; x1: number; y1: number };
}

function verifyWarpedCandidate(
  cv: CvModule,
  leftBlur: CvModule,
  rightBlur: CvModule,
  maskD: Uint8Array,
  w: number,
  h: number,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
  dpiScale: number,
  envRadius: number,
  openSize: number,
  threshold: number,
  minChangedPx: number,
  sensitivity: number,
  maxShift: number,
): CandidateVerifyResult {
  const lData: Uint8Array = leftBlur.data;
  const rData: Uint8Array = rightBlur.data;

  // V1: Quick addition/deletion guard (stamp, signature, deleted bullet, etc.)
  const vx0 = Math.max(0, bx0 - 2);
  const vy0 = Math.max(0, by0 - 2);
  const vx1 = Math.min(w - 1, bx1 + 2);
  const vy1 = Math.min(h - 1, by1 + 2);
  let leftInkPx = 0;
  let rightInkPx = 0;
  for (let y = vy0; y <= vy1; y++) {
    const rowOff = y * w;
    for (let x = vx0; x <= vx1; x++) {
      const idx = rowOff + x;
      if (maskD[idx] === 0) continue;
      if (lData[idx] < 210) leftInkPx++;
      if (rData[idx] < 210) rightInkPx++;
    }
  }
  const maxInkPx = Math.max(leftInkPx, rightInkPx);
  const minInkPx = Math.min(leftInkPx, rightInkPx);
  if (maxInkPx >= minChangedPx && minInkPx < 0.15 * maxInkPx) {
    return { keep: true };
  }

  // V2: Context-anchored local shift search (±maxShift)
  const ctx = Math.round(12 * dpiScale);
  const tx0 = Math.max(0, bx0 - ctx);
  const ty0 = Math.max(0, by0 - ctx);
  const tx1 = Math.min(w, bx1 + 1 + ctx);
  const ty1 = Math.min(h, by1 + 1 + ctx);
  const tw = tx1 - tx0;
  const th = ty1 - ty0;

  const sx0 = Math.max(0, tx0 - maxShift);
  const sy0 = Math.max(0, ty0 - maxShift);
  const sx1 = Math.min(w, tx1 + maxShift);
  const sy1 = Math.min(h, ty1 + maxShift);
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;

  let bestDx = 0;
  let bestDy = 0;
  if (tw >= 6 && th >= 6 && sw > tw && sh > th) {
    const tplRect = new cv.Rect(tx0, ty0, tw, th);
    const searchRect = new cv.Rect(sx0, sy0, sw, sh);
    const leftTpl = leftBlur.roi(tplRect);
    const rightSearch = rightBlur.roi(searchRect);
    const res = new cv.Mat();
    let tplUse: CvModule = leftTpl;
    let searchUse: CvModule = rightSearch;
    let resizedTpl: CvModule | null = null;
    let resizedSearch: CvModule | null = null;
    try {
      let scaleBack = 1;
      if (tw * th > 160000) {
        scaleBack = 2;
        resizedTpl = new cv.Mat();
        resizedSearch = new cv.Mat();
        cv.resize(
          leftTpl,
          resizedTpl,
          new cv.Size(Math.max(4, Math.floor(tw / 2)), Math.max(4, Math.floor(th / 2))),
          0,
          0,
          cv.INTER_AREA,
        );
        cv.resize(
          rightSearch,
          resizedSearch,
          new cv.Size(Math.max(5, Math.floor(sw / 2)), Math.max(5, Math.floor(sh / 2))),
          0,
          0,
          cv.INTER_AREA,
        );
        if (resizedSearch.cols > resizedTpl.cols && resizedSearch.rows > resizedTpl.rows) {
          tplUse = resizedTpl;
          searchUse = resizedSearch;
        } else {
          scaleBack = 1;
        }
      }
      cv.matchTemplate(searchUse, tplUse, res, cv.TM_CCOEFF_NORMED);
      const minMax = cv.minMaxLoc(res);
      if (Number.isFinite(minMax.maxVal) && minMax.maxVal >= 0.35) {
        bestDx = sx0 + minMax.maxLoc.x * scaleBack - tx0;
        bestDy = sy0 + minMax.maxLoc.y * scaleBack - ty0;
      }
    } finally {
      if (resizedTpl) resizedTpl.delete();
      if (resizedSearch) resizedSearch.delete();
      res.delete();
      leftTpl.delete();
      rightSearch.delete();
    }
  }

  // V3: Tight evaluation bounds at (bestDx, bestDy)
  const ex0 = Math.max(0, Math.max(0, -bestDx), bx0 - 2);
  const ey0 = Math.max(0, Math.max(0, -bestDy), by0 - 2);
  const ex1 = Math.min(w - 1, w - 1 - bestDx, bx1 + 2);
  const ey1 = Math.min(h - 1, h - 1 - bestDy, by1 + 2);
  if (ex1 < ex0 || ey1 < ey0) {
    return { keep: true };
  }

  // V4: Local ink-contrast normalization + locally aligned envelope check
  const p85L = estimateStrokeInkLevel(lData, w, tx0, ty0, tx1 - 1, ty1 - 1);
  const rx0 = Math.max(0, Math.min(w - 1, tx0 + bestDx));
  const ry0 = Math.max(0, Math.min(h - 1, ty0 + bestDy));
  const rx1 = Math.max(rx0, Math.min(w - 1, tx1 - 1 + bestDx));
  const ry1 = Math.max(ry0, Math.min(h - 1, ty1 - 1 + bestDy));
  const p85R = estimateStrokeInkLevel(rData, w, rx0, ry0, rx1, ry1);

  const gainL = 240 / Math.max(85, p85L);
  const gainR = 240 / Math.max(85, p85R);

  const rStroke = Math.max(2, Math.round(2 * dpiScale));
  const pad = rStroke + 1;
  const px0 = Math.max(0, ex0 - pad);
  const py0 = Math.max(0, ey0 - pad);
  const px1 = Math.min(w - 1, ex1 + pad);
  const py1 = Math.min(h - 1, ey1 + pad);
  const pw = px1 - px0 + 1;
  const ph = py1 - py0 + 1;

  const normInkL = new Uint8Array(pw * ph);
  const normInkR = new Uint8Array(pw * ph);
  for (let py = 0; py < ph; py++) {
    const ly = py0 + py;
    const ry = ly + bestDy;
    const pRow = py * pw;
    const lRow = ly * w;
    const rValidY = ry >= 0 && ry < h;
    const rRow = ry * w;
    for (let px = 0; px < pw; px++) {
      const lx = px0 + px;
      const rx = lx + bestDx;
      const li = Math.round((255 - lData[lRow + lx]) * gainL);
      normInkL[pRow + px] = li > 255 ? 255 : li < 0 ? 0 : li;
      if (rValidY && rx >= 0 && rx < w) {
        const ri = Math.round((255 - rData[rRow + rx]) * gainR);
        normInkR[pRow + px] = ri > 255 ? 255 : ri < 0 ? 0 : ri;
      }
    }
  }

  const baseL = separableMinMax2D(normInkL, pw, ph, envRadius);
  const baseR = separableMinMax2D(normInkR, pw, ph, envRadius);

  const ew = ex1 - ex0 + 1;
  const eh = ey1 - ey0 + 1;
  const binBase = new Uint8Array(ew * eh);
  const envD = new Uint8Array(ew * eh);

  for (let ey = 0; ey < eh; ey++) {
    const y = ey0 + ey;
    const pRow = (y - py0) * pw;
    const eRow = ey * ew;
    const lRow = y * w;
    for (let ex = 0; ex < ew; ex++) {
      const x = ex0 + ex;
      if (maskD[lRow + x] === 0) continue;
      const pIdx = pRow + (x - px0);
      const lv = normInkL[pIdx];
      const rv = normInkR[pIdx];
      let d1 = 0;
      if (lv < baseR.minOut[pIdx]) d1 = baseR.minOut[pIdx] - lv;
      else if (lv > baseR.maxOut[pIdx]) d1 = lv - baseR.maxOut[pIdx];
      let d2 = 0;
      if (rv < baseL.minOut[pIdx]) d2 = baseL.minOut[pIdx] - rv;
      else if (rv > baseL.maxOut[pIdx]) d2 = rv - baseL.maxOut[pIdx];
      const d = d1 > d2 ? d1 : d2;
      if (d >= threshold) {
        binBase[eRow + ex] = 1;
        envD[eRow + ex] = d;
      }
    }
  }

  const openBase = binaryOpenRect(binBase, ew, eh, openSize);
  const hist = new Uint32Array(256);
  let alignedChangedPx = 0;
  let alignedIntensitySum = 0;
  let obMinX = w;
  let obMinY = h;
  let obMaxX = -1;
  let obMaxY = -1;
  for (let ey = 0; ey < eh; ey++) {
    const y = ey0 + ey;
    const eRow = ey * ew;
    for (let ex = 0; ex < ew; ex++) {
      const i = eRow + ex;
      if (openBase[i] !== 0) {
        const x = ex0 + ex;
        const dVal = envD[i];
        alignedChangedPx++;
        alignedIntensitySum += dVal;
        hist[dVal] += 1;
        if (x < obMinX) obMinX = x;
        if (x > obMaxX) obMaxX = x;
        if (y < obMinY) obMinY = y;
        if (y > obMaxY) obMaxY = y;
      }
    }
  }

  if (alignedChangedPx < minChangedPx) {
    return { keep: false };
  }

  const alignedP90 = percentileFromHist(hist, 0, alignedChangedPx, 0.9);

  // Compute survivingNcc masked ONLY to pixels near surviving openBase changes
  const nccMaskRadius = Math.max(4, Math.round(6 * dpiScale));
  const nccMask = separableMinMax2D(openBase, ew, eh, nccMaskRadius).maxOut;

  let sumL = 0;
  let sumR = 0;
  let nValid = 0;
  for (let ey = 0; ey < eh; ey++) {
    const y = ey0 + ey;
    const lRow = y * w;
    const rRow = (y + bestDy) * w;
    const eRow = ey * ew;
    for (let ex = 0; ex < ew; ex++) {
      if (nccMask[eRow + ex] === 0) continue;
      const x = ex0 + ex;
      const lIdx = lRow + x;
      if (maskD[lIdx] === 0) continue;
      sumL += 255 - lData[lIdx];
      sumR += 255 - rData[rRow + x + bestDx];
      nValid++;
    }
  }

  let survivingNcc = 0;
  if (nValid >= 16) {
    const meanL = sumL / nValid;
    const meanR = sumR / nValid;
    let num = 0;
    let denL = 0;
    let denR = 0;
    for (let ey = 0; ey < eh; ey++) {
      const y = ey0 + ey;
      const lRow = y * w;
      const rRow = (y + bestDy) * w;
      const eRow = ey * ew;
      for (let ex = 0; ex < ew; ex++) {
        if (nccMask[eRow + ex] === 0) continue;
        const x = ex0 + ex;
        const lIdx = lRow + x;
        if (maskD[lIdx] === 0) continue;
        const dl = 255 - lData[lIdx] - meanL;
        const dr = 255 - rData[rRow + x + bestDx] - meanR;
        num += dl * dr;
        denL += dl * dl;
        denR += dr * dr;
      }
    }
    const denom = Math.sqrt(denL * denR);
    survivingNcc = denom < 1e-6 ? 1 : num / denom;
  }

  // V5: Bold stroke-thickening / resolution halo check
  const nccRejectThresh = Math.min(0.92, 0.78 + Math.max(0, sensitivity - 55) * 0.003);
  if (survivingNcc >= nccRejectThresh) {
    const strokeL = separableMinMax2D(normInkL, pw, ph, rStroke);
    const strokeR = separableMinMax2D(normInkR, pw, ph, rStroke);
    const orphanBin = new Uint8Array(ew * eh);

    for (let ey = 0; ey < eh; ey++) {
      const y = ey0 + ey;
      const pRow = (y - py0) * pw;
      const eRow = ey * ew;
      const lRow = y * w;
      for (let ex = 0; ex < ew; ex++) {
        const x = ex0 + ex;
        if (maskD[lRow + x] === 0) continue;
        const pIdx = pRow + (x - px0);
        const lv = normInkL[pIdx];
        const rv = normInkR[pIdx];
        if ((lv >= 110 && strokeR.maxOut[pIdx] < 55) || (rv >= 110 && strokeL.maxOut[pIdx] < 55)) {
          orphanBin[eRow + ex] = 1;
        }
      }
    }

    const openOrphan = binaryOpenRect(orphanBin, ew, eh, openSize);
    let orphanPx = 0;
    for (let i = 0; i < ew * eh; i++) {
      if (openOrphan[i] !== 0) orphanPx++;
    }
    const minOrphanPx = Math.max(6, Math.round(6 * dpiScale * dpiScale));
    if (orphanPx < minOrphanPx) {
      return { keep: false };
    }
  }

  return {
    keep: true,
    changedPixels: alignedChangedPx,
    intensitySum: alignedIntensitySum,
    p90Intensity: alignedP90,
    tightBounds:
      obMaxX >= obMinX ? { x0: obMinX, y0: obMinY, x1: obMaxX, y1: obMaxY } : undefined,
  };
}

export function extractPageDiffs(
  cv: CvModule,
  prepared: PreparedPageData,
  params: CompareParams,
  suppressMask?: Uint8Array,
): RawPageDiff[] {
  const { width: w, height: h, dpi, isWarped } = prepared;
  const dpiScale = dpi / 150;

  const leftMat = cv.matFromArray(h, w, cv.CV_8UC1, prepared.leftNorm);
  const rightMat = cv.matFromArray(h, w, cv.CV_8UC1, prepared.rightAlignedNorm);
  const leftBlur = new cv.Mat();
  const rightBlur = new cv.Mat();

  const envRadius = Math.max(1, Math.round(dpiScale));
  const envKSize = envRadius * 2 + 1;
  const envKernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(envKSize, envKSize));

  const lMin = new cv.Mat();
  const lMax = new cv.Mat();
  const rMin = new cv.Mat();
  const rMax = new cv.Mat();

  const binRaw = new cv.Mat(h, w, cv.CV_8UC1, new cv.Scalar(0));
  const binClean = new cv.Mat();
  const binDil1 = new cv.Mat();
  const binDil2 = new cv.Mat();

  const openSize = Math.max(2, Math.round(2 * dpiScale));
  const openKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(openSize, openSize));

  const mergeMul = Math.max(0.4, Math.min(2.2, params.mergeDistance));
  const hKx = Math.max(3, Math.round(16 * dpiScale * mergeMul));
  const hKy = Math.max(3, Math.round(4 * dpiScale * mergeMul));
  const vKx = Math.max(3, Math.round(5 * dpiScale * mergeMul));
  const vKy = Math.max(3, Math.round(9 * dpiScale * mergeMul));
  const dilKernelH = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(hKx, hKy));
  const dilKernelV = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(vKx, vKy));

  const labels = new cv.Mat();
  const stats = new cv.Mat();
  const centroids = new cv.Mat();

  try {
    const blurSigma = isWarped ? 0.75 : 0.6;
    cv.GaussianBlur(leftMat, leftBlur, new cv.Size(3, 3), blurSigma);
    cv.GaussianBlur(rightMat, rightBlur, new cv.Size(3, 3), blurSigma);

    cv.erode(leftBlur, lMin, envKernel);
    cv.dilate(leftBlur, lMax, envKernel);
    cv.erode(rightBlur, rMin, envKernel);
    cv.dilate(rightBlur, rMax, envKernel);

    // Map sensitivity (0..100) to intensity threshold:
    // sens=55 -> ~34 digital, ~48 warped scan; sens=100 -> ~16; sens=0 -> ~80
    const baseThresh = isWarped ? 48 : 34;
    const threshold = Math.max(
      14,
      Math.min(110, Math.round(baseThresh + (55 - params.sensitivity) * 0.65)),
    );

    const len = w * h;
    const lData: Uint8Array = leftBlur.data;
    const rData: Uint8Array = rightBlur.data;
    const lMinD: Uint8Array = lMin.data;
    const lMaxD: Uint8Array = lMax.data;
    const rMinD: Uint8Array = rMin.data;
    const rMaxD: Uint8Array = rMax.data;
    const maskD = prepared.validMask;
    const binD: Uint8Array = binRaw.data;
    const envDiff = new Uint8Array(len);

    for (let i = 0; i < len; i++) {
      if (maskD[i] === 0) continue;
      if (suppressMask && suppressMask[i] !== 0) continue;
      const lv = lData[i];
      const rv = rData[i];
      let d1 = 0;
      if (lv < rMinD[i]) d1 = rMinD[i] - lv;
      else if (lv > rMaxD[i]) d1 = lv - rMaxD[i];
      let d2 = 0;
      if (rv < lMinD[i]) d2 = lMinD[i] - rv;
      else if (rv > lMaxD[i]) d2 = rv - lMaxD[i];
      const d = d1 > d2 ? d1 : d2;
      if (d >= threshold) {
        envDiff[i] = d;
        binD[i] = 255;
      }
    }

    // Suppress isolated dust specks
    cv.morphologyEx(binRaw, binClean, cv.MORPH_OPEN, openKernel);

    // Anisotropic word/line clustering
    cv.dilate(binClean, binDil1, dilKernelH);
    cv.dilate(binDil1, binDil2, dilKernelV);

    const numLabels = cv.connectedComponentsWithStats(binDil2, labels, stats, centroids, 8, cv.CV_32S);
    if (numLabels <= 1) {
      return [];
    }

    const labelData: Int32Array = labels.data32S;
    const cleanData: Uint8Array = binClean.data;

    const changedCounts = new Float64Array(numLabels);
    const intensitySums = new Float64Array(numLabels);
    const intensityHists = new Uint32Array(numLabels * 256);
    const minXs = new Int32Array(numLabels).fill(w);
    const minYs = new Int32Array(numLabels).fill(h);
    const maxXs = new Int32Array(numLabels).fill(-1);
    const maxYs = new Int32Array(numLabels).fill(-1);

    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const idx = rowOff + x;
        if (cleanData[idx] === 0) continue;
        const lbl = labelData[idx];
        if (lbl <= 0) continue;
        const dVal = envDiff[idx];
        changedCounts[lbl] += 1;
        intensitySums[lbl] += dVal;
        intensityHists[(lbl << 8) + dVal] += 1;
        if (x < minXs[lbl]) minXs[lbl] = x;
        if (x > maxXs[lbl]) maxXs[lbl] = x;
        if (y < minYs[lbl]) minYs[lbl] = y;
        if (y > maxYs[lbl]) maxYs[lbl] = y;
      }
    }

    // Scale min pixel threshold with DPI^2 so sensitivity stays consistent across 150/200/300 DPI
    const minChangedPx = Math.round(14 * dpiScale * dpiScale);
    const padPx = Math.round(5 * dpiScale);
    const results: RawPageDiff[] = [];

    // Cross-domain contrast check when not globally warped (handles 0-deg digital vs scan)
    const shouldVerifyCandidates =
      isWarped ||
      Math.abs(
        estimateStrokeInkLevel(lData, w, 0, 0, w - 1, h - 1) -
          estimateStrokeInkLevel(rData, w, 0, 0, w - 1, h - 1),
      ) >= 35;
    const verifyMaxShift = Math.round((isWarped ? 6 : 1) * dpiScale);

    for (let lbl = 1; lbl < numLabels; lbl++) {
      const rawCount = changedCounts[lbl];
      if (rawCount < minChangedPx || maxXs[lbl] < 0) continue;

      let count = rawCount;
      let intensitySum = intensitySums[lbl];
      let p90Intensity = percentileFromHist(intensityHists, lbl << 8, rawCount, 0.9);
      let bx0 = minXs[lbl];
      let by0 = minYs[lbl];
      let bx1 = maxXs[lbl];
      let by1 = maxYs[lbl];

      if (shouldVerifyCandidates) {
        const verified = verifyWarpedCandidate(
          cv,
          leftBlur,
          rightBlur,
          maskD,
          w,
          h,
          bx0,
          by0,
          bx1,
          by1,
          dpiScale,
          envRadius,
          openSize,
          threshold,
          minChangedPx,
          params.sensitivity,
          verifyMaxShift,
        );
        if (!verified.keep) continue;
        if (
          verified.changedPixels !== undefined &&
          verified.intensitySum !== undefined &&
          verified.p90Intensity !== undefined
        ) {
          count = verified.changedPixels;
          intensitySum = verified.intensitySum;
          p90Intensity = verified.p90Intensity;
        }
        if (verified.tightBounds) {
          bx0 = verified.tightBounds.x0;
          by0 = verified.tightBounds.y0;
          bx1 = verified.tightBounds.x1;
          by1 = verified.tightBounds.y1;
        }
      }

      const x0 = Math.max(0, bx0 - padPx);
      const y0 = Math.max(0, by0 - padPx);
      const x1 = Math.min(w, bx1 + 1 + padPx);
      const y1 = Math.min(h, by1 + 1 + padPx);

      const meanIntensity = intensitySum / count;
      const score = computeDiffScore(count, p90Intensity, 'balanced');
      const alignedBox = normalizeBoxFromPx(x0, y0, x1, y1, w, h);
      const rightBox = projectBoxToRight(
        prepared.mInv,
        x0,
        y0,
        x1,
        y1,
        prepared.rightOrigWidth,
        prepared.rightOrigHeight,
      );

      results.push({
        id: `p${prepared.pageIndex}-d${lbl}`,
        pageIndex: prepared.pageIndex,
        kind: 'diff',
        leftBox: alignedBox,
        alignedBox,
        rightBox,
        score,
        changedPixels: count,
        meanIntensity,
        p90Intensity,
      });
    }

    results.sort((a, b) => b.score - a.score);
    return results;
  } finally {
    leftMat.delete();
    rightMat.delete();
    leftBlur.delete();
    rightBlur.delete();
    envKernel.delete();
    lMin.delete();
    lMax.delete();
    rMin.delete();
    rMax.delete();
    binRaw.delete();
    binClean.delete();
    binDil1.delete();
    binDil2.delete();
    openKernel.delete();
    dilKernelH.delete();
    dilKernelV.delete();
    labels.delete();
    stats.delete();
    centroids.delete();
  }
}

export function extractPageDiffsHybrid(
  cv: CvModule,
  prepared: PreparedPageData,
  params: CompareParams,
  leftText?: PageTextData | null,
  rightText?: PageTextData | null,
): { diffs: RawPageDiff[]; hybridStatus: PageHybridStatus; reflowSuppressedCount: number } {
  if (!params.hybridMode) {
    return {
      diffs: extractPageDiffs(cv, prepared, params),
      hybridStatus: 'off',
      reflowSuppressedCount: 0,
    };
  }

  if (!leftText || !rightText || !canUseHybridOnPage(leftText, rightText)) {
    return {
      diffs: extractPageDiffs(cv, prepared, params),
      hybridStatus: 'fallback-no-text',
      reflowSuppressedCount: 0,
    };
  }

  const analysis = analyzeHybridPageText(leftText, rightText, prepared, params);
  if (!analysis) {
    return {
      diffs: extractPageDiffs(cv, prepared, params),
      hybridStatus: 'fallback-no-text',
      reflowSuppressedCount: 0,
    };
  }

  const visualDiffs = extractPageDiffs(cv, prepared, params, analysis.suppressMask);
  const diffs = mergeVisualAndTextDiffs(visualDiffs, analysis.textDiffs);
  return {
    diffs,
    hybridStatus: 'active',
    reflowSuppressedCount: analysis.reflowSuppressedCount,
  };
}

/**
 * Build aligned padded RGB crops for the Diff Inspector Modal.
 */
export function buildAlignedCrop(
  cv: CvModule,
  leftRgba: Uint8ClampedArray,
  leftW: number,
  leftH: number,
  rightRgba: Uint8ClampedArray,
  rightW: number,
  rightH: number,
  mTotal: Mat3x3,
  alignedBox: NormalizedBox,
  padRatio = 0.28,
): CropComparisonData {
  const bx0 = alignedBox.x * leftW;
  const by0 = alignedBox.y * leftH;
  const bw = alignedBox.w * leftW;
  const bh = alignedBox.h * leftH;
  const padX = Math.max(24, Math.min(180, Math.round(bw * padRatio)));
  const padY = Math.max(20, Math.min(140, Math.round(bh * padRatio)));

  const x0 = Math.max(0, Math.floor(bx0 - padX));
  const y0 = Math.max(0, Math.floor(by0 - padY));
  const x1 = Math.min(leftW, Math.ceil(bx0 + bw + padX));
  const y1 = Math.min(leftH, Math.ceil(by0 + bh + padY));
  const cw = Math.max(16, x1 - x0);
  const ch = Math.max(16, y1 - y0);

  const leftFull = cv.matFromArray(leftH, leftW, cv.CV_8UC4, leftRgba);
  const rightFull = cv.matFromArray(rightH, rightW, cv.CV_8UC4, rightRgba);

  // Shift transform so (x0, y0) maps to (0, 0) in the cropped output
  const tShift: Mat3x3 = [1, 0, -x0, 0, 1, -y0, 0, 0, 1];
  const mCrop = multiply3x3(tShift, mTotal);
  const mCropMat = cv.matFromArray(3, 3, cv.CV_64F, mCrop);
  const rightCrop = new cv.Mat();

  const roiRect = new cv.Rect(x0, y0, cw, ch);
  const leftCrop = leftFull.roi(roiRect);
  const leftContig = new cv.Mat();

  try {
    leftCrop.copyTo(leftContig);
    cv.warpPerspective(
      rightFull,
      rightCrop,
      mCropMat,
      new cv.Size(cw, ch),
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      new cv.Scalar(255, 255, 255, 255),
    );

    const leftOut = new Uint8ClampedArray(leftContig.data);
    const rightOut = new Uint8ClampedArray(rightCrop.data);
    const overlay = new Uint8ClampedArray(cw * ch * 4);

    for (let i = 0; i < cw * ch; i++) {
      const o = i * 4;
      const lg = leftOut[o] * 0.299 + leftOut[o + 1] * 0.587 + leftOut[o + 2] * 0.114;
      const rg = rightOut[o] * 0.299 + rightOut[o + 1] * 0.587 + rightOut[o + 2] * 0.114;
      const delta = rg - lg;
      const absD = Math.abs(delta);
      if (absD < 28) {
        // Desaturated faint background for easy reading
        const bg = Math.round(230 + (Math.min(lg, rg) - 230) * 0.35);
        const clamped = Math.max(110, Math.min(255, bg));
        overlay[o] = clamped;
        overlay[o + 1] = clamped;
        overlay[o + 2] = clamped;
        overlay[o + 3] = 255;
      } else if (delta > 0) {
        // Ink present only on Left (removed on Right) -> Cyan/Blue
        overlay[o] = 25;
        overlay[o + 1] = 130;
        overlay[o + 2] = 235;
        overlay[o + 3] = 255;
      } else {
        // Ink present only on Right (added on Right) -> Red
        overlay[o] = 229;
        overlay[o + 1] = 57;
        overlay[o + 2] = 53;
        overlay[o + 3] = 255;
      }
    }

    return {
      width: cw,
      height: ch,
      leftRgba: leftOut,
      rightAlignedRgba: rightOut,
      diffOverlayRgba: overlay,
    };
  } finally {
    leftContig.delete();
    leftCrop.delete();
    rightCrop.delete();
    mCropMat.delete();
    leftFull.delete();
    rightFull.delete();
  }
}
