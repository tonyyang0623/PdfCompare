import {
  ArrowLeftRight,
  Eye,
  EyeOff,
  FileText,
  Layers,
  Link2,
  Maximize2,
  Minus,
  Plus,
  Unlink2,
  Upload,
} from 'lucide-react';
import { HELP_TOPICS } from '../core/helpGlossary';
import type { CompareDpi, CompareParams } from '../core/types';
import { HelpTip } from './HelpTip';

interface ToolbarProps {
  hasBothFiles: boolean;
  canReturnToUpload: boolean;
  isBusy: boolean;
  params: CompareParams;
  zoomPct: number;
  fitWidth: boolean;
  syncScroll: boolean;
  showOverlays: boolean;
  showOverflow: boolean;
  onReturnToUpload: () => void;
  onSwapFiles: () => void;
  onDpiChange: (dpi: CompareDpi) => void;
  onSensitivityChange: (value: number) => void;
  onMergeDistanceChange: (value: number) => void;
  onToggleHybridMode: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onToggleFitWidth: () => void;
  onToggleSyncScroll: () => void;
  onToggleOverlays: () => void;
  onToggleOverflow: () => void;
}

export function Toolbar({
  hasBothFiles,
  canReturnToUpload,
  isBusy,
  params,
  zoomPct,
  fitWidth,
  syncScroll,
  showOverlays,
  showOverflow,
  onReturnToUpload,
  onSwapFiles,
  onDpiChange,
  onSensitivityChange,
  onMergeDistanceChange,
  onToggleHybridMode,
  onZoomIn,
  onZoomOut,
  onToggleFitWidth,
  onToggleSyncScroll,
  onToggleOverlays,
  onToggleOverflow,
}: ToolbarProps) {
  return (
    <header className="toolbar">
      <div className="brand">
        <span className="brand-dot" />
        PDF 視覺比對
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <button
          className="btn"
          onClick={onReturnToUpload}
          disabled={!canReturnToUpload}
          title="回到檔案上傳畫面重新選擇 PDF"
        >
          <Upload size={13} />
          重新上傳
        </button>
        <button
          className="btn btn-icon"
          onClick={onSwapFiles}
          disabled={!hasBothFiles || isBusy}
          title="交換左右檔案"
        >
          <ArrowLeftRight size={13} />
        </button>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <span className="toolbar-label">解析度</span>
        <HelpTip topic={HELP_TOPICS.dpi} ariaLabel="解析度說明" />
        <select
          className="select-input"
          value={params.dpi}
          disabled={isBusy}
          onChange={(e) => onDpiChange(Number(e.target.value) as CompareDpi)}
          aria-label="解析度 DPI"
        >
          <option value={150}>150 DPI（預設）</option>
          <option value={200}>200 DPI</option>
          <option value={300}>300 DPI（高精細）</option>
        </select>
      </div>

      <div className="toolbar-group slider-control" title="數值越高越容易偵測細微差異">
        <span className="toolbar-label">敏感度</span>
        <HelpTip topic={HELP_TOPICS.sensitivity} ariaLabel="敏感度說明" />
        <input
          type="range"
          min={10}
          max={95}
          step={5}
          value={params.sensitivity}
          onChange={(e) => onSensitivityChange(Number(e.target.value))}
          aria-label="敏感度"
        />
        <span className="slider-val">{params.sensitivity}</span>
      </div>

      <div className="toolbar-group slider-control" title="調整相鄰字詞／行的合併距離">
        <span className="toolbar-label">合併距離</span>
        <HelpTip topic={HELP_TOPICS.mergeDistance} ariaLabel="合併距離說明" />
        <input
          type="range"
          min={0.4}
          max={2.2}
          step={0.1}
          value={params.mergeDistance}
          onChange={(e) => onMergeDistanceChange(Number(e.target.value))}
          aria-label="合併距離"
        />
        <span className="slider-val">{params.mergeDistance.toFixed(1)}x</span>
      </div>

      <div className="toolbar-group">
        <button
          className={`btn ${params.hybridMode ? 'btn-active' : ''}`}
          aria-pressed={params.hybridMode}
          disabled={isBusy}
          onClick={onToggleHybridMode}
          title="結合 PDF 文字層與影像比對，過濾段落重排位移（預設關閉）"
        >
          <FileText size={13} />
          混合比對
        </button>
        <HelpTip topic={HELP_TOPICS.hybridMode} ariaLabel="混合比對模式說明" />
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <button
          className={`btn ${fitWidth ? 'btn-active' : ''}`}
          onClick={onToggleFitWidth}
          title="符合視窗寬度"
        >
          <Maximize2 size={13} />
          適寬
        </button>
        <button className="btn btn-icon" onClick={onZoomOut} title="縮小">
          <Minus size={13} />
        </button>
        <span className="zoom-pct">{zoomPct}%</span>
        <button className="btn btn-icon" onClick={onZoomIn} title="放大">
          <Plus size={13} />
        </button>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <button
          className={`btn ${syncScroll ? 'btn-active' : ''}`}
          onClick={onToggleSyncScroll}
          title="同步左右捲動"
        >
          {syncScroll ? <Link2 size={13} /> : <Unlink2 size={13} />}
          同步捲動
        </button>
        <button
          className={`btn ${showOverlays ? 'btn-active' : ''}`}
          onClick={onToggleOverlays}
          title="顯示／隱藏標記框"
        >
          {showOverlays ? <Eye size={13} /> : <EyeOff size={13} />}
          標記框
        </button>
        <button
          className={`btn ${showOverflow ? 'btn-active' : ''}`}
          onClick={onToggleOverflow}
          title="顯示第 11 名以後差異（淡灰虛線框）"
        >
          <Layers size={13} />
          #11+
        </button>
      </div>
    </header>
  );
}
