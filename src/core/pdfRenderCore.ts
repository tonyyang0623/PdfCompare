import type {
  CompareDpi,
  LoadPdfResult,
  NormalizedBox,
  PageRenderResult,
  PageTextData,
  PageTextToken,
} from './types';

export type MuPdfModule = typeof import('mupdf');
export type MuPdfDocument = import('mupdf').Document;

const MAX_DIM = 3600;
const MAX_PIXELS = 10_000_000;

export function openPdfDocument(
  mupdf: MuPdfModule,
  bytes: Uint8Array,
  password?: string,
): { doc: MuPdfDocument | null; result: LoadPdfResult } {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  if (doc.needsPassword()) {
    if (!password) {
      doc.destroy();
      return { doc: null, result: { status: 'password-required' } };
    }
    const ok = doc.authenticatePassword(password);
    if (!ok) {
      doc.destroy();
      return { doc: null, result: { status: 'password-invalid' } };
    }
  }
  return { doc, result: { status: 'ok', pageCount: doc.countPages() } };
}

export function computeRenderScale(
  widthPt: number,
  heightPt: number,
  targetDpi: CompareDpi,
): number {
  const baseScale = targetDpi / 72;
  let w = widthPt * baseScale;
  let h = heightPt * baseScale;

  let factor = 1;
  const maxSide = Math.max(w, h);
  if (maxSide > MAX_DIM) {
    factor = Math.min(factor, MAX_DIM / maxSide);
  }
  const pixels = w * h;
  if (pixels > MAX_PIXELS) {
    factor = Math.min(factor, Math.sqrt(MAX_PIXELS / pixels));
  }
  return baseScale * factor;
}

export function renderPdfPageToRgba(
  mupdf: MuPdfModule,
  doc: MuPdfDocument,
  pageIndex: number,
  dpi: CompareDpi,
): PageRenderResult {
  const page = doc.loadPage(pageIndex);
  try {
    const bounds = page.getBounds();
    const widthPt = Math.max(1, bounds[2] - bounds[0]);
    const heightPt = Math.max(1, bounds[3] - bounds[1]);
    const scale = computeRenderScale(widthPt, heightPt, dpi);
    const matrix = mupdf.Matrix.scale(scale, scale);

    // Render onto opaque white paper with annotations/forms/stamps enabled.
    // For PDFPage, pass usage='Print' to match actual printed output.
    const pixmap = page.isPDF()
      ? (page as import('mupdf').PDFPage).toPixmap(
          matrix,
          mupdf.ColorSpace.DeviceRGB,
          false,
          true,
          'Print',
          'CropBox',
        )
      : page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);

    try {
      const width = pixmap.getWidth();
      const height = pixmap.getHeight();
      const n = pixmap.getNumberOfComponents();
      const stride = pixmap.getStride();
      const src = pixmap.getPixels();

      const rgba = new Uint8ClampedArray(width * height * 4);
      if (n === 3) {
        for (let y = 0; y < height; y++) {
          let sOff = y * stride;
          let dOff = y * width * 4;
          for (let x = 0; x < width; x++) {
            rgba[dOff] = src[sOff];
            rgba[dOff + 1] = src[sOff + 1];
            rgba[dOff + 2] = src[sOff + 2];
            rgba[dOff + 3] = 255;
            sOff += 3;
            dOff += 4;
          }
        }
      } else if (n === 4) {
        for (let y = 0; y < height; y++) {
          let sOff = y * stride;
          let dOff = y * width * 4;
          for (let x = 0; x < width; x++) {
            const a = src[sOff + 3] / 255;
            rgba[dOff] = Math.round(src[sOff] * a + 255 * (1 - a));
            rgba[dOff + 1] = Math.round(src[sOff + 1] * a + 255 * (1 - a));
            rgba[dOff + 2] = Math.round(src[sOff + 2] * a + 255 * (1 - a));
            rgba[dOff + 3] = 255;
            sOff += 4;
            dOff += 4;
          }
        }
      } else {
        for (let y = 0; y < height; y++) {
          let sOff = y * stride;
          let dOff = y * width * 4;
          for (let x = 0; x < width; x++) {
            const g = src[sOff];
            rgba[dOff] = g;
            rgba[dOff + 1] = g;
            rgba[dOff + 2] = g;
            rgba[dOff + 3] = 255;
            sOff += n;
            dOff += 4;
          }
        }
      }

      return { pageIndex, width, height, rgba };
    } finally {
      pixmap.destroy();
    }
  } finally {
    page.destroy();
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const ASCII_ALNUM_RE = /^[A-Za-z0-9]$/;
const WHITESPACE_RE = /^\s$/u;

export function extractPageTextTokens(
  _mupdf: MuPdfModule,
  doc: MuPdfDocument,
  pageIndex: number,
): PageTextData {
  const page = doc.loadPage(pageIndex);
  try {
    const bounds = page.getBounds();
    const bx0 = bounds[0];
    const by0 = bounds[1];
    const bx1 = bounds[2];
    const by1 = bounds[3];
    const pageW = Math.max(1, bx1 - bx0);
    const pageH = Math.max(1, by1 - by0);

    const st = page.toStructuredText('');
    try {
      const tokens: PageTextToken[] = [];
      let charCount = 0;
      let blockIndex = -1;
      let lineIndex = -1;

      let activeRun: {
        text: string;
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
        prevMaxX: number;
        prevMinY: number;
        prevMaxY: number;
        prevH: number;
        lineIndex: number;
        blockIndex: number;
      } | null = null;

      const flushRun = () => {
        if (!activeRun) return;
        const nx0 = clamp01((activeRun.minX - bx0) / pageW);
        const ny0 = clamp01((activeRun.minY - by0) / pageH);
        const nx1 = clamp01((activeRun.maxX - bx0) / pageW);
        const ny1 = clamp01((activeRun.maxY - by0) / pageH);
        tokens.push({
          text: activeRun.text,
          box: {
            x: nx0,
            y: ny0,
            w: Math.max(0.001, nx1 - nx0),
            h: Math.max(0.001, ny1 - ny0),
          },
          lineIndex: activeRun.lineIndex,
          blockIndex: activeRun.blockIndex,
        });
        activeRun = null;
      };

      st.walk({
        beginTextBlock() {
          flushRun();
          blockIndex += 1;
        },
        beginLine() {
          flushRun();
          lineIndex += 1;
        },
        onChar(c, _origin, _font, size, quad) {
          if (!c || WHITESPACE_RE.test(c)) {
            flushRun();
            return;
          }
          if (!Number.isFinite(size) || size <= 0.1) {
            return;
          }
          const minX = Math.min(quad[0], quad[2], quad[4], quad[6]);
          const maxX = Math.max(quad[0], quad[2], quad[4], quad[6]);
          const minY = Math.min(quad[1], quad[3], quad[5], quad[7]);
          const maxY = Math.max(quad[1], quad[3], quad[5], quad[7]);
          if (
            !Number.isFinite(minX) ||
            !Number.isFinite(maxX) ||
            !Number.isFinite(minY) ||
            !Number.isFinite(maxY)
          ) {
            return;
          }
          // Skip chars completely outside CropBox
          if (maxX <= bx0 || minX >= bx1 || maxY <= by0 || minY >= by1) {
            return;
          }

          const charH = Math.max(0.1, maxY - minY);
          charCount += 1;

          if (ASCII_ALNUM_RE.test(c)) {
            if (activeRun && activeRun.lineIndex === lineIndex) {
              const gap = minX - activeRun.prevMaxX;
              const maxGap = Math.max(size * 0.45, activeRun.prevH * 0.45);
              const vOverlap = Math.min(maxY, activeRun.prevMaxY) - Math.max(minY, activeRun.prevMinY);
              if (gap >= -size * 0.5 && gap <= maxGap && vOverlap > 0) {
                activeRun.text += c;
                if (minX < activeRun.minX) activeRun.minX = minX;
                if (minY < activeRun.minY) activeRun.minY = minY;
                if (maxX > activeRun.maxX) activeRun.maxX = maxX;
                if (maxY > activeRun.maxY) activeRun.maxY = maxY;
                activeRun.prevMaxX = maxX;
                activeRun.prevMinY = minY;
                activeRun.prevMaxY = maxY;
                activeRun.prevH = charH;
                return;
              }
            }
            flushRun();
            activeRun = {
              text: c,
              minX,
              minY,
              maxX,
              maxY,
              prevMaxX: maxX,
              prevMinY: minY,
              prevMaxY: maxY,
              prevH: charH,
              lineIndex,
              blockIndex,
            };
            return;
          }

          flushRun();
          const nx0 = clamp01((minX - bx0) / pageW);
          const ny0 = clamp01((minY - by0) / pageH);
          const nx1 = clamp01((maxX - bx0) / pageW);
          const ny1 = clamp01((maxY - by0) / pageH);
          const box: NormalizedBox = {
            x: nx0,
            y: ny0,
            w: Math.max(0.001, nx1 - nx0),
            h: Math.max(0.001, ny1 - ny0),
          };
          tokens.push({
            text: c,
            box,
            lineIndex,
            blockIndex,
          });
        },
        endLine() {
          flushRun();
        },
        endTextBlock() {
          flushRun();
        },
      });

      flushRun();
      return { pageIndex, tokens, charCount };
    } finally {
      st.destroy();
    }
  } finally {
    page.destroy();
  }
}
