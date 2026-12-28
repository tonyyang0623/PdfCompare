import { useEffect, useState, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Columns2, Layers, SlidersHorizontal, X } from 'lucide-react';
import { HELP_TOPICS } from '../core/helpGlossary';
import { getBadgeTextColor } from '../core/palette';
import type { CropComparisonData, DiffRegion } from '../core/types';
import { HelpTip } from './HelpTip';

type InspectorMode = 'side-by-side' | 'swipe' | 'flicker';

interface DiffInspectorModalProps {
  diff: DiffRegion;
  cropData: CropComparisonData | null;
  loading: boolean;
  error: string | null;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

function rgbaToDataUrl(rgba: Uint8ClampedArray, width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const imageData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

export function DiffInspectorModal({
  diff,
  cropData,
  loading,
  error,
  canPrev,
  canNext,
  onPrev,
  onNext,
  onClose,
}: DiffInspectorModalProps) {
  const [mode, setMode] = useState<InspectorMode>('side-by-side');
  const [swipePct, setSwipePct] = useState(50);
  const [dragging, setDragging] = useState(false);
  const [flickerShowRight, setFlickerShowRight] = useState(false);
  const [showOverlayDiff, setShowOverlayDiff] = useState(false);
  const [urls, setUrls] = useState<{ left: string; right: string; overlay: string } | null>(null);

  useEffect(() => {
    if (!cropData) {
      setUrls(null);
      return;
    }
    setUrls({
      left: rgbaToDataUrl(cropData.leftRgba, cropData.width, cropData.height),
      right: rgbaToDataUrl(cropData.rightAlignedRgba, cropData.width, cropData.height),
      overlay: rgbaToDataUrl(cropData.diffOverlayRgba, cropData.width, cropData.height),
    });
  }, [cropData]);

  // 500ms flicker timer
  useEffect(() => {
    if (mode !== 'flicker' || showOverlayDiff) return;
    const id = window.setInterval(() => {
      setFlickerShowRight((v) => !v);
    }, 520);
    return () => window.clearInterval(id);
  }, [mode, showOverlayDiff]);

  const updateSwipe = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
    setSwipePct(Math.max(0, Math.min(100, pct)));
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="差異局部放大檢視"
      onClick={onClose}
    >
      <div className="modal-panel inspector-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-row">
            <span
              className="rank-badge"
              style={{
                background: diff.color,
                color: getBadgeTextColor(diff.rank),
              }}
            >
              #{diff.rank}
            </span>
            <strong>局部放大對比 — 第 {diff.pageIndex + 1} 頁</strong>
            <span style={{ fontSize: 12, color: '#94a3b8' }}>
              已自動配準對齊（{Math.round(diff.changedPixels).toLocaleString()} px 差異）
            </span>
          </div>

          <div className="toolbar-group">
            <button className="btn btn-icon" onClick={onPrev} disabled={!canPrev} title="上一個差異 (←)">
              <ChevronLeft size={15} />
            </button>
            <button className="btn btn-icon" onClick={onNext} disabled={!canNext} title="下一個差異 (→)">
              <ChevronRight size={15} />
            </button>
            <button className="btn btn-icon" onClick={onClose} title="關閉 (Esc)">
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="inspector-tabs">
          <button
            className={`btn ${mode === 'side-by-side' ? 'btn-active' : ''}`}
            onClick={() => setMode('side-by-side')}
          >
            <Columns2 size={13} />
            左右並排
          </button>
          <button
            className={`btn ${mode === 'swipe' ? 'btn-active' : ''}`}
            onClick={() => setMode('swipe')}
          >
            <SlidersHorizontal size={13} />
            滑桿擦除
          </button>
          <button
            className={`btn ${mode === 'flicker' ? 'btn-active' : ''}`}
            onClick={() => setMode('flicker')}
          >
            <Layers size={13} />
            閃爍疊圖
          </button>

          {mode === 'flicker' && (
            <button
              className={`btn ${showOverlayDiff ? 'btn-active' : ''}`}
              onClick={() => setShowOverlayDiff((v) => !v)}
              style={{ marginLeft: 8 }}
            >
              {showOverlayDiff ? '切回閃爍' : '顯示紅藍差異圖'}
            </button>
          )}

          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ fontSize: 11, color: '#94a3b8' }}>檢視說明</span>
            <HelpTip topic={HELP_TOPICS.inspectorModes} ariaLabel="檢視模式與紅藍差異圖說明" />
          </div>
        </div>

        {diff.source === 'text' && (diff.leftText || diff.rightText) && (
          <div className="inspector-text-diff">
            <span className="inspector-text-diff-label">
              {diff.textChangeType === 'insert'
                ? '右側新增：'
                : diff.textChangeType === 'delete'
                  ? '左側刪除：'
                  : '文字變更：'}
            </span>
            {diff.leftText && <span className="text-del">{diff.leftText}</span>}
            {diff.leftText && diff.rightText && <span className="text-arrow">→</span>}
            {diff.rightText && <span className="text-ins">{diff.rightText}</span>}
          </div>
        )}

        <div className="inspector-body">
          {loading ? (
            <div style={{ color: '#e2e8f0', fontSize: 13 }}>正在產生配準放大裁切圖…</div>
          ) : error ? (
            <div style={{ color: '#fecaca', fontSize: 13 }}>{error}</div>
          ) : !urls ? null : mode === 'side-by-side' ? (
            <div className="crop-grid">
              <div className="crop-card">
                <div className="crop-card-label">左側原始畫面</div>
                <div className="crop-img-frame">
                  <img src={urls.left} alt="左側局部放大" />
                </div>
              </div>
              <div className="crop-card">
                <div className="crop-card-label">右側已配準畫面</div>
                <div className="crop-img-frame">
                  <img src={urls.right} alt="右側已配準局部放大" />
                </div>
              </div>
            </div>
          ) : mode === 'swipe' ? (
            <div
              className="swipe-stage"
              onPointerDown={(e) => {
                setDragging(true);
                e.currentTarget.setPointerCapture(e.pointerId);
                updateSwipe(e);
              }}
              onPointerMove={(e) => {
                if (dragging) updateSwipe(e);
              }}
              onPointerUp={() => setDragging(false)}
              onPointerCancel={() => setDragging(false)}
            >
              <img className="swipe-base-img" src={urls.right} alt="右側基準" />
              <div
                className="swipe-overlay-clip"
                style={{ clipPath: `inset(0 ${100 - swipePct}% 0 0)` }}
              >
                <img src={urls.left} alt="左側覆蓋" />
              </div>
              <div className="swipe-handle" style={{ left: `${swipePct}%` }}>
                <div className="swipe-knob">⇆</div>
              </div>
              <span className="swipe-label left">左側原始</span>
              <span className="swipe-label right">右側已配準</span>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <div className="swipe-stage" style={{ cursor: 'default' }}>
                <img
                  className="swipe-base-img"
                  src={showOverlayDiff ? urls.overlay : flickerShowRight ? urls.right : urls.left}
                  alt="閃爍疊圖"
                />
                <span className="swipe-label left">
                  {showOverlayDiff
                    ? '紅：右側新增／藍：左側移除'
                    : flickerShowRight
                      ? '右側（已配準）'
                      : '左側（原始）'}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
