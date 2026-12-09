import {
  useCallback,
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
  type Sender,
} from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { Upload, X } from 'lucide-react';
import { KnowledgeDeleteModal } from './knowledge-delete-modal';
import { KnowledgeEmptyState } from './knowledge-empty-state';
import { KnowledgeFileRow } from './knowledge-file-row';
import { KnowledgeHeader } from './knowledge-header';

export { formatKnowledgeBytes } from './knowledge-header';

const EMPTY_KNOWLEDGE_FILES: readonly KnowledgeFile[] = [];

export interface KnowledgeBaseViewProps {
  readonly group: ChatGroup;
  readonly files?: readonly KnowledgeFile[];
  readonly uploader?: Sender | null;
  readonly onUploadFiles?: (files: FileList | readonly File[]) => void;
  readonly onDeleteFile?: (fileId: string) => void;
}

export function KnowledgeBaseView({
  group,
  files: filesProp,
  uploader,
  onUploadFiles,
  onDeleteFile,
}: KnowledgeBaseViewProps) {
  const storeFiles = useKnowledgeStore(
    (s) => s.knowledgeFilesByGroup[group.id]
  );
  const storeUploadKnowledgeFiles = useKnowledgeStore(
    (s) => s.uploadKnowledgeFiles
  );
  const storeDeleteKnowledgeFile = useKnowledgeStore(
    (s) => s.deleteKnowledgeFile
  );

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
          storeUploadKnowledgeFiles(group.id, accepted, resolvedUploader);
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

  const handleConfirmDelete = useCallback(() => {
    if (!pendingDeleteFile) {
      return;
    }
    if (onDeleteFile) {
      onDeleteFile(pendingDeleteFile.id);
    } else {
      storeDeleteKnowledgeFile(group.id, pendingDeleteFile.id);
    }
    setPendingDeleteFile(null);
  }, [group.id, onDeleteFile, pendingDeleteFile, storeDeleteKnowledgeFile]);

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
          <KnowledgeHeader
            fileCount={files.length}
            totalBytes={totalBytes}
            isNearLimit={isNearLimit}
            barWidthPercent={barWidthPercent}
            onUploadClick={openFilePicker}
          />

          <div className="kb-list -mx-2.5 divide-y divide-[#00000012]">
            {files.map((file) => (
              <KnowledgeFileRow
                key={file.id}
                file={file}
                onRequestDelete={setPendingDeleteFile}
              />
            ))}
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
        <KnowledgeEmptyState
          isDragOver={isDragOver}
          onUploadClick={openFilePicker}
        />
      )}

      <KnowledgeDeleteModal
        file={pendingDeleteFile}
        onClose={() => setPendingDeleteFile(null)}
        onConfirmDelete={handleConfirmDelete}
      />
    </div>
  );
}
