import { useEffect, useMemo, useRef, useState } from 'react';
import { FileWarning, HelpCircle } from 'lucide-react';
import { buildAlignmentHelpTopic, buildHybridPageHelpTopic } from '../core/helpGlossary';
import { getBadgeTextColor } from '../core/palette';
import {
  computePageSlotHeights,
  computeSyncedScrollTop,
  type PageBlockMetric,
} from '../core/scrollSync';
import type { DiffRegion, PagePairMeta, PdfSide } from '../core/types';
import type { RenderedPageDisplay } from '../services/compareController';
import { HelpTip } from './HelpTip';

interface SplitPdfViewerProps {
  leftName: string;
  rightName: string;
  pageMetas: PagePairMeta[];
  leftPages: Map<number, RenderedPageDisplay>;
  rightPages: Map<number, RenderedPageDisplay>;
  visibleDiffs: DiffRegion[];
  activeDiffId: string | null;
  hoveredDiffId: string | null;
  showOverlays: boolean;
  syncScroll: boolean;
  fitWidth: boolean;
  zoomPct: number;
  scrollTarget: { diff: DiffRegion; nonce: number } | null;
  onHoverDiff: (id: string | null) => void;
  onClickDiff: (diff: DiffRegion) => void;
  onMeasureFitZoom?: (computedPct: number) => void;
}

function hexToRgba(hex: string, alpha: number): string {
  const cleaned = hex.replace('#', '');
  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function SplitPdfViewer({
  leftName,
  rightName,
  pageMetas,
  leftPages,
  rightPages,
  visibleDiffs,
  activeDiffId,
  hoveredDiffId,
  showOverlays,
  syncScroll,
  fitWidth,
  zoomPct,
  scrollTarget,
  onHoverDiff,
  onClickDiff,
  onMeasureFitZoom,
}: SplitPdfViewerProps) {
  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollLockRef = useRef<PdfSide | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const [paneInnerWidth, setPaneInnerWidth] = useState(560);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  // Measure pane width for Fit Width calculation across both panes
  useEffect(() => {
    const leftEl = leftScrollRef.current;
    const rightEl = rightScrollRef.current;
    if (!leftEl && !rightEl) return;
    const update = () => {
      const leftW = leftEl?.clientWidth ?? 0;
      const rightW = rightEl?.clientWidth ?? 0;
      const minClientW = leftW > 0 && rightW > 0 ? Math.min(leftW, rightW) : Math.max(leftW, rightW);
      const avail = Math.max(240, minClientW - 44);
      setPaneInnerWidth(avail);
    };
    update();
    const ro = new ResizeObserver(update);
    if (leftEl) ro.observe(leftEl);
    if (rightEl) ro.observe(rightEl);
    return () => ro.disconnect();
  }, []);

  // Compute reference page display width (based on 100% = 760px A4 logical width)
  const baseDocWidth = 760;
  const effectiveWidth = fitWidth ? paneInnerWidth : Math.round((baseDocWidth * zoomPct) / 100);

  useEffect(() => {
    if (fitWidth && onMeasureFitZoom) {
      onMeasureFitZoom(Math.max(25, Math.min(300, Math.round((paneInnerWidth / baseDocWidth) * 100))));
    }
  }, [fitWidth, paneInnerWidth, onMeasureFitZoom]);

  // Synchronized scroll handler with page-anchor mapping and rAF re-entrancy guard
  const handleScroll = (source: PdfSide) => {
    if (!syncScroll) return;
    if (scrollLockRef.current && scrollLockRef.current !== source) return;

    const srcEl = source === 'left' ? leftScrollRef.current : rightScrollRef.current;
    const dstEl = source === 'left' ? rightScrollRef.current : leftScrollRef.current;
    if (!srcEl || !dstEl) return;

    const readBlocks = (container: HTMLDivElement): PageBlockMetric[] =>
      Array.from(container.querySelectorAll<HTMLElement>('[data-page-id]')).map((el) => ({
        top: el.offsetTop,
        height: el.offsetHeight,
      }));

    const srcBlocks = readBlocks(srcEl);
    const dstBlocks = readBlocks(dstEl);
    const maxSrcY = Math.max(0, srcEl.scrollHeight - srcEl.clientHeight);
    const maxDstY = Math.max(0, dstEl.scrollHeight - dstEl.clientHeight);
    const targetY = computeSyncedScrollTop(srcEl.scrollTop, maxSrcY, maxDstY, srcBlocks, dstBlocks);

    const maxSrcX = srcEl.scrollWidth - srcEl.clientWidth;
    const maxDstX = dstEl.scrollWidth - dstEl.clientWidth;
    const targetX = maxSrcX > 0 && maxDstX > 0 ? (srcEl.scrollLeft / maxSrcX) * maxDstX : 0;

    scrollLockRef.current = source;
    if (Math.abs(dstEl.scrollTop - targetY) >= 0.5) {
      dstEl.scrollTop = targetY;
    }
    if (Math.abs(dstEl.scrollLeft - targetX) >= 0.5) {
      dstEl.scrollLeft = targetX;
    }

    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollLockRef.current = null;
      scrollRafRef.current = null;
    });
  };

  // Group visible diffs by pageIndex
  const diffsByPage = useMemo(() => {
    const map = new Map<number, DiffRegion[]>();
    for (const d of visibleDiffs) {
      let arr = map.get(d.pageIndex);
      if (!arr) {
        arr = [];
        map.set(d.pageIndex, arr);
      }
      arr.push(d);
    }
    return map;
  }, [visibleDiffs]);

  // Scroll both panes to requested diff box
  useEffect(() => {
    if (!scrollTarget) return;
    const { diff } = scrollTarget;
    const scrollSide = (side: PdfSide, container: HTMLDivElement | null) => {
      if (!container) return;
      if (diff.kind === 'diff') {
        const boxEl = container.querySelector<HTMLElement>(
          `[data-diff-id="${side}-${diff.id}"]`,
        );
        if (boxEl) {
          boxEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
          return;
        }
      }
      const pageEl = container.querySelector<HTMLElement>(
        `[data-page-id="${side}-${diff.pageIndex}"]`,
      );
      if (pageEl) {
        pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };
    scrollSide('left', leftScrollRef.current);
    scrollSide('right', rightScrollRef.current);
  }, [scrollTarget]);

  const renderPageSide = (side: PdfSide, meta: PagePairMeta) => {
    const leftRendered = leftPages.get(meta.pageIndex);
    const rightRendered = rightPages.get(meta.pageIndex);
    const rendered = side === 'left' ? leftRendered : rightRendered;
    const pageDiffs = diffsByPage.get(meta.pageIndex) ?? [];

    const leftDims = leftRendered
      ? { width: leftRendered.width, height: leftRendered.height }
      : meta.leftWidth > 0 && meta.leftHeight > 0
        ? { width: meta.leftWidth, height: meta.leftHeight }
        : null;
    const rightDims = rightRendered
      ? { width: rightRendered.width, height: rightRendered.height }
      : meta.rightWidth > 0 && meta.rightHeight > 0
        ? { width: meta.rightWidth, height: meta.rightHeight }
        : null;
    const { leftHeight, rightHeight, slotHeight } = computePageSlotHeights(
      effectiveWidth,
      leftDims,
      rightDims,
    );

    const alignText =
      meta.status === 'matched' && meta.alignment
        ? meta.alignment.applied
          ? `已配準 (${meta.alignment.method === 'orb-homography' ? 'Homography' : meta.alignment.method === 'orb-affine' ? 'Affine' : '平移'} ${meta.alignment.angleDeg.toFixed(1)}°)`
          : '已像素對齊'
        : null;

    if (!rendered) {
      const missingDiff = pageDiffs.find(
        (d) => d.kind === 'extra-left' || d.kind === 'extra-right',
      );
      const isHighlighted =
        missingDiff != null && (activeDiffId === missingDiff.id || hoveredDiffId === missingDiff.id);
      return (
        <div
          key={`${side}-${meta.pageIndex}`}
          data-page-id={`${side}-${meta.pageIndex}`}
          className="page-block"
          style={{ width: effectiveWidth }}
        >
          <div className="page-meta-bar">
            <span className="page-meta-title">第 {meta.pageIndex + 1} 頁</span>
            <span className="missing-tag">缺頁</span>
          </div>
          <div className="page-slot" style={{ height: slotHeight }}>
            <div
              className={`missing-page-card ${isHighlighted ? 'highlighted' : ''}`}
              onMouseEnter={missingDiff ? () => onHoverDiff(missingDiff.id) : undefined}
              onMouseLeave={missingDiff ? () => onHoverDiff(null) : undefined}
              onClick={missingDiff ? () => onClickDiff(missingDiff) : undefined}
              style={missingDiff ? { cursor: 'pointer' } : undefined}
            >
              <FileWarning size={30} />
              <div>{side === 'left' ? '左側無此頁面' : '右側無此頁面'}</div>
              {missingDiff && (
                <span
                  className="rank-badge"
                  style={{
                    background: missingDiff.color,
                    color: getBadgeTextColor(missingDiff.rank),
                  }}
                >
                  #{missingDiff.rank}
                </span>
              )}
            </div>
          </div>
        </div>
      );
    }

    const displayHeight = (side === 'left' ? leftHeight : rightHeight) ?? slotHeight;

    return (
      <div
        key={`${side}-${meta.pageIndex}`}
        data-page-id={`${side}-${meta.pageIndex}`}
        className="page-block"
        style={{ width: effectiveWidth }}
      >
        <div className="page-meta-bar">
          <span className="page-meta-title">
            第 {meta.pageIndex + 1} 頁（{rendered.width} × {rendered.height}）
          </span>
          <div className="page-meta-badges">
            {meta.status === 'matched' && meta.hybridStatus && meta.hybridStatus !== 'off' && (
              <HelpTip
                topic={buildHybridPageHelpTopic(
                  meta.hybridStatus,
                  meta.reflowSuppressedCount ?? 0,
                )}
                ariaLabel={`第 ${meta.pageIndex + 1} 頁混合比對狀態說明`}
                triggerClassName={`align-badge align-badge-btn hybrid-badge ${
                  meta.hybridStatus === 'active' ? 'active' : 'fallback'
                }`}
                trigger={
                  <>
                    {meta.hybridStatus === 'active'
                      ? (meta.reflowSuppressedCount ?? 0) > 0
                        ? `混合 · 略過 ${meta.reflowSuppressedCount} 重排`
                        : '混合比對'
                      : '純影像（無文字層）'}
                    <HelpCircle size={10} />
                  </>
                }
              />
            )}
            {alignText && meta.alignment && (
              <HelpTip
                topic={buildAlignmentHelpTopic(meta.alignment)}
                ariaLabel={`第 ${meta.pageIndex + 1} 頁對齊狀態說明`}
                triggerClassName={`align-badge align-badge-btn ${meta.alignment.applied ? '' : 'exact'}`}
                trigger={
                  <>
                    {alignText}
                    <HelpCircle size={10} />
                  </>
                }
              />
            )}
          </div>
        </div>

        <div className="page-slot" style={{ height: slotHeight }}>
          <div
            className="page-canvas-wrap"
            style={{ width: effectiveWidth, height: displayHeight }}
          >
          <img src={rendered.url} alt={`${side === 'left' ? '左側' : '右側'}第 ${meta.pageIndex + 1} 頁`} />

          {showOverlays &&
            pageDiffs.map((diff) => {
              const box = side === 'left' ? diff.leftBox : diff.rightBox;
              const isHighlighted = activeDiffId === diff.id || hoveredDiffId === diff.id;
              const isFullPage = diff.kind !== 'diff';
              const badgeInside = isFullPage || box.y < 0.03;

              return (
                <div
                  key={`${side}-${diff.id}`}
                  data-diff-id={`${side}-${diff.id}`}
                  className={`diff-box ${diff.isTop10 ? '' : 'overflow'} ${isHighlighted ? 'highlighted' : ''}`}
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.w * 100}%`,
                    height: `${box.h * 100}%`,
                    border: `${isHighlighted ? 3 : diff.isTop10 ? 2 : 1.5}px ${diff.isTop10 ? 'solid' : 'dashed'} ${diff.color}`,
                    background: hexToRgba(
                      diff.color,
                      isHighlighted ? 0.28 : diff.isTop10 ? 0.16 : 0.08,
                    ),
                  }}
                  onMouseEnter={() => onHoverDiff(diff.id)}
                  onMouseLeave={() => onHoverDiff(null)}
                  onClick={() => onClickDiff(diff)}
                  title={`#${diff.rank}（第 ${diff.pageIndex + 1} 頁）— 點擊局部放大對比`}
                >
                  <span
                    className={`diff-box-badge ${badgeInside ? 'inside' : ''}`}
                    style={{
                      background: diff.color,
                      color: getBadgeTextColor(diff.rank),
                    }}
                  >
                    #{diff.rank}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  return (
    <section className="split-viewer">
      <div className="viewer-pane">
        <div className="pane-header">
          <span className="pane-file-name" title={leftName}>
            {leftName}
          </span>
          <span className="pane-side-tag">左側基準</span>
        </div>
        <div
          ref={leftScrollRef}
          className="pane-scroll"
          onScroll={() => handleScroll('left')}
        >
          {pageMetas.map((meta) => renderPageSide('left', meta))}
        </div>
      </div>

      <div className="viewer-pane">
        <div className="pane-header">
          <span className="pane-file-name" title={rightName}>
            {rightName}
          </span>
          <span className="pane-side-tag">右側比對</span>
        </div>
        <div
          ref={rightScrollRef}
          className="pane-scroll"
          onScroll={() => handleScroll('right')}
        >
          {pageMetas.map((meta) => renderPageSide('right', meta))}
        </div>
      </div>
    </section>
  );
}
