import { useMemo, useState } from 'react';
import type { MessageAttachment } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { X } from 'lucide-react';
import {
  FileAttachmentCard,
  toAttachmentPreviewItem,
} from './file-attachment-card';
import { ImageLightbox } from './image-lightbox';
import { useHasPreviewProvider, usePreview } from './preview';

export interface AttachmentCardsProps {
  readonly attachments: readonly MessageAttachment[];
  readonly variant?: 'composer' | 'message';
  readonly align?: 'start' | 'end';
  readonly onRemove?: (id: string) => void;
  readonly inverted?: boolean;
  readonly className?: string;
}

function isImageAttachment(attachment: MessageAttachment): boolean {
  return attachment.mimeType.startsWith('image/');
}

export function AttachmentCards({
  attachments,
  variant,
  align = 'start',
  onRemove,
  className,
}: AttachmentCardsProps) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const { openPreview } = usePreview();
  const hasPreviewProvider = useHasPreviewProvider();

  const images = useMemo(
    () => attachments.filter(isImageAttachment),
    [attachments]
  );
  const files = useMemo(
    () => attachments.filter((item) => !isImageAttachment(item)),
    [attachments]
  );

  if (attachments.length === 0) {
    return null;
  }

  const resolvedVariant = variant ?? (onRemove ? 'composer' : 'message');

  if (resolvedVariant === 'composer') {
    let imageCursor = 0;

    return (
      <>
        <div className={cn('flex flex-wrap items-center gap-2', className)}>
          {attachments.map((attachment) => {
            if (isImageAttachment(attachment)) {
              const currentImageIndex = imageCursor++;
              return (
                <div
                  key={attachment.id}
                  className="group/thumb relative h-16 w-16 shrink-0"
                >
                  <button
                    type="button"
                    aria-label={`预览图片 ${attachment.name}`}
                    onClick={() => setLightboxIndex(currentImageIndex)}
                    className="block h-16 w-16 cursor-zoom-in overflow-hidden rounded-item border border-line bg-surface-muted"
                  >
                    <img
                      src={attachment.url}
                      alt={attachment.name}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover/thumb:scale-[1.04]"
                    />
                  </button>
                  {onRemove ? (
                    <button
                      type="button"
                      aria-label={`移除附件 ${attachment.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onRemove(attachment.id);
                      }}
                      className="absolute -top-1.5 -right-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-black/75 text-white shadow-sm transition-colors hover:bg-black"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>
              );
            }

            return (
              <FileAttachmentCard
                key={attachment.id}
                attachment={attachment}
                mode="composer"
                onRemove={onRemove}
              />
            );
          })}
        </div>

        <ImageLightbox
          images={images}
          initialIndex={lightboxIndex ?? 0}
          isOpen={lightboxIndex !== null}
          onClose={() => setLightboxIndex(null)}
        />
      </>
    );
  }

  const alignClass = align === 'end' ? 'items-end' : 'items-start';
  const gridColsClass =
    images.length === 2 || images.length === 4 ? 'grid-cols-2' : 'grid-cols-3';

  return (
    <>
      <div className={cn('flex flex-col gap-2', alignClass, className)}>
        {images.length === 1 && images[0] ? (
          <button
            type="button"
            aria-label={`预览图片 ${images[0].name}`}
            onClick={() => setLightboxIndex(0)}
            className="group/pic relative block max-h-[220px] min-w-[160px] max-w-[280px] cursor-zoom-in overflow-hidden rounded-control bg-line shadow-card"
          >
            <img
              src={images[0].url}
              alt={images[0].name}
              className="block max-h-[220px] w-full max-w-[280px] object-cover transition-transform duration-500 group-hover/pic:scale-[1.03]"
            />
            <span className="pointer-events-none absolute bottom-2 left-2 max-w-[calc(100%-16px)] truncate rounded-full bg-black/45 px-2.5 py-0.5 text-[11.5px] text-white opacity-0 backdrop-blur-md transition-opacity duration-200 group-hover/pic:opacity-100">
              {images[0].name}
            </span>
          </button>
        ) : images.length > 1 ? (
          <div className={cn('grid max-w-[340px] gap-1.5', gridColsClass)}>
            {images.map((image, index) => (
              <button
                key={image.id}
                type="button"
                aria-label={`预览图片 ${image.name}`}
                onClick={() => setLightboxIndex(index)}
                className="group/pic relative aspect-[4/3] cursor-zoom-in overflow-hidden rounded-item bg-line"
              >
                <img
                  src={image.url}
                  alt={image.name}
                  className="h-full w-full object-cover transition-transform duration-500 group-hover/pic:scale-[1.03]"
                />
                <span className="pointer-events-none absolute bottom-1.5 left-1.5 max-w-[calc(100%-12px)] truncate rounded-full bg-black/45 px-2 py-0.5 text-2xs text-white opacity-0 backdrop-blur-md transition-opacity duration-200 group-hover/pic:opacity-100">
                  {image.name}
                </span>
              </button>
            ))}
          </div>
        ) : null}

        {files.length > 0 ? (
          <div className={cn('flex flex-col gap-1.5', alignClass)}>
            {files.map((file) => (
              <FileAttachmentCard
                key={file.id}
                attachment={file}
                mode="message"
              />
            ))}
          </div>
        ) : null}
      </div>

      <ImageLightbox
        images={images}
        initialIndex={lightboxIndex ?? 0}
        isOpen={lightboxIndex !== null}
        onClose={() => setLightboxIndex(null)}
        onOpenInSidebar={
          hasPreviewProvider
            ? (image) => openPreview(toAttachmentPreviewItem(image))
            : undefined
        }
      />
    </>
  );
}
