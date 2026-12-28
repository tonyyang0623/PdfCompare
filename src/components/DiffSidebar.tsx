import { useMemo } from 'react';
import { Eye, EyeOff, Layers, ZoomIn } from 'lucide-react';
import { HELP_TOPICS } from '../core/helpGlossary';
import { getBadgeTextColor } from '../core/palette';
import type { DiffRegion, DiffSortMode, PagePairMeta } from '../core/types';
import { HelpTip } from './HelpTip';

interface DiffSidebarProps {
  allDiffs: DiffRegion[];
  top10Diffs: DiffRegion[];
  totalCount: number;
  pageMetas: PagePairMeta[];
  sortMode: DiffSortMode;
  activeDiffId: string | null;
  hoveredDiffId: string | null;
  showOverlays: boolean;
  showOverflow: boolean;
  isBusy: boolean;
  onSortModeChange: (mode: DiffSortMode) => void;
  onSelectDiff: (diff: DiffRegion) => void;
  onInspectDiff: (diff: DiffRegion) => void;
  onHoverDiff: (id: string | null) => void;
  onToggleOverlays: () => void;
  onToggleOverflow: () => void;
}

const SORT_OPTIONS: Array<{ mode: DiffSortMode; label: string; title: string }> = [
  { mode: 'balanced', label: '綜合影響', title: '依 面積^0.6 × P90反差² 綜合排序' },
  {
    mode: 'contrast',
    label: '反差優先',
    title: '優先顯示高反差實字改動（如數字／金額修改）',
  },
  {
    mode: 'page-order',
    label: '頁碼順序',
    title: '依頁碼與由上而下閱讀順序逐項核對',
  },
];

function diffKindLabel(diff: DiffRegion): string {
  if (diff.kind === 'extra-left') return '僅左側有此頁';
  if (diff.kind === 'extra-right') return '僅右側有此頁';
  if (diff.source === 'text') {
    if (diff.textChangeType === 'insert') return '文字新增';
    if (diff.textChangeType === 'delete') return '文字刪除';
    if (diff.textChangeType === 'replace') return '文字變更';
  }
  return `${Math.round(diff.changedPixels).toLocaleString()} px 差異`;
}

function diffTextPreview(diff: DiffRegion): string | null {
  if (diff.source !== 'text') return null;
  if (!diff.leftText && !diff.rightText) return null;
  if (diff.textChangeType === 'insert' && diff.rightText) {
    return `+「${diff.rightText}」`;
  }
  if (diff.textChangeType === 'delete' && diff.leftText) {
    return `-「${diff.leftText}」`;
  }
  if (diff.leftText && diff.rightText) {
    return `「${diff.leftText}」→「${diff.rightText}」`;
  }
  return diff.rightText ? `+「${diff.rightText}」` : `-「${diff.leftText}」`;
}

export function DiffSidebar({
  allDiffs,
  top10Diffs,
  totalCount,
  pageMetas,
  sortMode,
  activeDiffId,
  hoveredDiffId,
  showOverlays,
  showOverflow,
  isBusy,
  onSortModeChange,
  onSelectDiff,
  onInspectDiff,
  onHoverDiff,
  onToggleOverlays,
  onToggleOverflow,
}: DiffSidebarProps) {
  const maxScore = useMemo(() => {
    let best = 1;
    for (const d of allDiffs) {
      if (d.kind === 'diff' && d.score > best) {
        best = d.score;
      }
    }
    return best;
  }, [allDiffs]);
  const overflowDiffs =
    sortMode === 'page-order' ? allDiffs.filter((d) => !d.isTop10) : allDiffs.slice(10);

  const renderCard = (diff: DiffRegion) => {
    const isActive = activeDiffId === diff.id || hoveredDiffId === diff.id;
    const pct =
      diff.kind !== 'diff'
        ? 100
        : Math.max(4, Math.min(100, Math.round((Math.log10(diff.score + 10) / Math.log10(maxScore + 10)) * 100)));
    const meta = pageMetas.find((m) => m.pageIndex === diff.pageIndex);
    const alignNote =
      diff.kind === 'diff' && meta?.alignment?.applied
        ? `已配準 ${meta.alignment.angleDeg.toFixed(1)}°`
        : null;
    const textPreview = diffTextPreview(diff);

    return (
      <div
        key={diff.id}
        className={`diff-card ${isActive ? 'active' : ''} ${diff.isTop10 ? '' : 'overflow'}`}
        style={{ borderLeftColor: diff.color }}
        role="button"
        tabIndex={0}
        onClick={() => onSelectDiff(diff)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectDiff(diff);
          }
        }}
        onMouseEnter={() => onHoverDiff(diff.id)}
        onMouseLeave={() => onHoverDiff(null)}
      >
        <div className="diff-card-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <span
              className="rank-badge"
              style={{
                background: diff.color,
                color: getBadgeTextColor(diff.rank),
              }}
            >
              #{diff.rank}
            </span>
            <span className="diff-page-tag">第 {diff.pageIndex + 1} 頁</span>
          </div>
          <span className="diff-kind-tag">{diffKindLabel(diff)}</span>
        </div>

        <div className="severity-track">
          <div
            className="severity-fill"
            style={{ width: `${pct}%`, background: diff.color }}
          />
        </div>

        {textPreview && (
          <div className="diff-text-snippet" title={textPreview}>
            {textPreview}
          </div>
        )}

        <div className="diff-card-bottom">
          <span>
            {diff.kind !== 'diff'
              ? '整頁差異'
              : alignNote
                ? `${alignNote} · P90 ${Math.round(diff.p90Intensity)}`
                : `P90 反差 ${Math.round(diff.p90Intensity)}`}
          </span>
          {diff.kind === 'diff' && (
            <button
              type="button"
              className="inspect-link"
              onClick={(e) => {
                e.stopPropagation();
                onInspectDiff(diff);
              }}
            >
              <ZoomIn size={12} />
              局部放大
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <div className="sidebar-title-row">
          <div className="sidebar-title-group">
            <span className="sidebar-title">差異排行清單</span>
            <HelpTip topic={HELP_TOPICS.metrics} ariaLabel="差異指標與排行說明" />
          </div>
          <span className="sidebar-count">
            前 {Math.min(10, totalCount)} / 共 {totalCount} 處
          </span>
        </div>
        <div className="sort-row">
          <div className="sort-segmented" role="group" aria-label="差異排序方式">
            {SORT_OPTIONS.map((opt) => (
              <button
                key={opt.mode}
                type="button"
                className={`sort-seg-btn ${sortMode === opt.mode ? 'active' : ''}`}
                title={opt.title}
                aria-pressed={sortMode === opt.mode}
                onClick={() => onSortModeChange(opt.mode)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <HelpTip topic={HELP_TOPICS.sortMode} ariaLabel="排序方式說明" />
        </div>
        <div className="sidebar-toggles">
          <button
            className={`btn ${showOverlays ? 'btn-active' : ''}`}
            onClick={onToggleOverlays}
          >
            {showOverlays ? <Eye size={12} /> : <EyeOff size={12} />}
            {showOverlays ? '隱藏標記' : '顯示標記'}
          </button>
          <button
            className={`btn ${showOverflow ? 'btn-active' : ''}`}
            onClick={onToggleOverflow}
            disabled={overflowDiffs.length === 0}
          >
            <Layers size={12} />
            #11+ ({overflowDiffs.length})
          </button>
        </div>
      </div>

      <div className="sidebar-list">
        {isBusy && totalCount === 0 ? (
          <div className="sidebar-empty">正在渲染頁面並進行配準比對…</div>
        ) : totalCount === 0 ? (
          <div className="sidebar-empty">
            未偵測到明顯結構差異。
            <br />
            若需比對更細微的變化，可提高上方「敏感度」滑桿。
          </div>
        ) : sortMode === 'page-order' ? (
          <>
            <div className="sidebar-section-label">
              依頁碼順序（{showOverflow ? `全部 ${totalCount} 處` : `前 ${top10Diffs.length} 大`}）
            </div>
            {(showOverflow ? allDiffs : top10Diffs).map(renderCard)}
            {!showOverflow && overflowDiffs.length > 0 && (
              <button
                type="button"
                className="sidebar-show-all-btn"
                onClick={onToggleOverflow}
              >
                顯示全部 {totalCount} 處（含 #11+）
              </button>
            )}
          </>
        ) : (
          <>
            <div className="sidebar-section-label">
              {sortMode === 'contrast' ? '前 10 大高反差差異' : '前 10 大關鍵差異'}
            </div>
            {top10Diffs.map(renderCard)}
            {showOverflow && overflowDiffs.length > 0 && (
              <>
                <div className="sidebar-section-label">第 11 名以後（淡灰框）</div>
                {overflowDiffs.map(renderCard)}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
