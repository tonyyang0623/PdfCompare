import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DiffInspectorModal } from './components/DiffInspectorModal';
import { DiffSidebar } from './components/DiffSidebar';
import { DropzoneLanding } from './components/DropzoneLanding';
import { PasswordModal } from './components/PasswordModal';
import { SplitPdfViewer } from './components/SplitPdfViewer';
import { Toolbar } from './components/Toolbar';
import { sortAndRankDiffs } from './core/diffRanking';
import {
  DEFAULT_COMPARE_PARAMS,
  type CompareDpi,
  type CompareParams,
  type CropComparisonData,
  type DiffRegion,
  type DiffSortMode,
  type GlobalRankResult,
  type PagePairMeta,
  type PdfSide,
} from './core/types';
import {
  CompareController,
  type CompareProgress,
  type RenderedPageDisplay,
} from './services/compareController';

interface LoadedFileState {
  name: string;
  bytes: ArrayBuffer;
  pageCount: number;
}

interface PendingPasswordState {
  side: PdfSide;
  name: string;
  bytes: ArrayBuffer;
  invalid: boolean;
}

const EMPTY_RANK: GlobalRankResult = { allDiffs: [], top10Diffs: [], totalCount: 0 };

export default function App() {
  const controllerRef = useRef<CompareController | null>(null);
  const leftInputRef = useRef<HTMLInputElement | null>(null);
  const rightInputRef = useRef<HTMLInputElement | null>(null);
  const recomputeTimerRef = useRef<number | null>(null);
  const recomputeSeqRef = useRef(0);
  const prevHybridModeRef = useRef(DEFAULT_COMPARE_PARAMS.hybridMode);

  const [leftFile, setLeftFile] = useState<LoadedFileState | null>(null);
  const [rightFile, setRightFile] = useState<LoadedFileState | null>(null);
  const [pendingPwd, setPendingPwd] = useState<PendingPasswordState | null>(null);

  const [params, setParams] = useState<CompareParams>(DEFAULT_COMPARE_PARAMS);
  const [progress, setProgress] = useState<CompareProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const [pageMetas, setPageMetas] = useState<PagePairMeta[]>([]);
  const [leftPages, setLeftPages] = useState<Map<number, RenderedPageDisplay>>(new Map());
  const [rightPages, setRightPages] = useState<Map<number, RenderedPageDisplay>>(new Map());
  const [ranked, setRanked] = useState<GlobalRankResult>(EMPTY_RANK);

  const [fitWidth, setFitWidth] = useState(true);
  const [zoomPct, setZoomPct] = useState(80);
  const [syncScroll, setSyncScroll] = useState(true);
  const [showOverlays, setShowOverlays] = useState(true);
  const [showOverflow, setShowOverflow] = useState(false);
  const [sortMode, setSortMode] = useState<DiffSortMode>('balanced');

  const [activeDiffId, setActiveDiffId] = useState<string | null>(null);
  const [hoveredDiffId, setHoveredDiffId] = useState<string | null>(null);
  const [scrollTarget, setScrollTarget] = useState<{ diff: DiffRegion; nonce: number } | null>(null);

  const [inspectDiff, setInspectDiff] = useState<DiffRegion | null>(null);
  const [cropData, setCropData] = useState<CropComparisonData | null>(null);
  const [cropLoading, setCropLoading] = useState(false);
  const [cropError, setCropError] = useState<string | null>(null);

  // Initialize worker controller once
  useEffect(() => {
    const ctrl = new CompareController();
    controllerRef.current = ctrl;
    return () => {
      ctrl.dispose();
      controllerRef.current = null;
    };
  }, []);

  const displayRanked = useMemo(
    () => sortAndRankDiffs(ranked.allDiffs, sortMode),
    [ranked, sortMode],
  );

  const visibleDiffs = useMemo(
    () => (showOverflow ? displayRanked.allDiffs : displayRanked.top10Diffs),
    [displayRanked, showOverflow],
  );

  const handleSortModeChange = useCallback((mode: DiffSortMode) => {
    setSortMode(mode);
    if (mode === 'page-order') {
      setShowOverflow(true);
    }
  }, []);

  const runComparison = useCallback(async (runParams: CompareParams) => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    setErrorMsg(null);
    setIsBusy(true);
    setInspectDiff(null);
    setActiveDiffId(null);

    try {
      const result = await ctrl.runComparison(runParams, (p) => setProgress(p));
      if (!result) return; // Cancelled
      setPageMetas(result.pageMetas);
      setLeftPages(result.leftPages);
      setRightPages(result.rightPages);
      setRanked(result.ranked);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  }, []);

  // Trigger comparison whenever both files are loaded or DPI changes
  const leftLoadedKey = leftFile ? `${leftFile.name}:${leftFile.bytes.byteLength}:${leftFile.pageCount}` : '';
  const rightLoadedKey = rightFile ? `${rightFile.name}:${rightFile.bytes.byteLength}:${rightFile.pageCount}` : '';
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useEffect(() => {
    if (!leftLoadedKey || !rightLoadedKey) return;
    void runComparison(paramsRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftLoadedKey, rightLoadedKey, params.dpi]);

  // Debounced fast re-clustering when sensitivity / mergeDistance / hybridMode change
  useEffect(() => {
    const hybridChanged = prevHybridModeRef.current !== params.hybridMode;
    prevHybridModeRef.current = params.hybridMode;
    if (pageMetas.length === 0 || isBusy) return;
    const ctrl = controllerRef.current;
    if (!ctrl) return;

    if (recomputeTimerRef.current) {
      window.clearTimeout(recomputeTimerRef.current);
    }
    const seq = ++recomputeSeqRef.current;
    const delayMs = hybridChanged ? 20 : 180;
    const snapshotMetas = pageMetas;
    const snapshotParams = params;
    recomputeTimerRef.current = window.setTimeout(async () => {
      try {
        const next = await ctrl.recomputeDiffs(snapshotParams, snapshotMetas);
        if (seq !== recomputeSeqRef.current) return;
        setRanked(next.ranked);
        setPageMetas(next.pageMetas);
      } catch (err) {
        if (seq !== recomputeSeqRef.current) return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    }, delayMs);

    return () => {
      if (recomputeTimerRef.current) {
        window.clearTimeout(recomputeTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.sensitivity, params.mergeDistance, params.hybridMode]);

  const loadFileBytes = useCallback(
    async (side: PdfSide, name: string, bytes: ArrayBuffer, password?: string) => {
      const ctrl = controllerRef.current;
      if (!ctrl) return;
      setErrorMsg(null);
      try {
        const res = await ctrl.loadPdf(side, bytes, password);
        if (res.status === 'password-required') {
          setPendingPwd({ side, name, bytes, invalid: false });
          return;
        }
        if (res.status === 'password-invalid') {
          setPendingPwd({ side, name, bytes, invalid: true });
          return;
        }
        setPendingPwd(null);
        const state: LoadedFileState = { name, bytes, pageCount: res.pageCount };
        if (side === 'left') setLeftFile(state);
        else setRightFile(state);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [],
  );

  const handleFileSelected = useCallback(
    async (side: PdfSide, file: File) => {
      if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
        setErrorMsg('請選擇有效的 PDF 檔案（.pdf）。');
        return;
      }
      const bytes = await file.arrayBuffer();
      await loadFileBytes(side, file.name, bytes);
    },
    [loadFileBytes],
  );

  const handlePickFile = useCallback((side: PdfSide) => {
    if (side === 'left') leftInputRef.current?.click();
    else rightInputRef.current?.click();
  }, []);

  const handleReturnToUpload = useCallback(() => {
    if (recomputeTimerRef.current) {
      window.clearTimeout(recomputeTimerRef.current);
      recomputeTimerRef.current = null;
    }
    recomputeSeqRef.current += 1;
    setLeftFile(null);
    setRightFile(null);
    setPendingPwd(null);
    setPageMetas([]);
    setLeftPages(new Map());
    setRightPages(new Map());
    setRanked(EMPTY_RANK);
    setActiveDiffId(null);
    setHoveredDiffId(null);
    setScrollTarget(null);
    setInspectDiff(null);
    setCropData(null);
    setCropError(null);
    setErrorMsg(null);
    setProgress(null);
    setIsBusy(false);
    void controllerRef.current?.resetSession();
  }, []);

  const handleSwapFiles = useCallback(async () => {
    if (!leftFile || !rightFile || !controllerRef.current) return;
    const ctrl = controllerRef.current;
    ctrl.cancelCurrentRun();
    const prevLeft = leftFile;
    const prevRight = rightFile;
    await Promise.all([
      ctrl.loadPdf('left', prevRight.bytes),
      ctrl.loadPdf('right', prevLeft.bytes),
    ]);
    setLeftFile(prevRight);
    setRightFile(prevLeft);
  }, [leftFile, rightFile]);

  const openInspector = useCallback(
    async (diff: DiffRegion) => {
      if (diff.kind !== 'diff') return;
      const ctrl = controllerRef.current;
      if (!ctrl) return;
      setActiveDiffId(diff.id);
      setInspectDiff(diff);
      setCropData(null);
      setCropError(null);
      setCropLoading(true);
      try {
        const data = await ctrl.getAlignedCrop(diff.pageIndex, params.dpi, diff.alignedBox);
        setCropData(data);
      } catch (err) {
        setCropError(err instanceof Error ? err.message : String(err));
      } finally {
        setCropLoading(false);
      }
    },
    [params.dpi],
  );

  const handleSelectDiff = useCallback((diff: DiffRegion) => {
    setActiveDiffId(diff.id);
    setScrollTarget({ diff, nonce: Date.now() });
  }, []);

  // Keyboard shortcuts for Top-10 navigation and modal close
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && inspectDiff) {
        setInspectDiff(null);
        return;
      }
      if (!inspectDiff) return;
      const inspectable = visibleDiffs.filter((d) => d.kind === 'diff');
      const idx = inspectable.findIndex((d) => d.id === inspectDiff.id);
      if (e.key === 'ArrowLeft' && idx > 0) {
        void openInspector(inspectable[idx - 1]);
      } else if (e.key === 'ArrowRight' && idx >= 0 && idx < inspectable.length - 1) {
        void openInspector(inspectable[idx + 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectDiff, visibleDiffs, openInspector]);

  const inspectableDiffs = useMemo(
    () => visibleDiffs.filter((d) => d.kind === 'diff'),
    [visibleDiffs],
  );
  const activeInspectDiff = useMemo(
    () =>
      inspectDiff
        ? displayRanked.allDiffs.find((d) => d.id === inspectDiff.id) ?? inspectDiff
        : null,
    [inspectDiff, displayRanked],
  );
  const inspectIdx = inspectDiff
    ? inspectableDiffs.findIndex((d) => d.id === inspectDiff.id)
    : -1;

  const progressPct =
    progress && progress.totalPages > 0
      ? Math.round((progress.currentPage / progress.totalPages) * 100)
      : progress?.phase === 'init-cv'
        ? 10
        : 0;

  const hasBothFiles = Boolean(leftFile && rightFile);

  return (
    <div className="app-shell">
      <input
        ref={leftInputRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFileSelected('left', file);
          e.target.value = '';
        }}
      />
      <input
        ref={rightInputRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFileSelected('right', file);
          e.target.value = '';
        }}
      />

      <Toolbar
        hasBothFiles={hasBothFiles}
        canReturnToUpload={Boolean(leftFile || rightFile || pageMetas.length > 0)}
        isBusy={isBusy}
        params={params}
        zoomPct={zoomPct}
        fitWidth={fitWidth}
        syncScroll={syncScroll}
        showOverlays={showOverlays}
        showOverflow={showOverflow}
        onReturnToUpload={handleReturnToUpload}
        onSwapFiles={() => void handleSwapFiles()}
        onDpiChange={(dpi: CompareDpi) => setParams((p) => ({ ...p, dpi }))}
        onSensitivityChange={(sensitivity) => setParams((p) => ({ ...p, sensitivity }))}
        onMergeDistanceChange={(mergeDistance) => setParams((p) => ({ ...p, mergeDistance }))}
        onToggleHybridMode={() => setParams((p) => ({ ...p, hybridMode: !p.hybridMode }))}
        onZoomIn={() => {
          setFitWidth(false);
          setZoomPct((z) => Math.min(300, z + 15));
        }}
        onZoomOut={() => {
          setFitWidth(false);
          setZoomPct((z) => Math.max(25, z - 15));
        }}
        onToggleFitWidth={() => setFitWidth((v) => !v)}
        onToggleSyncScroll={() => setSyncScroll((v) => !v)}
        onToggleOverlays={() => setShowOverlays((v) => !v)}
        onToggleOverflow={() => setShowOverflow((v) => !v)}
      />

      {isBusy && (
        <div className="progress-bar-wrap">
          <div className="progress-bar-fill" style={{ width: `${Math.max(8, progressPct)}%` }} />
        </div>
      )}

      {(errorMsg || (isBusy && progress)) && (
        <div className={`status-strip ${errorMsg ? 'status-error' : ''}`}>
          <span>{errorMsg ? `錯誤：${errorMsg}` : progress?.message}</span>
          {isBusy && progress && <span>{progressPct}%</span>}
        </div>
      )}

      {!hasBothFiles || (pageMetas.length === 0 && !isBusy) ? (
        <DropzoneLanding
          leftName={leftFile?.name ?? null}
          rightName={rightFile?.name ?? null}
          onFileSelected={(side, file) => void handleFileSelected(side, file)}
          onPickFile={handlePickFile}
        />
      ) : (
        <div className="workspace">
          <DiffSidebar
            allDiffs={displayRanked.allDiffs}
            top10Diffs={displayRanked.top10Diffs}
            totalCount={displayRanked.totalCount}
            pageMetas={pageMetas}
            sortMode={sortMode}
            activeDiffId={activeDiffId}
            hoveredDiffId={hoveredDiffId}
            showOverlays={showOverlays}
            showOverflow={showOverflow}
            isBusy={isBusy}
            onSortModeChange={handleSortModeChange}
            onSelectDiff={handleSelectDiff}
            onInspectDiff={(diff) => void openInspector(diff)}
            onHoverDiff={setHoveredDiffId}
            onToggleOverlays={() => setShowOverlays((v) => !v)}
            onToggleOverflow={() => setShowOverflow((v) => !v)}
          />

          <SplitPdfViewer
            leftName={leftFile?.name ?? '左側 PDF'}
            rightName={rightFile?.name ?? '右側 PDF'}
            pageMetas={pageMetas}
            leftPages={leftPages}
            rightPages={rightPages}
            visibleDiffs={visibleDiffs}
            activeDiffId={activeDiffId}
            hoveredDiffId={hoveredDiffId}
            showOverlays={showOverlays}
            syncScroll={syncScroll}
            fitWidth={fitWidth}
            zoomPct={zoomPct}
            scrollTarget={scrollTarget}
            onHoverDiff={setHoveredDiffId}
            onClickDiff={(diff) => {
              if (diff.kind === 'diff') void openInspector(diff);
              else handleSelectDiff(diff);
            }}
            onMeasureFitZoom={setZoomPct}
          />
        </div>
      )}

      {pendingPwd && (
        <PasswordModal
          side={pendingPwd.side}
          fileName={pendingPwd.name}
          invalid={pendingPwd.invalid}
          onSubmit={(pwd) =>
            void loadFileBytes(pendingPwd.side, pendingPwd.name, pendingPwd.bytes, pwd)
          }
          onCancel={() => setPendingPwd(null)}
        />
      )}

      {activeInspectDiff && (
        <DiffInspectorModal
          diff={activeInspectDiff}
          cropData={cropData}
          loading={cropLoading}
          error={cropError}
          canPrev={inspectIdx > 0}
          canNext={inspectIdx >= 0 && inspectIdx < inspectableDiffs.length - 1}
          onPrev={() => {
            if (inspectIdx > 0) void openInspector(inspectableDiffs[inspectIdx - 1]);
          }}
          onNext={() => {
            if (inspectIdx >= 0 && inspectIdx < inspectableDiffs.length - 1) {
              void openInspector(inspectableDiffs[inspectIdx + 1]);
            }
          }}
          onClose={() => setInspectDiff(null)}
        />
      )}
    </div>
  );
}
