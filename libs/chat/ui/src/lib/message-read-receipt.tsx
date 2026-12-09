import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Sender } from '@chatbot/shared-util-domain';
import { AgentAvatar } from '@chatbot/shared-ui';

export interface MessageReadReceiptProps {
  readonly readMembers: readonly Sender[];
  readonly unreadMembers: readonly Sender[];
  readonly align?: 'left' | 'right';
}

function buildPieSlicePath(ratio: number): string {
  const clamped = Math.max(0.05, Math.min(0.99, ratio));
  const r = 4.6;
  const cx = 8;
  const cy = 8;
  const startX = cx;
  const startY = cy - r;
  const angle = clamped * 2 * Math.PI - Math.PI / 2;
  const endX = cx + r * Math.cos(angle);
  const endY = cy + r * Math.sin(angle);
  const largeArc = clamped > 0.5 ? 1 : 0;
  return `M ${cx} ${cy} L ${startX} ${startY} A ${r} ${r} 0 ${largeArc} 1 ${endX.toFixed(2)} ${endY.toFixed(2)} Z`;
}

export function MessageReadReceipt({
  readMembers,
  unreadMembers,
  align = 'left',
}: MessageReadReceiptProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const total = readMembers.length + unreadMembers.length;
  const readCount = readMembers.length;
  const isAllRead = total > 0 && readCount === total;
  const isPartialRead = readCount > 0 && readCount < total;

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) {
      return;
    }
    const rect = buttonRef.current.getBoundingClientRect();
    const popWidth = 232;
    const popHeight = 200;
    const gap = 8;
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 768;

    let left =
      align === 'right' ? rect.right - popWidth : rect.left;
    left = Math.max(12, Math.min(left, viewportW - popWidth - 12));

    let top = rect.top - popHeight - gap;
    if (top < 12) {
      top = Math.min(rect.bottom + gap, viewportH - popHeight - 12);
    }

    setCoords({ top: Math.max(12, top), left });
  }, [open, align]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    const handleOutside = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !buttonRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handleOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handleOutside);
    };
  }, [open]);

  if (total === 0) {
    return null;
  }

  const ariaLabel = isAllRead ? '全部已读' : `已读 ${readCount}/${total}`;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={ariaLabel}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className="relative mb-0.5 inline-flex h-[14.4px] w-[14.4px] shrink-0 cursor-pointer items-center justify-center rounded-full p-0 leading-none transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#16a085] before:absolute before:-inset-[7px] before:rounded-full before:content-['']"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="block h-full w-full overflow-visible"
        >
          <circle
            cx="8"
            cy="8"
            r="6.5"
            fill="none"
            stroke={isAllRead || isPartialRead ? '#16a085' : '#c4c4ca'}
            strokeWidth="1.5"
          />
          {isPartialRead ? (
            <path d={buildPieSlicePath(readCount / total)} fill="#16a085" />
          ) : null}
          {isAllRead ? (
            <path
              d="M5.2 8.2L7.1 10.1L10.9 6.1"
              fill="none"
              stroke="#16a085"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
        </svg>
      </button>

      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              role="dialog"
              aria-label="已读回执"
              style={{ top: coords.top, left: coords.left }}
              className="fixed z-50 min-w-[216px] max-w-[280px] rounded-[18px] bg-white p-3 text-[#141414] shadow-[0_18px_44px_#14102829,0_1px_3px_#00000014]"
            >
              <div>
                <div className="mb-1.5 text-[12px] font-semibold text-[#5f5f64]">
                  已读 ({readMembers.length})
                </div>
                {readMembers.length > 0 ? (
                  <ul className="space-y-1.5">
                    {readMembers.map((member) => (
                      <li
                        key={member.id}
                        className="flex items-center gap-2 text-[13px] text-[#141414]"
                      >
                        <AgentAvatar
                          sender={member}
                          size="xs"
                          showStatusDot={false}
                          className="[&>*:first-child]:h-[22px] [&>*:first-child]:w-[22px]"
                        />
                        <span className="truncate">{member.name}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-[#8e8e93]">暂无成员已读</p>
                )}
              </div>

              {unreadMembers.length > 0 ? (
                <div className="mt-2.5 border-t border-black/[0.06] pt-2.5">
                  <div className="mb-1.5 text-[12px] font-semibold text-[#5f5f64]">
                    未读 ({unreadMembers.length})
                  </div>
                  <ul className="space-y-1.5">
                    {unreadMembers.map((member) => (
                      <li
                        key={member.id}
                        className="flex items-center gap-2 text-[13px] text-[#5f5f64]"
                      >
                        <AgentAvatar
                          sender={member}
                          size="xs"
                          showStatusDot={false}
                          className="[&>*:first-child]:h-[22px] [&>*:first-child]:w-[22px]"
                        />
                        <span className="truncate">{member.name}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
