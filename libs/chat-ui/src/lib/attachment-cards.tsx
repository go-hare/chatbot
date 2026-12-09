import {
  formatByteSize,
  type MessageAttachment,
} from '@chatbot/shared-domain';
import { cn } from '@chatbot/ui';
import { FileCode2, FileText, Image as ImageIcon, X } from 'lucide-react';

export interface AttachmentCardsProps {
  readonly attachments: readonly MessageAttachment[];
  readonly onRemove?: (id: string) => void;
  readonly inverted?: boolean;
  readonly className?: string;
}

function AttachmentIcon({ mimeType }: { readonly mimeType: string }) {
  if (mimeType.startsWith('image/')) {
    return <ImageIcon className="h-4 w-4 shrink-0" />;
  }
  if (mimeType.includes('json') || mimeType.includes('javascript') || mimeType.includes('typescript')) {
    return <FileCode2 className="h-4 w-4 shrink-0" />;
  }
  return <FileText className="h-4 w-4 shrink-0" />;
}

export function AttachmentCards({
  attachments,
  onRemove,
  inverted = false,
  className,
}: AttachmentCardsProps) {
  if (attachments.length === 0) {
    return null;
  }

  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {attachments.map((attachment) => {
        const isImage = attachment.mimeType.startsWith('image/');
        return (
          <div
            key={attachment.id}
            className={cn(
              'group/att flex max-w-[260px] items-center gap-2.5 rounded-2xl border px-3 py-2 text-[12px] transition-colors',
              inverted
                ? 'border-white/15 bg-white/10 text-white'
                : 'border-[#00000012] bg-[#f5f5f7]/90 text-[#000000db]'
            )}
          >
            {isImage && attachment.url ? (
              <img
                src={attachment.url}
                alt={attachment.name}
                className="h-9 w-9 shrink-0 rounded-lg object-cover"
              />
            ) : (
              <div
                className={cn(
                  'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl',
                  inverted
                    ? 'bg-white/15 text-white'
                    : 'bg-white text-[#00000099] shadow-[0_1px_2px_rgba(0,0,0,0.05)]'
                )}
              >
                <AttachmentIcon mimeType={attachment.mimeType} />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{attachment.name}</div>
              <div
                className={cn(
                  'text-[11px] tabular-nums',
                  inverted ? 'text-white/65' : 'text-[#00000066]'
                )}
              >
                {formatByteSize(attachment.size)}
              </div>
            </div>

            {onRemove ? (
              <button
                type="button"
                aria-label={`移除附件 ${attachment.name}`}
                onClick={() => onRemove(attachment.id)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#00000066] transition-colors hover:bg-black/[0.08] hover:text-[#000000db]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
