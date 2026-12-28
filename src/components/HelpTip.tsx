import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle, X } from 'lucide-react';
import type { HelpTopic } from '../core/helpGlossary';

const OPEN_EVENT = 'pdfcompare:helptip-open';

interface HelpTipProps {
  topic: HelpTopic;
  ariaLabel?: string;
  trigger?: ReactNode;
  triggerClassName?: string;
}

export function HelpTip({ topic, ariaLabel, trigger, triggerClassName }: HelpTipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onOtherOpen = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail !== id) {
        setOpen(false);
      }
    };
    window.addEventListener(OPEN_EVENT, onOtherOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOtherOpen);
  }, [id]);

  useLayoutEffect(() => {
    if (!open) return;

    const updatePosition = () => {
      const btn = triggerRef.current;
      const pop = popoverRef.current;
      if (!btn || !pop) return;

      const btnRect = btn.getBoundingClientRect();
      if (
        btnRect.bottom < 0 ||
        btnRect.top > window.innerHeight ||
        btnRect.right < 0 ||
        btnRect.left > window.innerWidth
      ) {
        setOpen(false);
        return;
      }

      const popRect = pop.getBoundingClientRect();
      const gap = 8;
      const margin = 12;

      let top = btnRect.bottom + gap;
      if (top + popRect.height > window.innerHeight - margin) {
        const above = btnRect.top - gap - popRect.height;
        top = above >= margin ? above : Math.max(margin, window.innerHeight - margin - popRect.height);
      }

      let left = btnRect.left;
      if (left + popRect.width > window.innerWidth - margin) {
        left = window.innerWidth - margin - popRect.width;
      }
      if (left < margin) {
        left = margin;
      }

      setPos({ top, left });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (triggerRef.current?.contains(target) || popoverRef.current?.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
      }
      return next;
    });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${triggerClassName ?? 'helptip-btn'}${open ? ' open' : ''}`}
        aria-label={ariaLabel ?? `${topic.title}說明`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={(e) => {
          e.stopPropagation();
          toggle();
        }}
      >
        {trigger ?? <HelpCircle size={13} />}
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className="helptip-popover"
            role="dialog"
            aria-label={topic.title}
            style={{ top: pos.top, left: pos.left }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="helptip-header">
              <strong className="helptip-title">{topic.title}</strong>
              <button
                type="button"
                className="helptip-close"
                aria-label="關閉說明"
                onClick={() => setOpen(false)}
              >
                <X size={13} />
              </button>
            </div>
            <p className="helptip-summary">{topic.summary}</p>
            {topic.bullets && topic.bullets.length > 0 && (
              <ul className="helptip-list">
                {topic.bullets.map((b) => (
                  <li key={b.label}>
                    <strong>{b.label}</strong>：{b.text}
                  </li>
                ))}
              </ul>
            )}
            {topic.tip && <div className="helptip-tip">{topic.tip}</div>}
          </div>,
          document.body,
        )}
    </>
  );
}
