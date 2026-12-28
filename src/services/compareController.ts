import type {
  AlignmentInfo,
  CompareDpi,
  CompareParams,
  CropComparisonData,
  GlobalRankResult,
  LoadPdfResult,
  NormalizedBox,
  PageHybridStatus,
  PagePairMeta,
  PageTextData,
  PdfSide,
} from '../core/types';

export interface RenderedPageDisplay {
  pageIndex: number;
  width: number;
  height: number;
  url: string;
}

export interface CompareProgress {
  phase: 'init-cv' | 'rendering' | 'ranking' | 'done';
  currentPage: number;
  totalPages: number;
  message: string;
}

export interface CompareSessionResult {
  pageMetas: PagePairMeta[];
  leftPages: Map<number, RenderedPageDisplay>;
  rightPages: Map<number, RenderedPageDisplay>;
  ranked: GlobalRankResult;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type WorkerResponse = { id: number; ok: boolean; error?: string; [key: string]: any };

class WorkerRpc {
  private worker: Worker;
  private nextId = 1;
  private fatalError: Error | null = null;
  private pending = new Map<
    number,
    { resolve: (val: WorkerResponse) => void; reject: (err: Error) => void }
  >();

  constructor(worker: Worker) {
    this.worker = worker;
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const data = e.data;
      const entry = this.pending.get(data.id);
      if (!entry) return;
      this.pending.delete(data.id);
      if (data.ok) {
        entry.resolve(data);
      } else {
        entry.reject(new Error(data.error || 'Worker 執行失敗'));
      }
    };
    this.worker.onerror = (e) => {
      const err = new Error(e.message || 'Worker 發生未預期錯誤');
      this.fatalError = err;
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
    };
  }

  call(payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<WorkerResponse> {
    if (this.fatalError) {
      return Promise.reject(this.fatalError);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...payload, id }, transfer);
    });
  }

  terminate() {
    for (const entry of this.pending.values()) {
      entry.reject(new Error('Worker 已終止'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}

async function rgbaToBlobUrl(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<string> {
  const clamped = new Uint8ClampedArray(rgba);
  const imageData = new ImageData(clamped, width, height);
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.putImageData(imageData, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return URL.createObjectURL(blob);
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('無法建立 Canvas 2D Context');
  ctx.putImageData(imageData, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('轉換頁面圖片失敗'))), 'image/png');
  });
  return URL.createObjectURL(blob);
}

export class CompareController {
  private pdfRpc: WorkerRpc;
  private cvRpc: WorkerRpc;
  private cvReady = false;
  private runToken = 0;
  private activeUrls: string[] = [];
  private pageCounts: Record<PdfSide, number> = { left: 0, right: 0 };
  private textExtractedForSession = false;

  constructor() {
    this.pdfRpc = new WorkerRpc(
      new Worker(new URL('../workers/mupdf.worker.ts', import.meta.url), { type: 'module' }),
    );
    this.cvRpc = new WorkerRpc(
      new Worker(new URL('../workers/cv.worker.ts', import.meta.url), { type: 'module' }),
    );
  }

  private revokeUrls() {
    for (const url of this.activeUrls) {
      URL.revokeObjectURL(url);
    }
    this.activeUrls = [];
  }

  async ensureCvInit(): Promise<void> {
    if (this.cvReady) return;
    await this.cvRpc.call({ type: 'init', baseUrl: import.meta.env.BASE_URL || '/' });
    this.cvReady = true;
  }

  async loadPdf(side: PdfSide, bytes: ArrayBuffer, password?: string): Promise<LoadPdfResult> {
    const copy = bytes.slice(0);
    const res = await this.pdfRpc.call({ type: 'load', side, bytes: copy, password }, [copy]);
    const result = res.result as LoadPdfResult;
    if (result.status === 'ok') {
      this.pageCounts[side] = result.pageCount;
    } else {
      this.pageCounts[side] = 0;
    }
    return result;
  }

  async closeSide(side: PdfSide): Promise<void> {
    this.pageCounts[side] = 0;
    this.textExtractedForSession = false;
    await this.pdfRpc.call({ type: 'close', side });
  }

  async resetSession(): Promise<void> {
    this.cancelCurrentRun();
    this.textExtractedForSession = false;
    this.revokeUrls();
    const tasks: Promise<unknown>[] = [this.closeSide('left'), this.closeSide('right')];
    if (this.cvReady) {
      tasks.push(this.cvRpc.call({ type: 'reset' }));
    }
    await Promise.all(tasks);
  }

  cancelCurrentRun() {
    this.runToken += 1;
  }

  async runComparison(
    params: CompareParams,
    onProgress: (p: CompareProgress) => void,
  ): Promise<CompareSessionResult | null> {
    const token = ++this.runToken;
    const leftCount = this.pageCounts.left;
    const rightCount = this.pageCounts.right;
    const totalPages = Math.max(leftCount, rightCount);

    onProgress({
      phase: 'init-cv',
      currentPage: 0,
      totalPages,
      message: '正在載入 OpenCV.js WASM 引擎…',
    });

    await this.ensureCvInit();
    if (token !== this.runToken) return null;

    await this.cvRpc.call({ type: 'reset' });
    if (token !== this.runToken) return null;

    this.textExtractedForSession = false;
    this.revokeUrls();
    const leftPages = new Map<number, RenderedPageDisplay>();
    const rightPages = new Map<number, RenderedPageDisplay>();
    const pageMetas: PagePairMeta[] = [];

    for (let i = 0; i < totalPages; i++) {
      if (token !== this.runToken) return null;
      const hasLeft = i < leftCount;
      const hasRight = i < rightCount;

      onProgress({
        phase: 'rendering',
        currentPage: i + 1,
        totalPages,
        message: `正在渲染與比對第 ${i + 1} / ${totalPages} 頁（${params.dpi} DPI）…`,
      });

      let leftRes: WorkerResponse | null = null;
      let rightRes: WorkerResponse | null = null;

      if (hasLeft) {
        leftRes = await this.pdfRpc.call({ type: 'render', side: 'left', pageIndex: i, dpi: params.dpi });
        if (token !== this.runToken) return null;
      }
      if (hasRight) {
        rightRes = await this.pdfRpc.call({
          type: 'render',
          side: 'right',
          pageIndex: i,
          dpi: params.dpi,
        });
        if (token !== this.runToken) return null;
      }

      if (leftRes) {
        const url = await rgbaToBlobUrl(leftRes.rgba, leftRes.width, leftRes.height);
        this.activeUrls.push(url);
        leftPages.set(i, {
          pageIndex: i,
          width: leftRes.width,
          height: leftRes.height,
          url,
        });
      }
      if (rightRes) {
        const url = await rgbaToBlobUrl(rightRes.rgba, rightRes.width, rightRes.height);
        this.activeUrls.push(url);
        rightPages.set(i, {
          pageIndex: i,
          width: rightRes.width,
          height: rightRes.height,
          url,
        });
      }

      if (leftRes && rightRes) {
        let leftText: PageTextData | undefined;
        let rightText: PageTextData | undefined;
        if (params.hybridMode) {
          const [ltRes, rtRes] = await Promise.all([
            this.pdfRpc.call({ type: 'extractText', side: 'left', pageIndex: i }),
            this.pdfRpc.call({ type: 'extractText', side: 'right', pageIndex: i }),
          ]);
          if (token !== this.runToken) return null;
          leftText = ltRes.textData as PageTextData;
          rightText = rtRes.textData as PageTextData;
        }

        const leftRgba = leftRes.rgba as Uint8ClampedArray;
        const rightRgba = rightRes.rgba as Uint8ClampedArray;
        const analyzeRes = await this.cvRpc.call(
          {
            type: 'analyzePage',
            pageIndex: i,
            leftRgba,
            leftW: leftRes.width,
            leftH: leftRes.height,
            rightRgba,
            rightW: rightRes.width,
            rightH: rightRes.height,
            dpi: params.dpi,
            params,
            leftText,
            rightText,
          },
          [leftRgba.buffer as ArrayBuffer, rightRgba.buffer as ArrayBuffer],
        );
        if (token !== this.runToken) return null;

        pageMetas.push({
          pageIndex: i,
          status: 'matched',
          leftWidth: leftRes.width,
          leftHeight: leftRes.height,
          rightWidth: rightRes.width,
          rightHeight: rightRes.height,
          alignment: analyzeRes.alignment as AlignmentInfo,
          hybridStatus: (analyzeRes.hybridStatus as PageHybridStatus | undefined) ?? 'off',
          reflowSuppressedCount: (analyzeRes.reflowSuppressedCount as number | undefined) ?? 0,
        });
      } else if (leftRes) {
        pageMetas.push({
          pageIndex: i,
          status: 'extra-left',
          leftWidth: leftRes.width,
          leftHeight: leftRes.height,
          rightWidth: 0,
          rightHeight: 0,
          alignment: null,
        });
      } else if (rightRes) {
        pageMetas.push({
          pageIndex: i,
          status: 'extra-right',
          leftWidth: 0,
          leftHeight: 0,
          rightWidth: rightRes.width,
          rightHeight: rightRes.height,
          alignment: null,
        });
      }
    }

    if (params.hybridMode) {
      this.textExtractedForSession = true;
    }

    onProgress({
      phase: 'ranking',
      currentPage: totalPages,
      totalPages,
      message: '正在計算全文前 10 大差異排序…',
    });

    const rankRes = await this.cvRpc.call({ type: 'rankAll', pageMetas });
    if (token !== this.runToken) return null;

    onProgress({
      phase: 'done',
      currentPage: totalPages,
      totalPages,
      message: '比對完成',
    });

    return {
      pageMetas,
      leftPages,
      rightPages,
      ranked: rankRes.ranked as GlobalRankResult,
    };
  }

  async recomputeDiffs(
    params: CompareParams,
    pageMetas: PagePairMeta[],
  ): Promise<{ ranked: GlobalRankResult; pageMetas: PagePairMeta[] }> {
    let textsByPage:
      | Array<{ pageIndex: number; left: PageTextData; right: PageTextData }>
      | undefined;

    if (params.hybridMode && !this.textExtractedForSession) {
      const matched = pageMetas.filter((m) => m.status === 'matched');
      textsByPage = await Promise.all(
        matched.map(async (m) => {
          const [ltRes, rtRes] = await Promise.all([
            this.pdfRpc.call({ type: 'extractText', side: 'left', pageIndex: m.pageIndex }),
            this.pdfRpc.call({ type: 'extractText', side: 'right', pageIndex: m.pageIndex }),
          ]);
          return {
            pageIndex: m.pageIndex,
            left: ltRes.textData as PageTextData,
            right: rtRes.textData as PageTextData,
          };
        }),
      );
    }

    const res = await this.cvRpc.call({
      type: 'recomputeDiffs',
      params,
      pageMetas,
      textsByPage,
    });
    if (params.hybridMode && textsByPage) {
      this.textExtractedForSession = true;
    }

    const hybridByPage = (res.hybridByPage ?? {}) as Record<
      number,
      { hybridStatus: PageHybridStatus; reflowSuppressedCount: number }
    >;
    const nextPageMetas = pageMetas.map((m) => {
      if (m.status !== 'matched') return m;
      const info = hybridByPage[m.pageIndex];
      if (!info) return m;
      return {
        ...m,
        hybridStatus: info.hybridStatus,
        reflowSuppressedCount: info.reflowSuppressedCount,
      };
    });

    return {
      ranked: res.ranked as GlobalRankResult,
      pageMetas: nextPageMetas,
    };
  }

  async getAlignedCrop(
    pageIndex: number,
    dpi: CompareDpi,
    alignedBox: NormalizedBox,
  ): Promise<CropComparisonData> {
    const [leftRes, rightRes] = await Promise.all([
      this.pdfRpc.call({ type: 'render', side: 'left', pageIndex, dpi }),
      this.pdfRpc.call({ type: 'render', side: 'right', pageIndex, dpi }),
    ]);
    const leftRgba = leftRes.rgba as Uint8ClampedArray;
    const rightRgba = rightRes.rgba as Uint8ClampedArray;

    const cropRes = await this.cvRpc.call(
      {
        type: 'getCrop',
        pageIndex,
        leftRgba,
        leftW: leftRes.width,
        leftH: leftRes.height,
        rightRgba,
        rightW: rightRes.width,
        rightH: rightRes.height,
        alignedBox,
      },
      [leftRgba.buffer as ArrayBuffer, rightRgba.buffer as ArrayBuffer],
    );
    return cropRes.crop as CropComparisonData;
  }

  dispose() {
    this.revokeUrls();
    this.pdfRpc.terminate();
    this.cvRpc.terminate();
  }
}
