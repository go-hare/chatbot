import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { useKnowledgeStore } from '@chatbot/knowledge-data-access';
import {
  isSelfSender,
  KNOWLEDGE_GROUP_QUOTA_BYTES,
  KNOWLEDGE_MAX_FILE_BYTES,
  type ChatGroup,
  type KnowledgeFile,
  type PreviewItem,
  type Sender,
} from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { Upload, X } from 'lucide-react';
import { KnowledgeDeleteModal } from './knowledge-delete-modal';
import { KnowledgeEmptyState } from './knowledge-empty-state';
import { KnowledgeFileCard, KnowledgeFileRow } from './knowledge-file-row';
import {
  KnowledgeHeader,
  type KnowledgeLayoutMode,
} from './knowledge-header';

export { formatKnowledgeBytes } from './knowledge-header';

const EMPTY_KNOWLEDGE_FILES: readonly KnowledgeFile[] = [];
const KNOWLEDGE_LAYOUT_STORAGE_KEY = 'chatbot:knowledge-layout';

function readStoredKnowledgeLayout(): KnowledgeLayoutMode {
  if (typeof window === 'undefined') {
    return 'grid';
  }
  try {
    const stored = window.localStorage.getItem(KNOWLEDGE_LAYOUT_STORAGE_KEY);
    return stored === 'list' || stored === 'grid' ? stored : 'grid';
  } catch {
    return 'grid';
  }
}

export interface KnowledgeBaseViewProps {
  readonly group: ChatGroup;
  readonly files?: readonly KnowledgeFile[];
  readonly uploader?: Sender | null;
  readonly onUploadFiles?: (files: FileList | readonly File[]) => void;
  readonly onDeleteFile?: (fileId: string) => void | Promise<void>;
  readonly onPreviewFile?: (item: PreviewItem) => void;
}

export function KnowledgeBaseView({
  group,
  files: filesProp,
  uploader,
  onUploadFiles,
  onDeleteFile,
  onPreviewFile,
}: KnowledgeBaseViewProps) {
  const storeFiles = useKnowledgeStore(
    (s) => s.knowledgeFilesByGroup[group.id]
  );
  const storeUploadError = useKnowledgeStore(
    (s) => s.uploadErrorByGroup[group.id] ?? null
  );
  const storeUploadKnowledgeFiles = useKnowledgeStore(
    (s) => s.uploadKnowledgeFiles
  );
  const storeDeleteKnowledgeFile = useKnowledgeStore(
    (s) => s.deleteKnowledgeFile
  );
  const clearUploadError = useKnowledgeStore((s) => s.clearUploadError);

  const files = filesProp ?? storeFiles ?? EMPTY_KNOWLEDGE_FILES;
  const resolvedUploader = useMemo(
    () => uploader ?? group.members.find(isSelfSender) ?? null,
    [group.members, uploader]
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const [pendingDeleteFile, setPendingDeleteFile] =
    useState<KnowledgeFile | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [layoutMode, setLayoutMode] = useState<KnowledgeLayoutMode>(
    readStoredKnowledgeLayout
  );

  const handleChangeLayoutMode = useCallback((mode: KnowledgeLayoutMode) => {
    setLayoutMode(mode);
    try {
      window.localStorage.setItem(KNOWLEDGE_LAYOUT_STORAGE_KEY, mode);
    } catch {
      return;
    }
  }, []);

  useEffect(() => {
    setUploadNotice(null);
    setPendingDeleteFile(null);
  }, [group.id]);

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
        if (onUploadFiles) {
          onUploadFiles(accepted);
        } else {
          void storeUploadKnowledgeFiles(group.id, accepted, resolvedUploader);
        }
      }
    },
    [
      files,
      group.id,
      onUploadFiles,
      resolvedUploader,
      storeUploadKnowledgeFiles,
      totalBytes,
    ]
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

  const handleConfirmDelete = useCallback(async () => {
    if (!pendingDeleteFile) {
      return;
    }
    const targetFile = pendingDeleteFile;
    setUploadNotice(null);
    try {
      if (onDeleteFile) {
        await onDeleteFile(targetFile.id);
      } else {
        await storeDeleteKnowledgeFile(group.id, targetFile.id);
      }
      setPendingDeleteFile(null);
    } catch (err) {
      setPendingDeleteFile(null);
      setUploadNotice(
        err instanceof Error && err.message
          ? err.message
          : `删除「${targetFile.name}」失败，请稍后重试。`
      );
    }
  }, [group.id, onDeleteFile, pendingDeleteFile, storeDeleteKnowledgeFile]);

  const activeUploadNotice = uploadNotice ?? storeUploadError;

  return (
    <div
      data-kb-group={group.id}
      data-drag-over={isDragOver ? '' : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        'kb flex h-full min-h-0 flex-1 flex-col overflow-hidden transition-colors',
        isDragOver
          ? 'kb-over bg-brand-violet-soft ring-2 ring-brand-violet/45 ring-inset'
          : 'ui-page-gradient'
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

      {activeUploadNotice ? (
        <div className="flex-none px-6 pt-5">
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-item border border-status-warn/25 bg-status-warn-bg px-3.5 py-2 text-ui-sm text-status-warn-ink"
          >
            <span>{activeUploadNotice}</span>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => {
                setUploadNotice(null);
                clearUploadError(group.id);
              }}
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-status-warn-ink/80 hover:bg-status-warn/15 hover:text-status-warn-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : null}

      {files.length > 0 ? (
        <>
          <div className={cn('flex-none px-6', activeUploadNotice ? 'pt-3.5' : 'pt-5')}>
            <KnowledgeHeader
              fileCount={files.length}
              totalBytes={totalBytes}
              isNearLimit={isNearLimit}
              barWidthPercent={barWidthPercent}
              onUploadClick={openFilePicker}
              layoutMode={layoutMode}
              onChangeLayoutMode={handleChangeLayoutMode}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-7">
            {layoutMode === 'grid' ? (
              <div
                data-kb-layout="grid"
                className="kb-grid grid grid-cols-[repeat(auto-fill,minmax(196px,1fr))] gap-3"
              >
                {files.map((file) => (
                  <KnowledgeFileCard
                    key={file.id}
                    file={file}
                    onRequestDelete={setPendingDeleteFile}
                    onPreviewFile={onPreviewFile}
                  />
                ))}
              </div>
            ) : (
              <div
                data-kb-layout="list"
                className="kb-list -mx-2.5 divide-y divide-line"
              >
                {files.map((file) => (
                  <KnowledgeFileRow
                    key={file.id}
                    file={file}
                    onRequestDelete={setPendingDeleteFile}
                    onPreviewFile={onPreviewFile}
                  />
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={openFilePicker}
              className={cn(
                'kb-drop mt-4 flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-control border-[1.5px] border-dashed px-3 py-2 text-ui transition-colors',
                isDragOver
                  ? 'border-brand-violet bg-brand-violet-soft text-brand-violet'
                  : 'border-line-strong text-ink-muted hover:border-ink-faint hover:text-ink-strong'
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
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-7">
          <KnowledgeEmptyState
            isDragOver={isDragOver}
            onUploadClick={openFilePicker}
          />
        </div>
      )}

      <KnowledgeDeleteModal
        file={pendingDeleteFile}
        onClose={() => setPendingDeleteFile(null)}
        onConfirmDelete={() => void handleConfirmDelete()}
      />
    </div>
  );
}
