import type { KnowledgeFile } from '@chatbot/shared-util-domain';
import { AgentAvatar, AppDropdown, FileTypeBadge } from '@chatbot/shared-ui';
import { Download, MoreHorizontal, Trash2 } from 'lucide-react';
import { formatKnowledgeBytes } from './knowledge-header';

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const now = new Date();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isSameDay) {
    return `${hh}:${mm}`;
  }

  const month = date.getMonth() + 1;
  const day = date.getDate();
  if (date.getFullYear() === now.getFullYear()) {
    return `${month}月${day}日 ${hh}:${mm}`;
  }

  return `${date.getFullYear()}/${month}/${day}`;
}

function triggerFileDownload(file: KnowledgeFile): void {
  if (typeof document === 'undefined') {
    return;
  }

  const anchor = document.createElement('a');
  let ephemeralUrl: string | null = null;

  if (file.url) {
    anchor.href = file.url;
  } else if (
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    ephemeralUrl = URL.createObjectURL(
      new Blob([file.name], {
        type: file.mimeType || 'application/octet-stream',
      })
    );
    anchor.href = ephemeralUrl;
  } else {
    return;
  }

  anchor.download = file.name;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  if (ephemeralUrl && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(ephemeralUrl);
  }
}

export interface KnowledgeFileRowProps {
  readonly file: KnowledgeFile;
  readonly onRequestDelete: (file: KnowledgeFile) => void;
}

export function KnowledgeFileRow({
  file,
  onRequestDelete,
}: KnowledgeFileRowProps) {
  const shortTime = formatShortTime(file.uploadedAt);

  return (
    <div className="kb-row group flex items-center rounded-[14px] pr-2 transition-colors hover:bg-[#00000009]">
      <a
        href={file.url || '#'}
        download={file.name}
        onClick={(event) => {
          if (!file.url) {
            event.preventDefault();
            triggerFileDownload(file);
          }
        }}
        className="kb-open flex min-w-0 flex-1 items-center gap-3 px-2.5 py-2.5 text-left"
      >
        <FileTypeBadge
          filename={file.name}
          mimeType={file.mimeType}
          variant="soft"
        />

        <div className="kb-meta min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold text-[#141414]">
            {file.name}
          </div>
          <div className="kb-by mt-0.5 flex items-center gap-1.5 text-[12px] text-[#6e6e73]">
            <AgentAvatar
              sender={file.uploadedBy}
              size="xs"
              showStatusDot={false}
              className="[&>*]:!h-4 [&>*]:!w-4 [&>*]:!text-[9px]"
            />
            <span className="truncate">
              {file.uploadedBy.name}
              {shortTime ? ` · ${shortTime}` : ''}
            </span>
          </div>
        </div>

        <span className="kb-size shrink-0 text-[12.5px] text-[#6e6e73] tabular-nums">
          {formatKnowledgeBytes(file.bytes)}
        </span>

        <span
          aria-hidden="true"
          className="kb-dl ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#6e6e73] opacity-0 transition-opacity group-hover:opacity-100"
        >
          <Download className="h-3.5 w-3.5" />
        </span>
      </a>

      <AppDropdown
        ariaLabel={`更多操作 ${file.name}`}
        triggerClassName="kb-more flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#6e6e73] transition-colors hover:bg-black/[0.06] hover:text-[#141414]"
        trigger={<MoreHorizontal className="h-4 w-4" />}
        items={[
          {
            id: 'download',
            label: '下载',
            icon: <Download className="h-3.5 w-3.5" />,
            onAction: () => triggerFileDownload(file),
          },
          {
            id: 'delete',
            label: '删除',
            icon: <Trash2 className="h-3.5 w-3.5" />,
            destructive: true,
            onAction: () => onRequestDelete(file),
          },
        ]}
      />
    </div>
  );
}
