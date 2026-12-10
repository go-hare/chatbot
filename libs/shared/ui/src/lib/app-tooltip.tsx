import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn';

export type AppTooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

export interface AppTooltipProps {
  readonly label: string;
  readonly children: ReactNode;
  readonly delay?: number;
  readonly placement?: AppTooltipPlacement;
  readonly className?: string;
}

interface TooltipCoords {
  readonly top: number;
  readonly left: number;
  readonly transform: string;
}

const TOOLTIP_OFFSET_PX = 6;

function computeTooltipCoords(
  rect: DOMRect,
  placement: AppTooltipPlacement
): TooltipCoords {
  switch (placement) {
    case 'bottom':
      return {
        top: rect.bottom + TOOLTIP_OFFSET_PX,
        left: rect.left + rect.width / 2,
        transform: 'translate(-50%, 0)',
      };
    case 'left':
      return {
        top: rect.top + rect.height / 2,
        left: rect.left - TOOLTIP_OFFSET_PX,
        transform: 'translate(-100%, -50%)',
      };
    case 'right':
      return {
        top: rect.top + rect.height / 2,
        left: rect.right + TOOLTIP_OFFSET_PX,
        transform: 'translate(0, -50%)',
      };
    case 'top':
    default:
      return {
        top: rect.top - TOOLTIP_OFFSET_PX,
        left: rect.left + rect.width / 2,
        transform: 'translate(-50%, -100%)',
      };
  }
}

export function AppTooltip({
  label,
  children,
  delay = 280,
  placement = 'top',
  className,
}: AppTooltipProps) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const tooltipId = useId();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) {
      return;
    }
    setCoords(computeTooltipCoords(el.getBoundingClientRect(), placement));
  }, [placement]);

  const showNow = useCallback(() => {
    clearTimer();
    updatePosition();
    setOpen(true);
  }, [clearTimer, updatePosition]);

  const scheduleShow = useCallback(() => {
    clearTimer();
    if (delay <= 0) {
      showNow();
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      updatePosition();
      setOpen(true);
    }, delay);
  }, [clearTimer, delay, showNow, updatePosition]);

  const hide = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleReposition = () => updatePosition();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('scroll', handleReposition, true);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('scroll', handleReposition, true);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, updatePosition]);

  const portalNode =
    open && coords && typeof document !== 'undefined'
      ? createPortal(
          <div
            id={tooltipId}
            role="tooltip"
            data-native-overlay="true"
            style={{
              top: coords.top,
              left: coords.left,
              transform: coords.transform,
            }}
            className={cn(
              'pointer-events-none fixed z-50 whitespace-nowrap rounded-item bg-surface-inverse px-2.5 py-1.5 text-ui-xs font-normal text-white shadow-lg',
              className
            )}
          >
            {label}
          </div>,
          document.body
        )
      : null;

  return (
    <span
      ref={triggerRef}
      className="inline-flex"
      onMouseEnter={scheduleShow}
      onMouseLeave={hide}
      onFocus={showNow}
      onBlur={hide}
      onPointerDown={hide}
    >
      {children}
      {portalNode}
    </span>
  );
}
