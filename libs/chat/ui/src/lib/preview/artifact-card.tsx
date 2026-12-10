import { cn } from '@chatbot/shared-ui';
import { ChevronRight, FileCode2, Loader2 } from 'lucide-react';

export interface ArtifactCardProps {
  readonly title: string;
  readonly meta?: string;
  readonly kindLabel?: string;
  readonly generating?: boolean;
  readonly countLabel?: string;
  readonly active?: boolean;
  readonly onOpen?: () => void;
  readonly className?: string;
}

export function ArtifactCard({
  title,
  meta,
  kindLabel,
  generating = false,
  countLabel,
  active = false,
  onOpen,
  className,
}: ArtifactCardProps) {
  return (
    <button
      type="button"
      data-slot="artifact-card"
      data-active={active ? 'true' : 'false'}
      aria-pressed={active}
      onClick={onOpen}
      className={cn(
        'group/artifact flex w-full max-w-[360px] cursor-pointer items-center gap-3 rounded-card border px-3.5 py-2.5 text-left transition-all',
        active
          ? 'border-brand-violet bg-brand-violet-soft/45 shadow-card'
          : 'border-line bg-surface hover:border-line-strong hover:bg-surface-tint hover:shadow-card',
        className
      )}
    >
      <span
        className={cn(
          'flex h-9 w-9 shrink-0 items-center justify-center rounded-chip border transition-colors',
          active
            ? 'border-brand-violet/30 bg-brand-violet-soft text-brand-violet'
            : 'border-line-subtle bg-surface-muted text-ink-secondary group-hover/artifact:text-ink'
        )}
      >
        {generating ? (
          <Loader2 className="h-4 w-4 animate-spin text-brand-violet" />
        ) : (
          <FileCode2 className="h-4 w-4" />
        )}
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-ui font-medium text-ink">{title}</span>
          {kindLabel ? (
            <span className="shrink-0 rounded-full bg-surface-subtle px-1.5 py-0.5 text-2xs font-medium text-ink-secondary">
              {kindLabel}
            </span>
          ) : null}
          {countLabel ? (
            <span className="shrink-0 rounded-full bg-surface-muted px-1.5 py-0.5 font-mono text-2xs text-ink-muted tabular-nums">
              {countLabel}
            </span>
          ) : null}
        </span>

        {generating ? (
          <span
            data-slot="artifact-status"
            className="mt-0.5 block animate-pulse truncate text-ui-xs text-brand-violet"
          >
            {meta ?? '正在生成产物…'}
          </span>
        ) : meta ? (
          <span
            data-slot="artifact-status"
            className="mt-0.5 block truncate text-ui-xs text-ink-muted"
          >
            {meta}
          </span>
        ) : null}
      </span>

      <ChevronRight
        className={cn(
          'h-4 w-4 shrink-0 transition-transform',
          active
            ? 'translate-x-0.5 text-brand-violet'
            : 'text-ink-faint group-hover/artifact:translate-x-0.5 group-hover/artifact:text-ink-muted'
        )}
      />
    </button>
  );
}
