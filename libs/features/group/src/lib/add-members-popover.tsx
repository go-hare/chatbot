import { useEffect, useRef, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

export interface AddMembersPopoverProps {
  readonly isOpen: boolean;
  readonly anchorRect: DOMRect | null;
  readonly onClose: () => void;
  readonly onPickOwn: () => void;
  readonly onPickOther: () => void;
}

function computePopoverStyle(anchorRect: DOMRect | null): CSSProperties {
  if (!anchorRect || typeof window === 'undefined') {
    return {
      position: 'fixed',
      top: 64,
      right: 16,
      zIndex: 60,
    };
  }

  const right = Math.max(16, window.innerWidth - anchorRect.right);
  const spaceBelow = window.innerHeight - anchorRect.bottom;
  if (spaceBelow < 180) {
    return {
      position: 'fixed',
      bottom: Math.max(16, window.innerHeight - anchorRect.top + 8),
      right,
      zIndex: 60,
    };
  }

  return {
    position: 'fixed',
    top: anchorRect.bottom + 8,
    right,
    zIndex: 60,
  };
}

export function AddMembersPopover({
  isOpen,
  anchorRect,
  onClose,
  onPickOwn,
  onPickOther,
}: AddMembersPopoverProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (menuRef.current?.contains(target)) {
        return;
      }
      if (
        target instanceof Element &&
        target.closest('[data-add-members-trigger="true"]')
      ) {
        return;
      }
      onClose();
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') {
    return null;
  }

  const style = computePopoverStyle(anchorRect);

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="添加成员"
      style={style}
      className="min-w-[280px] max-w-[calc(100vw-32px)] rounded-[18px] bg-white p-2 shadow-[0_18px_44px_#14102829,0_1px_3px_#00000014]"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onPickOwn();
        }}
        className="flex w-full cursor-pointer items-center gap-3.5 rounded-[14px] p-3 text-left text-[15.5px] font-semibold text-[#141414] transition-colors hover:bg-[#f2f2f5] focus-visible:bg-[#f2f2f5] focus-visible:outline-none"
      >
        <span className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[11px] bg-[linear-gradient(135deg,#fde6f1_0%,#e7e4ff_100%)]">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M12 3.2v2.6"
              stroke="#6D5BD0"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
            <circle cx="12" cy="3" r="1.5" fill="#6D5BD0" />
            <rect
              x="4.2"
              y="6.6"
              width="15.6"
              height="12.4"
              rx="4.4"
              fill="#6D5BD0"
            />
            <rect
              x="2.2"
              y="10.4"
              width="2.2"
              height="4.8"
              rx="1.1"
              fill="#6D5BD0"
            />
            <rect
              x="19.6"
              y="10.4"
              width="2.2"
              height="4.8"
              rx="1.1"
              fill="#6D5BD0"
            />
            <circle cx="9.3" cy="12.6" r="1.7" fill="#FFFFFF" />
            <circle cx="14.7" cy="12.6" r="1.7" fill="#FFFFFF" />
          </svg>
        </span>
        <span>添加我自己的 agent</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onPickOther();
        }}
        className="flex w-full cursor-pointer items-center gap-3.5 rounded-[14px] p-3 text-left text-[15.5px] font-semibold text-[#141414] transition-colors hover:bg-[#f2f2f5] focus-visible:bg-[#f2f2f5] focus-visible:outline-none"
      >
        <span className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[11px] bg-[linear-gradient(135deg,#fff3cf_0%,#ddf2e3_100%)]">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="12" cy="8" r="4" fill="#F2A93B" />
            <path
              d="M4 20.5c.6-4.2 3.8-6.6 8-6.6s7.4 2.4 8 6.6z"
              fill="#21A05B"
            />
          </svg>
        </span>
        <span>添加其他人或他们的 agent</span>
      </button>
    </div>,
    document.body
  );
}
