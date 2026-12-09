import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  KNOWLEDGE_GROUP_QUOTA_BYTES,
  KNOWLEDGE_MAX_FILE_BYTES,
  type ChatGroup,
  type KnowledgeFile,
} from '@chatbot/shared-domain';
import { AgentAvatar, AppDropdown, AppModal, cn } from '@chatbot/ui';
import { Download, MoreHorizontal, Trash2, Upload, X } from 'lucide-react';

interface FileBadgeSpec {
  readonly label: string;
  readonly className: string;
}

const FILE_BADGE_REGISTRY: Readonly<Record<string, FileBadgeSpec>> = {
  pdf: {
    label: 'PDF',
    className: 'bg-[#ffeef0] text-[#d6336c]',
  },
  md: {
    label: 'MD',
    className: 'bg-[#eef0ff] text-[#4c5fd5]',
  },
  markdown: {
    label: 'MD',
    className: 'bg-[#eef0ff] text-[#4c5fd5]',
  },
  json: {
    label: 'JSON',
    className: 'bg-[#e8f4ff] text-[#0c7cd5]',
  },
  csv: {
    label: 'CSV',
    className: 'bg-[#e7f8ef] text-[#0f8a5f]',
  },
  xls: {
    label: 'XLS',
    className: 'bg-[#e7f8ef] text-[#0f8a5f]',
  },
  xlsx: {
    label: 'XLS',
    className: 'bg-[#e7f8ef] text-[#0f8a5f]',
  },
  png: {
    label: 'IMG',
    className: 'bg-[#fcebf5] text-[#c2257c]',
  },
  jpg: {
    label: 'IMG',
    className: 'bg-[#fcebf5] text-[#c2257c]',
  },
  jpeg: {
    label: 'IMG',
    className: 'bg-[#fcebf5] text-[#c2257c]',
  },
  webp: {
    label: 'IMG',
    className: 'bg-[#fcebf5] text-[#c2257c]',
  },
  gif: {
    label: 'IMG',
    className: 'bg-[#fcebf5] text-[#c2257c]',
  },
  svg: {
    label: 'IMG',
    className: 'bg-[#fcebf5] text-[#c2257c]',
  },
};

const DEFAULT_BADGE_CLASS = 'bg-[#f1f2f5] text-[#525660]';

function resolveFileBadge(file: KnowledgeFile): FileBadgeSpec {
  const ext = file.name.includes('.')
    ? file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
    : '';

  const mapped = FILE_BADGE_REGISTRY[ext];
  if (mapped) {
    return mapped;
  }

  if (file.mimeType.startsWith('image/')) {
    return FILE_BADGE_REGISTRY.png;
  }

  const fallbackLabel = ext ? ext.slice(0, 4).toUpperCase() : 'FILE';
  return {
    label: fallbackLabel,
    className: DEFAULT_BADGE_CLASS,
  };
}

export function formatKnowledgeBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  }
  const mb = bytes / (1024 * 1024);
  if (mb < 10) {
    return `${mb.toFixed(2).replace(/\.?0+$/, '')} MB`;
  }
  return `${mb.toFixed(1).replace(/\.0$/, '')} MB`;
}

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
      new Blob([file.name], { type: file.mimeType || 'application/octet-stream' })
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

function EmptyKnowledgeIllustration() {
  return (
    <svg
      width="120"
      height="96"
      viewBox="0 0 120 96"
      fill="none"
      aria-hidden="true"
      className="h-[96px] w-[120px] shrink-0 select-none"
    >
      <defs>
        <linearGradient
          id="kb-peach"
          x1="14"
          y1="18"
          x2="58"
          y2="78"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#FFE9DF" />
          <stop offset="1" stopColor="#FFD9C8" />
        </linearGradient>
        <linearGradient
          id="kb-sky"
          x1="62"
          y1="14"
          x2="108"
          y2="78"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#E6F2FF" />
          <stop offset="1" stopColor="#D4E8FF" />
        </linearGradient>
        <linearGradient
          id="kb-lavender"
          x1="34"
          y1="10"
          x2="86"
          y2="84"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#F5EEFF" />
          <stop offset="1" stopColor="#E8DEFF" />
        </linearGradient>
      </defs>

      <ellipse cx="60" cy="84" rx="40" ry="6" fill="#000000" fillOpacity="0.05" />

      <g transform="rotate(-11 36 52)">
        <rect
          x="16"
          y="22"
          width="42"
          height="54"
          rx="10"
          fill="url(#kb-peach)"
          stroke="#FFFFFF"
          strokeWidth="2"
        />
        <rect
          x="24"
          y="34"
          width="22"
          height="4"
          rx="2"
          fill="#E99A7A"
          fillOpacity="0.65"
        />
        <rect
          x="24"
          y="43"
          width="26"
          height="3.5"
          rx="1.75"
          fill="#E99A7A"
          fillOpacity="0.4"
        />
        <rect
          x="24"
          y="51"
          width="18"
          height="3.5"
          rx="1.75"
          fill="#E99A7A"
          fillOpacity="0.4"
        />
      </g>

      <g transform="rotate(10 84 50)">
        <rect
          x="62"
          y="20"
          width="42"
          height="54"
          rx="10"
          fill="url(#kb-sky)"
          stroke="#FFFFFF"
          strokeWidth="2"
        />
        <rect
          x="70"
          y="32"
          width="20"
          height="4"
          rx="2"
          fill="#7AAAE8"
          fillOpacity="0.65"
        />
        <rect
          x="70"
          y="41"
          width="26"
          height="3.5"
          rx="1.75"
          fill="#7AAAE8"
          fillOpacity="0.4"
        />
        <rect
          x="70"
          y="49"
          width="22"
          height="3.5"
          rx="1.75"
          fill="#7AAAE8"
          fillOpacity="0.4"
        />
      </g>

      <g>
        <rect
          x="36"
          y="14"
          width="48"
          height="64"
          rx="12"
          fill="url(#kb-lavender)"
          stroke="#FFFFFF"
          strokeWidth="2.5"
        />
        <rect
          x="45"
          y="25"
          width="18"
          height="14"
          rx="4"
          fill="#FFFFFF"
          fillOpacity="0.88"
        />
        <path
          d="M50 32.5L53 35.5L58.5 29.5"
          stroke="#7C6CF0"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect
          x="45"
          y="46"
          width="30"
          height="4.5"
          rx="2.25"
          fill="#8E7CE8"
          fillOpacity="0.55"
        />
        <rect
          x="45"
          y="55"
          width="24"
          height="3.5"
          rx="1.75"
          fill="#8E7CE8"
          fillOpacity="0.35"
        />
        <rect
          x="45"
          y="63"
          width="16"
          height="3.5"
          rx="1.75"
          fill="#8E7CE8"
          fillOpacity="0.35"
        />
      </g>
    </svg>
  );
}

export interface KnowledgeBaseViewProps {
  readonly group: ChatGroup;
  readonly files: readonly KnowledgeFile[];
  readonly onUploadFiles: (files: FileList | readonly File[]) => void;
  readonly onDeleteFile: (fileId: string) => void;
}

export function KnowledgeBaseView({
  group,
  files,
  onUploadFiles,
  onDeleteFile,
}: KnowledgeBaseViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const [pendingDeleteFile, setPendingDeleteFile] =
    useState<KnowledgeFile | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  const totalBytes = useMemo(
    () => files.reduce((sum, file) => sum + file.bytes, 0),
    [files]
  );

  const usageRatio = Math.min(1, totalBytes / KNOWLEDGE_GROUP_QUOTA_BYTES);
  const isNearLimit = usageRatio >= 0.9;
  const barWidthPercent =
    totalBytes === 0 ? 0 : Math.max(2, Math.round(usageRatio * 100));

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleIncomingFiles = useCallback(
    (incomingList: FileList | readonly File[]) => {
      const incoming = Array.from(incomingList);
      if (incoming.length === 0) {
        return;
      }

      const oversized = incoming.filter(
        (file) => file.size > KNOWLEDGE_MAX_FILE_BYTES
      );
      const candidates = incoming.filter(
        (file) => file.size <= KNOWLEDGE_MAX_FILE_BYTES
      );

      let projectedTotal = totalBytes;
      const accepted: File[] = [];
      let quotaExceeded = false;

      for (const file of candidates) {
        const existing = files.find((item) => item.name === file.name);
        const delta = file.size - (existing?.bytes ?? 0);
        if (projectedTotal + delta > KNOWLEDGE_GROUP_QUOTA_BYTES) {
          quotaExceeded = true;
          continue;
        }
        projectedTotal += delta;
        accepted.push(file);
      }

      if (oversized.length > 0) {
        setUploadNotice(
          `「${oversized[0].name}」超过单文件 10 MB 上限，已跳过。`
        );
      } else if (quotaExceeded) {
        setUploadNotice('群知识库空间已达 50 MB 上限，部分文件未能上传。');
      } else {
        setUploadNotice(null);
      }

      if (accepted.length > 0) {
        onUploadFiles(accepted);
      }
    },
    [files, onUploadFiles, totalBytes]
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (event.target.files && event.target.files.length > 0) {
        handleIncomingFiles(event.target.files);
      }
      event.target.value = '';
    },
    [handleIncomingFiles]
  );

  const handleDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  }, []);

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current -= 1;
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragOver(false);
      if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
        handleIncomingFiles(event.dataTransfer.files);
      }
    },
    [handleIncomingFiles]
  );

  const handleConfirmDelete = useCallback(() => {
    if (!pendingDeleteFile) {
      return;
    }
    onDeleteFile(pendingDeleteFile.id);
    setPendingDeleteFile(null);
  }, [onDeleteFile, pendingDeleteFile]);

  return (
    <div
      data-kb-group={group.id}
      data-drag-over={isDragOver ? '' : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        'kb flex min-h-0 flex-1 flex-col overflow-y-auto bg-white px-6 pt-5 pb-7 transition-colors',
        isDragOver && 'kb-over bg-[#f6f4ff] ring-2 ring-[#7c6cf0]/45 ring-inset'
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        aria-label="上传知识库文件"
        onChange={handleFileInputChange}
        className="hidden"
      />

      {uploadNotice ? (
        <div
          role="alert"
          className="mb-3.5 flex items-center justify-between gap-3 rounded-[12px] border border-[#e8890c]/25 bg-[#fff8ed] px-3.5 py-2 text-[12.5px] text-[#b26a00]"
        >
          <span>{uploadNotice}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setUploadNotice(null)}
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#b26a00]/80 hover:bg-[#e8890c]/15 hover:text-[#b26a00]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {files.length > 0 ? (
        <div className="flex flex-col">
          <div className="kb-head mb-3.5 flex items-center gap-4">
            <div className="kb-count mr-auto text-[15px] font-semibold text-[#141414]">
              {files.length} 个文件
            </div>

            <div
              className={cn(
                'kb-used flex flex-col items-end gap-1.5 text-[12.5px] tabular-nums',
                isNearLimit ? 'text-[#b26a00]' : 'text-[#6e6e73]'
              )}
            >
              <div>
                已用{' '}
                <b
                  className={cn(
                    'font-semibold',
                    isNearLimit ? 'text-[#b26a00]' : 'text-[#141414]'
                  )}
                >
                  {formatKnowledgeBytes(totalBytes)}
                </b>{' '}
                / 50 MB
              </div>
              <div
                role="progressbar"
                aria-label="知识库已用空间"
                aria-valuemin={0}
                aria-valuemax={KNOWLEDGE_GROUP_QUOTA_BYTES}
                aria-valuenow={totalBytes}
                className="kb-bar h-[4px] w-[132px] overflow-hidden rounded-full bg-[#00000014]"
              >
                <div
                  className={cn(
                    'h-full rounded-full transition-[width] duration-200',
                    isNearLimit ? 'bg-[#e8890c]' : 'bg-[#141414]'
                  )}
                  style={{ width: `${barWidthPercent}%` }}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={openFilePicker}
              className="kb-up inline-flex h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[#141414] px-4 text-[14px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
            >
              <Upload className="h-4 w-4" />
              <span>上传文件</span>
            </button>
          </div>

          <div className="kb-list -mx-2.5 divide-y divide-[#00000012]">
            {files.map((file) => {
              const badge = resolveFileBadge(file);
              const shortTime = formatShortTime(file.uploadedAt);

              return (
                <div
                  key={file.id}
                  className="kb-row group flex items-center rounded-[14px] pr-2 transition-colors hover:bg-[#00000009]"
                >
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
                    <span
                      className={cn(
                        'flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] font-mono text-[10px] font-bold tracking-tight',
                        badge.className
                      )}
                    >
                      {badge.label}
                    </span>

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
                        onAction: () => setPendingDeleteFile(file),
                      },
                    ]}
                  />
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={openFilePicker}
            className={cn(
              'kb-drop mt-3 flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-[14px] border-[1.5px] border-dashed px-3 py-2 text-[13px] transition-colors',
              isDragOver
                ? 'border-[#7c6cf0] bg-[#f6f4ff] text-[#5847d6]'
                : 'border-[#00000029] text-[#6e6e73] hover:border-[#00000047] hover:text-[#3a3a3f]'
            )}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>
              {isDragOver
                ? '松开即可上传到群知识库'
                : '拖拽文件到这里，或点击上传（单文件上限 10 MB）'}
            </span>
          </button>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center px-4 py-8">
          <div
            className={cn(
              'kb-empty flex w-full max-w-[420px] flex-col items-center rounded-[24px] border-[1.5px] px-4 py-6 text-center transition-colors',
              isDragOver
                ? 'border-dashed border-[#7c6cf0] bg-[#f6f4ff]'
                : 'border-transparent'
            )}
          >
            <EmptyKnowledgeIllustration />
            <h2 className="kb-empty-t mt-3 text-[20px] font-semibold tracking-[-0.015em] text-[#141414]">
              这里还没有资料
            </h2>
            <p className="kb-empty-p mt-1.5 text-[14.5px] leading-[1.5] text-[#5f5f64]">
              把文档、规范或素材放进群知识库，群里的 Agent 随时都能直接读取参考。
            </p>
            <button
              type="button"
              onClick={openFilePicker}
              className="kb-empty-go mt-[18px] inline-flex h-[42px] cursor-pointer items-center gap-2 rounded-full bg-[#141414] px-5 text-[15px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
            >
              <Upload className="h-4 w-4" />
              <span>上传文件</span>
            </button>
          </div>
        </div>
      )}

      <AppModal
        isOpen={pendingDeleteFile !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setPendingDeleteFile(null);
          }
        }}
        title="删除文件"
        size="sm"
        className="kb-del max-w-[380px]"
        footer={
          <>
            <button
              type="button"
              onClick={() => setPendingDeleteFile(null)}
              className="cursor-pointer rounded-full bg-[#f3f4f6] px-4 py-1.5 text-[13.5px] font-medium text-[#141414] transition-colors hover:bg-[#e9ebef]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirmDelete}
              className="cursor-pointer rounded-full bg-[#d92d20] px-4 py-1.5 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#b42318]"
            >
              删除
            </button>
          </>
        }
      >
        <p className="text-[14px] leading-relaxed text-[#5f5f64]">
          确定删除「
          <span className="font-semibold text-[#141414]">
            {pendingDeleteFile?.name}
          </span>
          」吗？删除后群里的 Agent 将无法再读取这份资料。
        </p>
      </AppModal>
    </div>
  );
}
