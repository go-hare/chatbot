import { useMemo, useState } from 'react';
import type { PreviewItem } from '@chatbot/shared-util-domain';
import { AgentAvatar, CHATBOT_TOKENS, cn } from '@chatbot/shared-ui';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bot,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  SubagentStepTimeline,
  resolveSubagentFinalReport,
  summarizeSubagentSteps,
} from '../message/subagent-card';
import { FileTree, extractTouchedFilesFromParts } from './file-tree';
import { buildLocalFilePreviewItem } from './local-file-preview';
import { useHasPreviewProvider, usePreview } from './preview-context';
import { StandaloneMarkdown } from './standalone-markdown';

const PROMPT_COLLAPSE_THRESHOLD = 240;

export type SubagentPreviewItem = Extract<
  PreviewItem,
  { readonly kind: 'subagent' }
>;

export interface SubagentPreviewPanelProps {
  readonly item: SubagentPreviewItem;
  readonly className?: string;
}

export function SubagentPreviewPanel({
  item,
  className,
}: SubagentPreviewPanelProps) {
  const hasPreviewProvider = useHasPreviewProvider();
  const { openPreview } = usePreview();
  const [promptToggle, setPromptToggle] = useState<{
    readonly itemId: string;
    readonly expanded: boolean;
  } | null>(null);

  const promptText = item.prompt?.trim() ?? '';
  const defaultPromptExpanded = promptText.length <= PROMPT_COLLAPSE_THRESHOLD;
  const promptExpanded =
    promptToggle && promptToggle.itemId === item.id
      ? promptToggle.expanded
      : defaultPromptExpanded;

  const stepsSummary = useMemo(
    () => summarizeSubagentSteps(item.steps),
    [item.steps]
  );

  const touchedFiles = useMemo(
    () => extractTouchedFilesFromParts(item.steps),
    [item.steps]
  );

  const resultText = useMemo(
    () => resolveSubagentFinalReport(item.steps, item.result),
    [item.steps, item.result]
  );
  const isRunning = item.status === 'running';
  const isError = item.status === 'error';

  return (
    <div
      data-slot="subagent-preview-panel"
      data-subagent-status={item.status}
      className={cn(
        'ui-page-gradient h-full space-y-4 overflow-y-auto p-4 text-ui-sm text-ink',
        className
      )}
    >
      {/* Status & metadata header */}
      <section
        data-slot="subagent-preview-header"
        className="ui-banner-gradient space-y-2.5 rounded-item border border-line p-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-chip bg-brand-violet-soft px-2 py-0.5 text-2xs font-medium text-brand-violet">
            {item.agent ? (
              <AgentAvatar
                sender={item.agent}
                size="2xs"
                showStatusDot={false}
                data-testid="subagent-parent-avatar"
              />
            ) : (
              <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{item.role}</span>
          </span>

          {item.model ? (
            <span className="inline-flex items-center rounded-chip bg-surface-muted px-2 py-0.5 font-mono text-2xs text-ink-secondary">
              {item.model}
            </span>
          ) : null}

          {isRunning ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-2xs font-medium text-ink-muted">
              <Loader2
                className="h-3 w-3 animate-spin text-brand-violet"
                aria-hidden="true"
              />
              <span>执行中</span>
            </span>
          ) : isError ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-2xs font-medium text-danger">
              <XCircle className="h-3 w-3" aria-hidden="true" />
              <span>失败</span>
            </span>
          ) : (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-status-online-bg px-2 py-0.5 text-2xs font-medium text-status-online-ink">
              <CheckCircle2
                className="h-3 w-3 text-status-online"
                aria-hidden="true"
              />
              <span>已完成</span>
            </span>
          )}
        </div>

        {stepsSummary.categories.length > 0 ? (
          <div
            data-slot="subagent-category-pills"
            className="flex flex-wrap items-center gap-1.5"
          >
            {stepsSummary.categories.map((cat) => (
              <span
                key={cat.label}
                className="inline-flex items-center rounded-chip bg-surface px-2 py-0.5 font-mono text-2xs text-ink-secondary ring-1 ring-line-subtle"
              >
                {cat.label} ×{cat.count}
              </span>
            ))}
          </div>
        ) : null}
      </section>

      {/* Collapsible Prompt section */}
      {promptText ? (
        <section
          data-slot="subagent-preview-prompt"
          className="overflow-hidden rounded-item border border-line bg-surface/90 backdrop-blur-sm"
        >
          <button
            type="button"
            aria-expanded={promptExpanded}
            onClick={() =>
              setPromptToggle({
                itemId: item.id,
                expanded: !promptExpanded,
              })
            }
            className="flex w-full cursor-pointer items-center gap-2 bg-surface-muted/60 px-3 py-2 text-left text-ui-xs font-medium text-ink transition-colors hover:bg-surface-muted"
          >
            <Terminal
              className="h-3.5 w-3.5 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <span>任务指令</span>
            <ChevronRight
              className={cn(
                'ml-auto h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-200',
                promptExpanded && 'rotate-90'
              )}
            />
          </button>

          <AnimatePresence initial={false}>
            {promptExpanded ? (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: CHATBOT_TOKENS.easing }}
                className="overflow-hidden"
              >
                <div className="border-t border-line-subtle bg-surface-tint px-3 py-2.5 text-ui-xs leading-relaxed whitespace-pre-wrap text-ink-secondary">
                  {promptText}
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </section>
      ) : null}

      {/* Full vertical tool timeline */}
      <section
        data-slot="subagent-preview-timeline"
        className="overflow-hidden rounded-item border border-line bg-surface/90 backdrop-blur-sm"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line-subtle bg-surface-muted/60 px-3 py-2">
          <h3 className="text-ui-xs font-semibold text-ink">执行时间线</h3>
          <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-2xs font-medium text-ink-secondary tabular-nums">
            {stepsSummary.totalSteps} 步
          </span>
        </div>
        <div className="bg-surface-tint px-3 py-2.5">
          <SubagentStepTimeline
            steps={item.steps}
            compact={false}
            isRunning={isRunning}
          />
        </div>
      </section>

      {/* Touched FileTree (only when subagent modified files) */}
      {touchedFiles.length > 0 ? (
        <section data-slot="subagent-preview-files">
          <FileTree
            files={touchedFiles}
            title="文件变更"
            onSelectFile={
              hasPreviewProvider
                ? (file) =>
                    openPreview(buildLocalFilePreviewItem(file.path), {
                      preview: false,
                    })
                : undefined
            }
          />
        </section>
      ) : null}

      {/* Final report */}
      <section
        data-slot="subagent-preview-report"
        className="overflow-hidden rounded-item border border-line bg-surface/90 backdrop-blur-sm"
      >
        <div className="border-b border-line-subtle bg-surface-muted/60 px-3 py-2">
          <h3 className="text-ui-xs font-semibold text-ink">最终汇报</h3>
        </div>
        <div className="p-3.5">
          {resultText ? (
            <StandaloneMarkdown content={resultText} />
          ) : isRunning ? (
            <div className="flex items-center gap-2 py-2 text-ui-xs text-ink-muted">
              <Loader2
                className="h-3.5 w-3.5 animate-spin text-brand-violet"
                aria-hidden="true"
              />
              <span>子代理正在执行中，完成后将在此展示最终汇报…</span>
            </div>
          ) : isError ? (
            <p className="text-ui-xs text-danger">
              子代理执行失败，未返回汇报内容。
            </p>
          ) : (
            <p className="text-ui-xs text-ink-subtle">暂无汇报内容</p>
          )}
        </div>
      </section>
    </div>
  );
}
