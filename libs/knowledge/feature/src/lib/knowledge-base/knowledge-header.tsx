import { KNOWLEDGE_GROUP_QUOTA_BYTES } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { Upload } from 'lucide-react';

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

export interface KnowledgeHeaderProps {
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly isNearLimit: boolean;
  readonly barWidthPercent: number;
  readonly onUploadClick: () => void;
}

export function KnowledgeHeader({
  fileCount,
  totalBytes,
  isNearLimit,
  barWidthPercent,
  onUploadClick,
}: KnowledgeHeaderProps) {
  return (
    <div className="kb-head mb-3.5 flex items-center gap-4">
      <div className="kb-count mr-auto text-[15px] font-semibold text-[#141414]">
        {fileCount} 个文件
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
        onClick={onUploadClick}
        className="kb-up inline-flex h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[#141414] px-4 text-[14px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
      >
        <Upload className="h-4 w-4" />
        <span>上传文件</span>
      </button>
    </div>
  );
}
