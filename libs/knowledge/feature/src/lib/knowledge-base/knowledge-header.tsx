import { KNOWLEDGE_GROUP_QUOTA_BYTES } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { LayoutGrid, List, Upload } from 'lucide-react';

export type KnowledgeLayoutMode = 'grid' | 'list';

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
  readonly layoutMode?: KnowledgeLayoutMode;
  readonly onChangeLayoutMode?: (mode: KnowledgeLayoutMode) => void;
}

export function KnowledgeHeader({
  fileCount,
  totalBytes,
  isNearLimit,
  barWidthPercent,
  onUploadClick,
  layoutMode = 'grid',
  onChangeLayoutMode,
}: KnowledgeHeaderProps) {
  return (
    <div className="kb-head mb-3.5 flex items-center gap-4">
      <div className="kb-count mr-auto text-ui-lg font-semibold text-ink">
        {fileCount} 个文件
      </div>

      <div
        className={cn(
          'kb-used flex flex-col items-end gap-1.5 text-ui-sm tabular-nums',
          isNearLimit ? 'text-status-warn-ink' : 'text-ink-muted'
        )}
      >
        <div>
          已用{' '}
          <b
            className={cn(
              'font-semibold',
              isNearLimit ? 'text-status-warn-ink' : 'text-ink'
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
          className="kb-bar h-[4px] w-[132px] overflow-hidden rounded-full bg-line"
        >
          <div
            className={cn(
              'h-full rounded-full transition-[width] duration-200',
              isNearLimit ? 'bg-status-warn' : 'bg-surface-inverse'
            )}
            style={{ width: `${barWidthPercent}%` }}
          />
        </div>
      </div>

      {onChangeLayoutMode ? (
        <div
          role="group"
          aria-label="知识库视图模式"
          className="inline-flex shrink-0 items-center rounded-full border border-line bg-surface-muted p-0.5"
        >
          <button
            type="button"
            aria-label="平铺视图"
            aria-pressed={layoutMode === 'grid'}
            title="平铺视图"
            onClick={() => onChangeLayoutMode('grid')}
            className={cn(
              'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors',
              layoutMode === 'grid'
                ? 'bg-surface text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="列表视图"
            aria-pressed={layoutMode === 'list'}
            title="列表视图"
            onClick={() => onChangeLayoutMode('list')}
            className={cn(
              'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors',
              layoutMode === 'list'
                ? 'bg-surface text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            <List className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <button
        type="button"
        onClick={onUploadClick}
        className="kb-up ui-btn-primary inline-flex h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-4 text-ui-base font-semibold"
      >
        <Upload className="h-4 w-4" />
        <span>上传文件</span>
      </button>
    </div>
  );
}
