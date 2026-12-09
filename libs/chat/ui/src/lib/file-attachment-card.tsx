import {
  formatByteSize,
  type MessageAttachment,
} from '@chatbot/shared-util-domain';
import {
  FileTypeBadge,
  resolveFileTypeBadge,
  cn,
  type FileTypeBadgeSpec,
} from '@chatbot/shared-ui';
import { Download, X } from 'lucide-react';

export type FileExtensionBadge = Pick<FileTypeBadgeSpec, 'label' | 'color'>;

export function resolveFileExtensionBadge(filename: string): FileExtensionBadge {
  const { label, color } = resolveFileTypeBadge(filename);
  return { label, color };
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
  readonly className?: string;
}

export function FileAttachmentCard({
  attachment,
  mode,
  onRemove,
  className,
}: FileAttachmentCardProps) {
  const resolvedMode = mode ?? (onRemove ? 'composer' : 'message');
  const canDownload = resolvedMode === 'message' && Boolean(attachment.url);

  return (
    <div
      onClick={
        canDownload
          ? () => {
              triggerAttachmentDownload(attachment);
            }
          : undefined
      }
      className={cn(
        'group/file flex w-fit max-w-[280px] items-center gap-2.5 rounded-[12px] border border-[#00000014] bg-white px-3 py-[9px] text-left text-[13px] text-[#141414] transition-shadow hover:shadow-[0_6px_16px_#00000014]',
        canDownload && 'cursor-pointer',
        className
      )}
    >
      <FileTypeBadge
        filename={attachment.name}
        mimeType={attachment.mimeType}
      />

      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-[#141414]">
          {attachment.name}
        </div>
        <div className="text-[11.5px] text-[#6e6e73] tabular-nums">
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
          className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#6e6e73] transition-colors hover:bg-black/[0.06] hover:text-[#141414]"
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
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#6e6e73] transition-colors hover:bg-black/[0.06] hover:text-[#141414] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <Download className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
