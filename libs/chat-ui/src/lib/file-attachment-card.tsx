import {
  formatByteSize,
  type MessageAttachment,
} from '@chatbot/shared-domain';
import { cn } from '@chatbot/ui';
import { Download, X } from 'lucide-react';

const FALLBACK_BADGE_COLOR = '#6e6e73';

const FILE_EXTENSION_COLORS: Readonly<Record<string, string>> = {
  PDF: '#e5484d',
  MD: '#3b82f6',
  TXT: '#3b82f6',
  JSON: '#6d5bd0',
  TS: '#6d5bd0',
  TSX: '#6d5bd0',
  JS: '#6d5bd0',
  GO: '#6d5bd0',
  YAML: '#6d5bd0',
  YML: '#6d5bd0',
  CSV: '#16a34a',
  XLS: '#16a34a',
  XLSX: '#16a34a',
  ZIP: '#d97706',
  TAR: '#d97706',
  GZ: '#d97706',
  DOC: '#2563eb',
  DOCX: '#2563eb',
  PPT: '#ea580c',
  PPTX: '#ea580c',
};

export interface FileExtensionBadge {
  readonly label: string;
  readonly color: string;
}

export function resolveFileExtensionBadge(filename: string): FileExtensionBadge {
  const trimmed = filename.trim();
  const lastDot = trimmed.lastIndexOf('.');
  const rawExt =
    lastDot > 0 && lastDot < trimmed.length - 1
      ? trimmed.slice(lastDot + 1).toUpperCase()
      : '';
  const color = FILE_EXTENSION_COLORS[rawExt] ?? FALLBACK_BADGE_COLOR;
  const label = rawExt ? rawExt.slice(0, 4) : 'FILE';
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
  const badge = resolveFileExtensionBadge(attachment.name);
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
      <span
        data-file-ext-badge={badge.label}
        style={{ backgroundColor: badge.color }}
        className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] text-[10px] font-bold tracking-tight text-white uppercase select-none"
      >
        {badge.label}
      </span>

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
