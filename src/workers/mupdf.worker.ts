/// <reference lib="webworker" />
import * as mupdf from 'mupdf';
import {
  extractPageTextTokens,
  openPdfDocument,
  renderPdfPageToRgba,
  type MuPdfDocument,
} from '../core/pdfRenderCore';
import type { CompareDpi, PdfSide } from '../core/types';

export type MuPdfWorkerRequest =
  | { id: number; type: 'load'; side: PdfSide; bytes: ArrayBuffer; password?: string }
  | { id: number; type: 'render'; side: PdfSide; pageIndex: number; dpi: CompareDpi }
  | { id: number; type: 'extractText'; side: PdfSide; pageIndex: number }
  | { id: number; type: 'close'; side: PdfSide };

const docs: Record<PdfSide, MuPdfDocument | null> = {
  left: null,
  right: null,
};

function closeDoc(side: PdfSide) {
  const existing = docs[side];
  if (existing) {
    existing.destroy();
    docs[side] = null;
  }
}

self.onmessage = (event: MessageEvent<MuPdfWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'close') {
      closeDoc(msg.side);
      self.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === 'load') {
      closeDoc(msg.side);
      const bytes = new Uint8Array(msg.bytes);
      const { doc, result } = openPdfDocument(mupdf, bytes, msg.password);
      if (doc) {
        docs[msg.side] = doc;
      }
      self.postMessage({ id: msg.id, ok: true, result });
      return;
    }

    if (msg.type === 'render') {
      const doc = docs[msg.side];
      if (!doc) {
        throw new Error(`尚未載入 ${msg.side === 'left' ? '左側' : '右側'} PDF 檔案`);
      }
      const rendered = renderPdfPageToRgba(mupdf, doc, msg.pageIndex, msg.dpi);
      const transferBuf = rendered.rgba.buffer as ArrayBuffer;
      self.postMessage(
        {
          id: msg.id,
          ok: true,
          pageIndex: rendered.pageIndex,
          width: rendered.width,
          height: rendered.height,
          rgba: rendered.rgba,
        },
        [transferBuf],
      );
      return;
    }

    if (msg.type === 'extractText') {
      const doc = docs[msg.side];
      if (!doc) {
        throw new Error(`尚未載入 ${msg.side === 'left' ? '左側' : '右側'} PDF 檔案`);
      }
      const textData = extractPageTextTokens(mupdf, doc, msg.pageIndex);
      self.postMessage({ id: msg.id, ok: true, textData });
      return;
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    self.postMessage({ id: msg.id, ok: false, error });
  }
};
