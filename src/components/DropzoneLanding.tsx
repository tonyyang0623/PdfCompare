import { useState, type DragEvent } from 'react';
import { CheckCircle2, FileUp } from 'lucide-react';
import type { PdfSide } from '../core/types';

interface DropzoneLandingProps {
  leftName: string | null;
  rightName: string | null;
  onFileSelected: (side: PdfSide, file: File) => void;
  onPickFile: (side: PdfSide) => void;
}

export function DropzoneLanding({
  leftName,
  rightName,
  onFileSelected,
  onPickFile,
}: DropzoneLandingProps) {
  const [draggingSide, setDraggingSide] = useState<PdfSide | null>(null);

  const handleDrop = (side: PdfSide, e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingSide(null);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onFileSelected(side, file);
    }
  };

  const renderCard = (side: PdfSide, title: string, fileName: string | null) => {
    const isLoaded = Boolean(fileName);
    const isDragging = draggingSide === side;
    return (
      <div
        className={`dropzone-card ${isLoaded ? 'loaded' : ''} ${isDragging ? 'dragging' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => onPickFile(side)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onPickFile(side);
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDraggingSide(side);
        }}
        onDragLeave={() => setDraggingSide(null)}
        onDrop={(e) => handleDrop(side, e)}
      >
        {isLoaded ? (
          <CheckCircle2 size={42} color="#34d399" />
        ) : (
          <FileUp size={42} color={isDragging ? '#38bdf8' : '#94a3b8'} />
        )}
        <div className="dropzone-title">{title}</div>
        <div className="dropzone-sub">
          {fileName ? fileName : '拖放 PDF 檔案至此，或點擊選擇'}
        </div>
      </div>
    );
  };

  return (
    <main className="landing">
      <div className="landing-header">
        <h1>PDF 視覺比對工作台（純瀏覽器 WASM）</h1>
        <p>
          上傳兩份 PDF（數位文字檔或掃描影像檔皆可），在本地端透過 MuPDF 與 OpenCV.js
          自動校正歪斜並以灰階結構比對實際列印外觀，標示全文前 10 大差異。
        </p>
      </div>

      <div className="dropzone-grid">
        {renderCard('left', '左側 PDF（原始基準）', leftName)}
        {renderCard('right', '右側 PDF（待比對版本）', rightName)}
      </div>

      <div className="landing-badges">
        <span className="feature-pill">檔案完全不離機</span>
        <span className="feature-pill">MuPDF 印刷級光柵化</span>
        <span className="feature-pill">ORB + RANSAC 自動配準</span>
        <span className="feature-pill">灰階結構抗色偏與噪點</span>
        <span className="feature-pill">全文 Top 10 十色標註</span>
      </div>
    </main>
  );
}
