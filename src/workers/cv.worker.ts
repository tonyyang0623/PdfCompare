/// <reference lib="webworker" />
import {
  buildAlignedCrop,
  extractPageDiffsHybrid,
  preparePagePair,
  rankGlobalDiffs,
  type CvModule,
  type PreparedPageData,
} from '../core/cvDiff';
import type {
  CompareDpi,
  CompareParams,
  NormalizedBox,
  PageHybridStatus,
  PagePairMeta,
  PageTextData,
  RawPageDiff,
} from '../core/types';

export type CvWorkerRequest =
  | { id: number; type: 'init'; baseUrl: string }
  | { id: number; type: 'reset' }
  | {
      id: number;
      type: 'analyzePage';
      pageIndex: number;
      leftRgba: Uint8ClampedArray;
      leftW: number;
      leftH: number;
      rightRgba: Uint8ClampedArray;
      rightW: number;
      rightH: number;
      dpi: CompareDpi;
      params: CompareParams;
      leftText?: PageTextData;
      rightText?: PageTextData;
    }
  | { id: number; type: 'rankAll'; pageMetas: PagePairMeta[] }
  | {
      id: number;
      type: 'recomputeDiffs';
      params: CompareParams;
      pageMetas: PagePairMeta[];
      textsByPage?: Array<{ pageIndex: number; left: PageTextData; right: PageTextData }>;
    }
  | {
      id: number;
      type: 'getCrop';
      pageIndex: number;
      leftRgba: Uint8ClampedArray;
      leftW: number;
      leftH: number;
      rightRgba: Uint8ClampedArray;
      rightW: number;
      rightH: number;
      alignedBox: NormalizedBox;
    };

let cvInstance: CvModule | null = null;
let initPromise: Promise<void> | null = null;

const preparedPages = new Map<number, PreparedPageData>();
const rawDiffsByPage = new Map<number, RawPageDiff[]>();
const pageTexts = new Map<number, { left: PageTextData; right: PageTextData }>();

async function ensureOpenCv(baseUrl: string): Promise<void> {
  if (cvInstance) return;
  if (!initPromise) {
    initPromise = (async () => {
      const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
      const url = new URL(`${normalizedBase}vendor/opencv.js`, self.location.origin).href;
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`無法載入 OpenCV.js WASM（HTTP ${res.status}）`);
      }
      const code = await res.text();

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (mod: CvModule) => {
          if (settled) return;
          settled = true;
          self.clearTimeout(timer);
          // Strip Emscripten's persistent .then hook so returning/awaiting never loops
          try {
            delete mod.then;
          } catch {
            mod.then = undefined;
          }
          cvInstance = mod;
          resolve();
        };
        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          self.clearTimeout(timer);
          initPromise = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        };

        const timer = self.setTimeout(() => {
          fail(new Error('OpenCV.js WASM 初始化逾時（30 秒）'));
        }, 30000);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const moduleConfig: Record<string, any> = {
          onRuntimeInitialized: () => {
            finish(moduleConfig);
          },
          onAbort: (what: unknown) => {
            fail(new Error(`OpenCV.js WASM 中止：${String(what)}`));
          },
        };

        const modObj: { exports: unknown } = { exports: {} };
        const stubImportScripts = () => {
          throw new Error('importScripts 不適用於 module worker');
        };

        try {
          // Provide stub importScripts so OpenCV.js sets ENVIRONMENT_IS_WORKER=true
          // instead of falling back to ENVIRONMENT_IS_SHELL=true inside ES module workers.
          const factory = new Function('module', 'exports', 'importScripts', 'Module', code);
          factory(modObj, modObj.exports, stubImportScripts, moduleConfig);

          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const exported = modObj.exports as any;
          if (exported && exported.Mat) {
            finish(exported);
          } else if (exported && typeof exported.then === 'function') {
            exported.then((resolved: CvModule) => finish(resolved));
          } else if (moduleConfig.Mat) {
            finish(moduleConfig);
          }
        } catch (err) {
          fail(err);
        }
      });
    })();
  }
  await initPromise;
  if (!cvInstance) {
    throw new Error('OpenCV.js 尚未就緒');
  }
}

function rankCurrent(pageMetas: PagePairMeta[]) {
  const lists: RawPageDiff[][] = [];
  for (const list of rawDiffsByPage.values()) {
    lists.push(list);
  }
  return rankGlobalDiffs(lists, pageMetas);
}

self.onmessage = async (event: MessageEvent<CvWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      await ensureOpenCv(msg.baseUrl);
      self.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (msg.type === 'reset') {
      preparedPages.clear();
      rawDiffsByPage.clear();
      pageTexts.clear();
      self.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (!cvInstance) {
      throw new Error('OpenCV.js 尚未初始化');
    }

    if (msg.type === 'analyzePage') {
      const prepared = preparePagePair(
        cvInstance,
        msg.pageIndex,
        msg.leftRgba,
        msg.leftW,
        msg.leftH,
        msg.rightRgba,
        msg.rightW,
        msg.rightH,
        msg.dpi,
      );
      preparedPages.set(msg.pageIndex, prepared);

      if (msg.leftText && msg.rightText) {
        pageTexts.set(msg.pageIndex, { left: msg.leftText, right: msg.rightText });
      }
      const cachedText = pageTexts.get(msg.pageIndex);
      const result = extractPageDiffsHybrid(
        cvInstance,
        prepared,
        msg.params,
        cachedText?.left,
        cachedText?.right,
      );
      rawDiffsByPage.set(msg.pageIndex, result.diffs);

      self.postMessage({
        id: msg.id,
        ok: true,
        alignment: prepared.alignment,
        rawDiffCount: result.diffs.length,
        hybridStatus: result.hybridStatus,
        reflowSuppressedCount: result.reflowSuppressedCount,
      });
      return;
    }

    if (msg.type === 'rankAll') {
      const ranked = rankCurrent(msg.pageMetas);
      self.postMessage({ id: msg.id, ok: true, ranked });
      return;
    }

    if (msg.type === 'recomputeDiffs') {
      if (msg.textsByPage) {
        for (const entry of msg.textsByPage) {
          pageTexts.set(entry.pageIndex, { left: entry.left, right: entry.right });
        }
      }
      rawDiffsByPage.clear();
      const hybridByPage: Record<
        number,
        { hybridStatus: PageHybridStatus; reflowSuppressedCount: number }
      > = {};
      for (const [pageIndex, prepared] of preparedPages.entries()) {
        const cachedText = pageTexts.get(pageIndex);
        const result = extractPageDiffsHybrid(
          cvInstance,
          prepared,
          msg.params,
          cachedText?.left,
          cachedText?.right,
        );
        rawDiffsByPage.set(pageIndex, result.diffs);
        hybridByPage[pageIndex] = {
          hybridStatus: result.hybridStatus,
          reflowSuppressedCount: result.reflowSuppressedCount,
        };
      }
      const ranked = rankCurrent(msg.pageMetas);
      self.postMessage({ id: msg.id, ok: true, ranked, hybridByPage });
      return;
    }

    if (msg.type === 'getCrop') {
      const prepared = preparedPages.get(msg.pageIndex);
      if (!prepared) {
        throw new Error(`找不到第 ${msg.pageIndex + 1} 頁的配準快取`);
      }
      const crop = buildAlignedCrop(
        cvInstance,
        msg.leftRgba,
        msg.leftW,
        msg.leftH,
        msg.rightRgba,
        msg.rightW,
        msg.rightH,
        prepared.mTotal,
        msg.alignedBox,
      );
      self.postMessage(
        {
          id: msg.id,
          ok: true,
          crop,
        },
        [
          crop.leftRgba.buffer as ArrayBuffer,
          crop.rightAlignedRgba.buffer as ArrayBuffer,
          crop.diffOverlayRgba.buffer as ArrayBuffer,
        ],
      );
      return;
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    self.postMessage({ id: msg.id, ok: false, error });
  }
};
