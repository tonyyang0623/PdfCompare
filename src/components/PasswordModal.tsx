import { useState, type FormEvent } from 'react';
import { Lock } from 'lucide-react';
import type { PdfSide } from '../core/types';

interface PasswordModalProps {
  side: PdfSide;
  fileName: string;
  invalid: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}

export function PasswordModal({
  side,
  fileName,
  invalid,
  onSubmit,
  onCancel,
}: PasswordModalProps) {
  const [password, setPassword] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(password);
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="pwd-title">
      <form className="modal-panel password-panel" onSubmit={handleSubmit}>
        <div className="modal-title-row">
          <Lock size={18} color="#fbbf24" />
          <strong id="pwd-title">
            請輸入{side === 'left' ? '左側' : '右側'} PDF 密碼
          </strong>
        </div>
        <div style={{ fontSize: 12, color: '#94a3b8', wordBreak: 'break-all' }}>{fileName}</div>
        {invalid && (
          <div style={{ fontSize: 12, color: '#f87171' }}>密碼錯誤，請重新輸入。</div>
        )}
        <input
          className="text-input"
          type="password"
          value={password}
          autoFocus
          placeholder="PDF 開啟密碼"
          onChange={(e) => setPassword(e.target.value)}
        />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={!password}>
            解鎖並載入
          </button>
        </div>
      </form>
    </div>
  );
}
