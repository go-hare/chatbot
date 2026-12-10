import {
  formatByteSize,
  type MessageAttachment,
  type PreviewItem,
} from '@chatbot/shared-util-domain';
import {
  FileTypeBadge,
  resolveFileTypeBadge,
  cn,
  type FileTypeBadgeSpec,
} from '@chatbot/shared-ui';
import { Download, X } from 'lucide-react';
import { useHasPreviewProvider, usePreview } from './preview';

export type FileExtensionBadge = Pick<FileTypeBadgeSpec, 'label' | 'color'>;

export function resolveFileExtensionBadge(filename: string): FileExtensionBadge {
  const { label, color } = resolveFileTypeBadge(filename);
  return { label, color };
}

export function toAttachmentPreviewItem(
  attachment: MessageAttachment
): PreviewItem {
  return {
    kind: 'file',
    id: attachment.id,
    title: attachment.name,
    url: attachment.url,
    mimeType: attachment.mimeType,
    size: attachment.size,
    width: attachment.width,
    height: attachment.height,
  };
}

export function triggerAttachmentDownload(attachment: MessageAttachment): void {
  if (!attachment.url || typeof document === 'undefined') {
    return;
  }
  const link = document.createElement('a');
  link.href = attachment.url;
  link.download = attachment.name;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export interface FileAttachmentCardProps {
  readonly attachment: MessageAttachment;
  readonly mode?: 'message' | 'composer';
  readonly onRemove?: (id: string) => void;
  readonly onPreview?: (attachment: MessageAttachment) => void;
  readonly className?: string;
}

export function FileAttachmentCard({
  attachment,
  mode,
  onRemove,
  onPreview,
  className,
}: FileAttachmentCardProps) {
  const { openPreview } = usePreview();
  const hasPreviewProvider = useHasPreviewProvider();
  const resolvedMode = mode ?? (onRemove ? 'composer' : 'message');
  const canInteract = resolvedMode === 'message' && Boolean(attachment.url);

  const handleCardClick = () => {
    if (!canInteract) {
      return;
    }
    if (onPreview) {
      onPreview(attachment);
      return;
    }
    if (hasPreviewProvider) {
      openPreview(toAttachmentPreviewItem(attachment));
      return;
    }
    triggerAttachmentDownload(attachment);
  };

  return (
    <div
      onClick={canInteract ? handleCardClick : undefined}
      className={cn(
        'group/file flex w-fit max-w-[280px] items-center gap-2.5 rounded-item border border-line bg-surface px-3 py-[9px] text-left text-ui text-ink transition-shadow hover:shadow-card',
        canInteract && 'cursor-pointer',
        className
      )}
    >
      <FileTypeBadge
        filename={attachment.name}
        mimeType={attachment.mimeType}
      />

      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-ink">
          {attachment.name}
        </div>
        <div className="text-[11.5px] text-ink-muted tabular-nums">
          {formatByteSize(attachment.size)}
        </div>
      </div>

      {resolvedMode === 'composer' && onRemove ? (
        <button
          type="button"
          aria-label={`移除附件 ${attachment.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(attachment.id);
          }}
          className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : (
        <button
          type="button"
          aria-label={`下载 ${attachment.name}`}
          disabled={!attachment.url}
          onClick={(event) => {
            event.stopPropagation();
            triggerAttachmentDownload(attachment);
          }}
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        >
          <Download className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
