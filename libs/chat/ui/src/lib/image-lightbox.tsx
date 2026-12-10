import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  formatByteSize,
  type MessageAttachment,
} from '@chatbot/shared-util-domain';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  PanelRightOpen,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { triggerAttachmentDownload } from './file-attachment-card';

export interface ImageLightboxProps {
  readonly images: readonly MessageAttachment[];
  readonly initialIndex: number;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onOpenInSidebar?: (image: MessageAttachment) => void;
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) {
    return 0;
  }
  return Math.min(Math.max(0, index), length - 1);
}

export function ImageLightbox({
  images,
  initialIndex,
  isOpen,
  onClose,
  onOpenInSidebar,
}: ImageLightboxProps) {
  const [activeIndex, setActiveIndex] = useState(() =>
    clampIndex(initialIndex, images.length)
  );
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setActiveIndex(clampIndex(initialIndex, images.length));
      setZoomed(false);
    }
  }, [isOpen, initialIndex, images.length]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (images.length > 1 && event.key === 'ArrowLeft') {
        event.preventDefault();
        setZoomed(false);
        setActiveIndex((prev) => (prev - 1 + images.length) % images.length);
        return;
      }
      if (images.length > 1 && event.key === 'ArrowRight') {
        event.preventDefault();
        setZoomed(false);
        setActiveIndex((prev) => (prev + 1) % images.length);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, images.length, onClose]);

  if (!isOpen || images.length === 0 || typeof document === 'undefined') {
    return null;
  }

  const safeIndex = clampIndex(activeIndex, images.length);
  const current = images[safeIndex];
  if (!current) {
    return null;
  }

  const hasMultiple = images.length > 1;

  const handlePrev = () => {
    setZoomed(false);
    setActiveIndex((prev) => (prev - 1 + images.length) % images.length);
  };

  const handleNext = () => {
    setZoomed(false);
    setActiveIndex((prev) => (prev + 1) % images.length);
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex flex-col bg-black/85 backdrop-blur-md"
    >
      <div className="flex shrink-0 items-center justify-between gap-4 px-5 py-3.5 text-white">
        <div className="flex min-w-0 items-center gap-2.5 text-ui-md">
          <span className="truncate font-medium">{current.name}</span>
          {hasMultiple ? (
            <span className="shrink-0 rounded-full bg-white/12 px-2 py-0.5 text-ui-xs text-white/80 tabular-nums">
              {safeIndex + 1} / {images.length}
            </span>
          ) : null}
          <span className="shrink-0 text-ui-xs text-white/60 tabular-nums">
            {formatByteSize(current.size)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            aria-label={zoomed ? '还原' : '放大'}
            onClick={() => setZoomed((prev) => !prev)}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-white/10 px-3 text-ui-sm font-medium text-white transition-colors hover:bg-white/20"
          >
            {zoomed ? (
              <ZoomOut className="h-3.5 w-3.5" />
            ) : (
              <ZoomIn className="h-3.5 w-3.5" />
            )}
            <span>{zoomed ? '还原' : '放大'}</span>
          </button>

          {onOpenInSidebar && current.url ? (
            <button
              type="button"
              aria-label="在侧栏查看"
              onClick={() => {
                onOpenInSidebar(current);
                onClose();
              }}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-white/10 px-3 text-ui-sm font-medium text-white transition-colors hover:bg-white/20"
            >
              <PanelRightOpen className="h-3.5 w-3.5" />
              <span>在侧栏查看</span>
            </button>
          ) : null}

          <button
            type="button"
            aria-label="下载"
            disabled={!current.url}
            onClick={() => triggerAttachmentDownload(current)}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-white/10 px-3 text-ui-sm font-medium text-white transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>下载</span>
          </button>

          <button
            type="button"
            aria-label="关闭预览"
            onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            onClose();
          }
        }}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-12 pb-6"
      >
        {hasMultiple ? (
          <button
            type="button"
            aria-label="上一张"
            onClick={handlePrev}
            className="absolute left-4 z-10 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full bg-white/12 text-white backdrop-blur-sm transition-colors hover:bg-white/24"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        ) : null}

        <img
          src={current.url}
          alt={current.name}
          style={{ transform: zoomed ? 'scale(1.75)' : 'scale(1)' }}
          className="max-h-[82vh] max-w-[90vw] rounded-item object-contain transition-transform duration-200 select-none"
        />

        {hasMultiple ? (
          <button
            type="button"
            aria-label="下一张"
            onClick={handleNext}
            className="absolute right-4 z-10 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full bg-white/12 text-white backdrop-blur-sm transition-colors hover:bg-white/24"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        ) : null}
      </div>
    </div>,
    document.body
  );
}
