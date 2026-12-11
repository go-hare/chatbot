import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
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
  readonly transform?: string;
}

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

interface TooltipSize {
  readonly width: number;
  readonly height: number;
}

const TOOLTIP_OFFSET_PX = 6;
const VIEWPORT_MARGIN_PX = 8;
const ESTIMATED_TOOLTIP_HEIGHT_PX = 34;
const ESTIMATED_TOOLTIP_WIDTH_PX = 96;

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

function getViewportSize(): ViewportSize {
  if (typeof window === 'undefined') {
    return { width: 1024, height: 768 };
  }
  return {
    width: window.innerWidth || document.documentElement.clientWidth || 1024,
    height: window.innerHeight || document.documentElement.clientHeight || 768,
  };
}

function resolvePlacement(
  rect: DOMRect,
  placement: AppTooltipPlacement,
  viewport: ViewportSize,
  tooltipWidth: number,
  tooltipHeight: number
): AppTooltipPlacement {
  const spaceAbove = rect.top - VIEWPORT_MARGIN_PX;
  const spaceBelow = viewport.height - VIEWPORT_MARGIN_PX - rect.bottom;
  const spaceLeft = rect.left - VIEWPORT_MARGIN_PX;
  const spaceRight = viewport.width - VIEWPORT_MARGIN_PX - rect.right;

  switch (placement) {
    case 'bottom': {
      const fitsBottom =
        rect.bottom + TOOLTIP_OFFSET_PX + tooltipHeight <=
        viewport.height - VIEWPORT_MARGIN_PX;
      const fitsTop =
        rect.top - TOOLTIP_OFFSET_PX - tooltipHeight >= VIEWPORT_MARGIN_PX;
      if (!fitsBottom && (fitsTop || spaceAbove > spaceBelow)) {
        return 'top';
      }
      return 'bottom';
    }
    case 'left': {
      const fitsLeft =
        rect.left - TOOLTIP_OFFSET_PX - tooltipWidth >= VIEWPORT_MARGIN_PX;
      const fitsRight =
        rect.right + TOOLTIP_OFFSET_PX + tooltipWidth <=
        viewport.width - VIEWPORT_MARGIN_PX;
      if (!fitsLeft && (fitsRight || spaceRight > spaceLeft)) {
        return 'right';
      }
      return 'left';
    }
    case 'right': {
      const fitsRight =
        rect.right + TOOLTIP_OFFSET_PX + tooltipWidth <=
        viewport.width - VIEWPORT_MARGIN_PX;
      const fitsLeft =
        rect.left - TOOLTIP_OFFSET_PX - tooltipWidth >= VIEWPORT_MARGIN_PX;
      if (!fitsRight && (fitsLeft || spaceLeft > spaceRight)) {
        return 'left';
      }
      return 'right';
    }
    case 'top':
    default: {
      const fitsTop =
        rect.top - TOOLTIP_OFFSET_PX - tooltipHeight >= VIEWPORT_MARGIN_PX;
      const fitsBottom =
        rect.bottom + TOOLTIP_OFFSET_PX + tooltipHeight <=
        viewport.height - VIEWPORT_MARGIN_PX;
      if (!fitsTop && (fitsBottom || spaceBelow > spaceAbove)) {
        return 'bottom';
      }
      return 'top';
    }
  }
}

function computeTooltipCoords(
  rect: DOMRect,
  placement: AppTooltipPlacement,
  viewport: ViewportSize,
  tooltipSize: TooltipSize | null
): TooltipCoords {
  const hasMeasuredSize =
    tooltipSize !== null && tooltipSize.width > 0 && tooltipSize.height > 0;
  const tooltipWidth = hasMeasuredSize
    ? tooltipSize.width
    : ESTIMATED_TOOLTIP_WIDTH_PX;
  const tooltipHeight = hasMeasuredSize
    ? tooltipSize.height
    : ESTIMATED_TOOLTIP_HEIGHT_PX;
  const resolvedPlacement = resolvePlacement(
    rect,
    placement,
    viewport,
    tooltipWidth,
    tooltipHeight
  );

  if (hasMeasuredSize) {
    const maxLeft = viewport.width - tooltipWidth - VIEWPORT_MARGIN_PX;
    const maxTop = viewport.height - tooltipHeight - VIEWPORT_MARGIN_PX;

    switch (resolvedPlacement) {
      case 'bottom':
        return {
          top: clamp(
            rect.bottom + TOOLTIP_OFFSET_PX,
            VIEWPORT_MARGIN_PX,
            maxTop
          ),
          left: clamp(
            rect.left + rect.width / 2 - tooltipWidth / 2,
            VIEWPORT_MARGIN_PX,
            maxLeft
          ),
        };
      case 'left':
        return {
          top: clamp(
            rect.top + rect.height / 2 - tooltipHeight / 2,
            VIEWPORT_MARGIN_PX,
            maxTop
          ),
          left: clamp(
            rect.left - TOOLTIP_OFFSET_PX - tooltipWidth,
            VIEWPORT_MARGIN_PX,
            maxLeft
          ),
        };
      case 'right':
        return {
          top: clamp(
            rect.top + rect.height / 2 - tooltipHeight / 2,
            VIEWPORT_MARGIN_PX,
            maxTop
          ),
          left: clamp(
            rect.right + TOOLTIP_OFFSET_PX,
            VIEWPORT_MARGIN_PX,
            maxLeft
          ),
        };
      case 'top':
      default:
        return {
          top: clamp(
            rect.top - TOOLTIP_OFFSET_PX - tooltipHeight,
            VIEWPORT_MARGIN_PX,
            maxTop
          ),
          left: clamp(
            rect.left + rect.width / 2 - tooltipWidth / 2,
            VIEWPORT_MARGIN_PX,
            maxLeft
          ),
        };
    }
  }

  const minCenterLeft = VIEWPORT_MARGIN_PX + tooltipWidth / 2;
  const maxCenterLeft = Math.max(
    minCenterLeft,
    viewport.width - VIEWPORT_MARGIN_PX - tooltipWidth / 2
  );
  const minCenterTop = VIEWPORT_MARGIN_PX + tooltipHeight / 2;
  const maxCenterTop = Math.max(
    minCenterTop,
    viewport.height - VIEWPORT_MARGIN_PX - tooltipHeight / 2
  );

  switch (resolvedPlacement) {
    case 'bottom':
      return {
        top: clamp(
          rect.bottom + TOOLTIP_OFFSET_PX,
          VIEWPORT_MARGIN_PX,
          viewport.height - VIEWPORT_MARGIN_PX - tooltipHeight
        ),
        left: clamp(rect.left + rect.width / 2, minCenterLeft, maxCenterLeft),
        transform: 'translate(-50%, 0)',
      };
    case 'left':
      return {
        top: clamp(rect.top + rect.height / 2, minCenterTop, maxCenterTop),
        left: clamp(
          rect.left - TOOLTIP_OFFSET_PX,
          VIEWPORT_MARGIN_PX + tooltipWidth,
          viewport.width - VIEWPORT_MARGIN_PX
        ),
        transform: 'translate(-100%, -50%)',
      };
    case 'right':
      return {
        top: clamp(rect.top + rect.height / 2, minCenterTop, maxCenterTop),
        left: clamp(
          rect.right + TOOLTIP_OFFSET_PX,
          VIEWPORT_MARGIN_PX,
          viewport.width - VIEWPORT_MARGIN_PX - tooltipWidth
        ),
        transform: 'translate(0, -50%)',
      };
    case 'top':
    default:
      return {
        top: clamp(
          rect.top - TOOLTIP_OFFSET_PX,
          VIEWPORT_MARGIN_PX + tooltipHeight,
          viewport.height - VIEWPORT_MARGIN_PX
        ),
        left: clamp(rect.left + rect.width / 2, minCenterLeft, maxCenterLeft),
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
  const tooltipRef = useRef<HTMLDivElement | null>(null);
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
    const tooltipRect = tooltipRef.current?.getBoundingClientRect();
    const measuredSize =
      tooltipRect && tooltipRect.width > 0 && tooltipRect.height > 0
        ? { width: tooltipRect.width, height: tooltipRect.height }
        : null;
    const nextCoords = computeTooltipCoords(
      el.getBoundingClientRect(),
      placement,
      getViewportSize(),
      measuredSize
    );
    setCoords((prev) =>
      prev &&
      prev.top === nextCoords.top &&
      prev.left === nextCoords.left &&
      prev.transform === nextCoords.transform
        ? prev
        : nextCoords
    );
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

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    updatePosition();
  }, [open, label, updatePosition]);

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
            ref={tooltipRef}
            id={tooltipId}
            role="tooltip"
            data-native-overlay="true"
            style={{
              top: coords.top,
              left: coords.left,
              ...(coords.transform ? { transform: coords.transform } : {}),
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
