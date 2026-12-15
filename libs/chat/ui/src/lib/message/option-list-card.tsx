import { useMemo, useRef, useState } from 'react';
import {
  useAuiState,
  type ToolCallMessagePartProps,
} from '@assistant-ui/react';
import type { ChatMessage } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import {
  Check,
  CheckCircle2,
  ListChecks,
  Loader2,
  Lock,
} from 'lucide-react';
import { parseMessageCustomMetadata } from '../message-metadata';
import { ToolCallCard } from '../tool-call-card';
import { useChatMessageContext } from './message-context';

const OPTION_LIST_TOOL_NAMES: ReadonlySet<string> = new Set([
  'chatbot_ask_options',
  'option_list',
  'ask_options',
  'ask_user_question',
  'ask_question',
]);

function normalizeToolSegment(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toLowerCase();
}

export function isOptionListToolName(toolName?: string): boolean {
  const trimmed = typeof toolName === 'string' ? toolName.trim() : '';
  if (!trimmed) {
    return false;
  }
  const normalizedFull = normalizeToolSegment(trimmed);
  if (OPTION_LIST_TOOL_NAMES.has(normalizedFull)) {
    return true;
  }
  const segments = trimmed.split(/(?:__|[:./])/).filter(Boolean);
  const lastSegment = segments[segments.length - 1];
  return lastSegment
    ? OPTION_LIST_TOOL_NAMES.has(normalizeToolSegment(lastSegment))
    : false;
}

export interface OptionListOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

export interface OptionListQuestion {
  readonly id: string;
  readonly question: string;
  readonly selectionMode: 'single' | 'multi';
  readonly allowCustom: boolean;
  readonly minSelections: number;
  readonly maxSelections?: number;
  readonly options: readonly OptionListOption[];
}

export interface OptionListSchema {
  readonly questions: readonly OptionListQuestion[];
}

export interface OptionQuestionAnswer {
  readonly questionId: string;
  readonly selectedIds: readonly string[];
  readonly customText: string;
}

export interface OptionListReceipt {
  readonly replyText: string;
  readonly matchedOptionLabels: readonly string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseArgsObject(
  args: unknown,
  argsText?: string
): Record<string, unknown> | null {
  if (isPlainRecord(args) && Object.keys(args).length > 0) {
    return args;
  }
  const trimmed = typeof argsText === 'string' ? argsText.trim() : '';
  if (!trimmed) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function pickTrimmedString(
  record: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  const floored = Math.floor(value);
  return floored >= 1 ? floored : undefined;
}

function parseNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  const floored = Math.floor(value);
  return floored >= 0 ? floored : undefined;
}

function parseOptionItem(
  raw: unknown,
  index: number,
  usedIds: Set<string>
): OptionListOption | null {
  if (typeof raw === 'string') {
    const label = raw.trim();
    if (!label) {
      return null;
    }
    const id = ensureUniqueId(`opt-${index + 1}`, usedIds);
    return { id, label };
  }
  if (!isPlainRecord(raw)) {
    return null;
  }
  const label = pickTrimmedString(raw, ['label', 'title', 'text', 'name']);
  if (!label) {
    return null;
  }
  const rawId = pickTrimmedString(raw, ['id', 'value', 'key']) ?? `opt-${index + 1}`;
  const id = ensureUniqueId(rawId, usedIds);
  const description = pickTrimmedString(raw, ['description', 'detail', 'hint']);
  const recommended = raw['recommended'] === true;

  return {
    id,
    label,
    ...(description ? { description } : {}),
    ...(recommended ? { recommended: true } : {}),
  };
}

function ensureUniqueId(candidate: string, usedIds: Set<string>): string {
  let id = candidate;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${candidate}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);
  return id;
}

function parseQuestionItem(
  raw: unknown,
  index: number,
  usedQuestionIds: Set<string>
): OptionListQuestion | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const question = pickTrimmedString(raw, ['question', 'prompt', 'title']);
  if (!question) {
    return null;
  }
  const rawOptions = raw['options'];
  if (!Array.isArray(rawOptions) || rawOptions.length < 2) {
    return null;
  }
  const usedOptionIds = new Set<string>();
  const options: OptionListOption[] = [];
  for (let i = 0; i < rawOptions.length; i += 1) {
    const parsedOption = parseOptionItem(rawOptions[i], i, usedOptionIds);
    if (parsedOption) {
      options.push(parsedOption);
    }
  }
  if (options.length < 2) {
    return null;
  }

  const rawSelectionMode = raw['selectionMode'] ?? raw['selection_mode'];
  const isMulti =
    rawSelectionMode === 'multi' ||
    rawSelectionMode === 'multiple' ||
    raw['multiSelect'] === true ||
    raw['multi_select'] === true ||
    raw['multiple'] === true;
  const selectionMode: 'single' | 'multi' = isMulti ? 'multi' : 'single';

  const rawAllowCustom = raw['allowCustom'] ?? raw['allow_custom'];
  const allowCustom = typeof rawAllowCustom === 'boolean' ? rawAllowCustom : true;

  const rawMin = parseNonNegativeInt(
    raw['minSelections'] ?? raw['min_selections']
  );
  const minSelections =
    selectionMode === 'single'
      ? Math.min(rawMin ?? 1, 1)
      : (rawMin ?? 1);

  const rawMax = parsePositiveInt(
    raw['maxSelections'] ?? raw['max_selections']
  );
  const maxSelections =
    selectionMode === 'multi' && rawMax !== undefined
      ? Math.max(rawMax, minSelections)
      : undefined;

  const rawQuestionId =
    pickTrimmedString(raw, ['id', 'key']) ?? `q-${index + 1}`;
  const id = ensureUniqueId(rawQuestionId, usedQuestionIds);

  return {
    id,
    question,
    selectionMode,
    allowCustom,
    minSelections,
    ...(maxSelections !== undefined ? { maxSelections } : {}),
    options,
  };
}

export function parseOptionListSchema(
  args: unknown,
  argsText: string
): OptionListSchema | null {
  const record = parseArgsObject(args, argsText);
  if (!record) {
    return null;
  }

  const usedQuestionIds = new Set<string>();
  const rawQuestions = record['questions'];

  if (Array.isArray(rawQuestions)) {
    const questions: OptionListQuestion[] = [];
    for (let i = 0; i < rawQuestions.length; i += 1) {
      const parsed = parseQuestionItem(rawQuestions[i], i, usedQuestionIds);
      if (parsed) {
        questions.push(parsed);
      }
    }
    if (questions.length === 0) {
      return null;
    }
    return { questions };
  }

  const singleQuestion = parseQuestionItem(record, 0, usedQuestionIds);
  if (!singleQuestion) {
    return null;
  }
  return { questions: [singleQuestion] };
}

function resolveSelectedLabels(
  question: OptionListQuestion,
  selectedIds: readonly string[]
): readonly string[] {
  const idSet = new Set(selectedIds);
  return question.options
    .filter((opt) => idSet.has(opt.id))
    .map((opt) => opt.label);
}

function formatMentionPrefix(targetAgentName?: string): string {
  const trimmed = targetAgentName?.trim();
  return trimmed ? `@${trimmed} ` : '';
}

export function formatOptionListReplyText(
  schema: OptionListSchema,
  answers: readonly OptionQuestionAnswer[],
  targetAgentName?: string
): string {
  const prefix = formatMentionPrefix(targetAgentName);
  const answerById = new Map<string, OptionQuestionAnswer>();
  for (const answer of answers) {
    answerById.set(answer.questionId, answer);
  }

  if (schema.questions.length === 1) {
    const question = schema.questions[0];
    const answer = answerById.get(question.id);
    const labels = answer
      ? resolveSelectedLabels(question, answer.selectedIds)
      : [];
    const customText = answer?.customText.trim() ?? '';

    if (labels.length > 0) {
      const formattedLabels = labels.map((label) => `**${label}**`).join('、');
      if (customText) {
        return `${prefix}我选择：${formattedLabels}（补充：${customText}）`;
      }
      return `${prefix}我选择：${formattedLabels}`;
    }

    if (customText) {
      return `${prefix}我的回答：${customText}`;
    }

    return `${prefix}暂不选择，请按你的推荐继续`;
  }

  const lines = schema.questions.map((question, index) => {
    const answer = answerById.get(question.id);
    const labels = answer
      ? resolveSelectedLabels(question, answer.selectedIds)
      : [];
    const customText = answer?.customText.trim() ?? '';

    if (labels.length > 0) {
      const formattedLabels = labels.map((label) => `**${label}**`).join('、');
      const suffix = customText ? `（补充：${customText}）` : '';
      return `${index + 1}. ${question.question}：${formattedLabels}${suffix}`;
    }
    if (customText) {
      return `${index + 1}. ${question.question}：${customText}`;
    }
    return `${index + 1}. ${question.question}：暂不选择`;
  });

  return `${prefix}我的选择如下：\n${lines.join('\n')}`;
}

export function inferReceiptFromReplyMessage(
  schema: OptionListSchema,
  replyMessage: ChatMessage | undefined
): OptionListReceipt | null {
  if (
    !replyMessage ||
    replyMessage.status === 'recalled' ||
    replyMessage.sender.kind !== 'human'
  ) {
    return null;
  }

  const replyText = replyMessage.text.trim();
  if (!replyText) {
    return null;
  }

  const matchedOptionLabels: string[] = [];
  const seen = new Set<string>();
  for (const question of schema.questions) {
    for (const option of question.options) {
      if (!seen.has(option.label) && replyText.includes(option.label)) {
        seen.add(option.label);
        matchedOptionLabels.push(option.label);
      }
    }
  }

  return {
    replyText,
    matchedOptionLabels,
  };
}

export interface QuestionDraftState {
  readonly selectedIds: readonly string[];
  readonly customSelected: boolean;
  readonly customText: string;
}

const EMPTY_DRAFT: QuestionDraftState = {
  selectedIds: [],
  customSelected: false,
  customText: '',
};

function countValidSelections(draft: QuestionDraftState): number {
  const customCount =
    draft.customSelected && draft.customText.trim().length > 0 ? 1 : 0;
  return draft.selectedIds.length + customCount;
}

export function isQuestionDraftValid(
  question: OptionListQuestion,
  draft: QuestionDraftState
): boolean {
  const validCount = countValidSelections(draft);
  if (validCount < question.minSelections) {
    return false;
  }
  const totalSelected =
    draft.selectedIds.length + (draft.customSelected ? 1 : 0);
  if (
    question.maxSelections !== undefined &&
    totalSelected > question.maxSelections
  ) {
    return false;
  }
  return true;
}

function formatModePillLabel(question: OptionListQuestion): string {
  if (question.selectionMode === 'single') {
    return '单选';
  }
  const { minSelections, maxSelections } = question;
  if (maxSelections !== undefined) {
    if (minSelections > 1) {
      return minSelections === maxSelections
        ? `多选 · 选 ${minSelections} 项`
        : `多选 · 选 ${minSelections}-${maxSelections} 项`;
    }
    return `多选 · 最多 ${maxSelections} 项`;
  }
  if (minSelections > 1) {
    return `多选 · 至少 ${minSelections} 项`;
  }
  return '多选';
}

function stripLeadingMention(replyText: string, agentName?: string): string {
  if (!agentName) {
    return replyText;
  }
  const prefix = `@${agentName} `;
  return replyText.startsWith(prefix)
    ? replyText.slice(prefix.length).trim()
    : replyText;
}

export function OptionListCard(
  props: ToolCallMessagePartProps<Record<string, unknown>, unknown>
) {
  const { toolCallId, args, argsText, status } = props;
  const messageState = useAuiState((s) => s.message);
  const ctx = useChatMessageContext();

  const parsedMetadata = parseMessageCustomMetadata(
    messageState.metadata?.custom as Record<string, unknown> | undefined
  );
  const chatMessage = parsedMetadata?.chatMessage;
  const sender = chatMessage?.sender;

  const isRestrictedToOwner = Boolean(
    sender &&
      sender.kind === 'agent' &&
      sender.toolDetailsVisibility === 'restricted' &&
      sender.ownerId &&
      sender.ownerId !== ctx?.currentUser?.id &&
      ctx?.viewingAgent?.id !== sender.id
  );

  const schema = useMemo(
    () => (isRestrictedToOwner ? null : parseOptionListSchema(args, argsText)),
    [args, argsText, isRestrictedToOwner]
  );

  const existingReply =
    chatMessage && ctx?.findReplyMessageForSeq
      ? ctx.findReplyMessageForSeq(chatMessage.seq)
      : undefined;

  const persistedReceipt = useMemo(
    () =>
      schema ? inferReceiptFromReplyMessage(schema, existingReply) : null,
    [schema, existingReply]
  );

  const [activeStep, setActiveStep] = useState(0);
  const [draftsByQuestionId, setDraftsByQuestionId] = useState<
    Readonly<Record<string, QuestionDraftState>>
  >({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedReceipt, setSubmittedReceipt] =
    useState<OptionListReceipt | null>(null);
  const customInputRef = useRef<HTMLInputElement | null>(null);

  if (isRestrictedToOwner) {
    return (
      <div
        data-testid="option-list-card-restricted"
        className="mb-2.5 flex items-center gap-2 rounded-item border border-line bg-surface/55 px-3 py-2 text-ui-xs text-ink-muted"
      >
        <ListChecks
          className="h-3.5 w-3.5 shrink-0 text-brand-violet"
          aria-hidden="true"
        />
        <span className="truncate font-medium text-ink">互动选项</span>
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-2xs text-ink-subtle">
          <Lock className="h-3 w-3" aria-hidden="true" />
          <span>选项明细仅归属人可见</span>
        </span>
      </div>
    );
  }

  if (!schema) {
    if (status.type === 'running') {
      return (
        <div
          data-testid="option-list-loading"
          className="mb-2.5 flex items-center gap-2 rounded-item border border-line bg-surface/55 px-3.5 py-2.5 text-ui-xs text-ink-muted"
        >
          <Loader2
            className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-violet"
            aria-hidden="true"
          />
          <span>正在准备选项…</span>
        </div>
      );
    }
    return <ToolCallCard {...props} />;
  }

  const targetAgentName =
    sender?.kind === 'agent' ? sender.name : undefined;
  const receipt = submittedReceipt ?? persistedReceipt;

  if (receipt) {
    const primaryTitle =
      schema.questions.length === 1
        ? schema.questions[0].question
        : `${schema.questions[0].question} 等 ${schema.questions.length} 个问题`;
    const conciseReply = stripLeadingMention(receipt.replyText, targetAgentName);
    const shouldShowSummaryLine =
      receipt.matchedOptionLabels.length === 0 ||
      schema.questions.length > 1 ||
      conciseReply.includes('补充：') ||
      conciseReply.includes('我的回答：') ||
      conciseReply.includes('暂不选择');

    return (
      <div
        data-testid="option-list-receipt"
        className="mb-2.5 rounded-item border border-line bg-surface/55 px-3.5 py-3"
      >
        <div className="flex items-start gap-2">
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-status-online"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex shrink-0 items-center rounded-full bg-status-online-bg px-2 py-0.5 text-2xs font-medium text-status-online-ink">
                已选择
              </span>
              <span className="text-ui font-medium text-ink">
                {primaryTitle}
              </span>
            </div>

            {receipt.matchedOptionLabels.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {receipt.matchedOptionLabels.map((label) => (
                  <span
                    key={label}
                    className="inline-flex items-center rounded-chip bg-brand-violet-soft px-2 py-0.5 text-ui-xs font-medium text-brand-violet"
                  >
                    {label}
                  </span>
                ))}
              </div>
            ) : null}

            {shouldShowSummaryLine ? (
              <p className="mt-2 whitespace-pre-line text-ui-xs leading-relaxed text-ink-muted">
                {conciseReply}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const isMultiQuestion = schema.questions.length > 1;
  const clampedStep = Math.min(activeStep, schema.questions.length - 1);
  const currentQuestion = schema.questions[clampedStep];
  const currentDraft = draftsByQuestionId[currentQuestion.id] ?? EMPTY_DRAFT;
  const isReadOnlyPerspective = Boolean(ctx?.viewingAgent);
  const isDisabled = isReadOnlyPerspective || isSubmitting;

  const currentValidCount = countValidSelections(currentDraft);
  const isCurrentQuestionValid = isQuestionDraftValid(
    currentQuestion,
    currentDraft
  );
  const areAllQuestionsValid = schema.questions.every((question) =>
    isQuestionDraftValid(question, draftsByQuestionId[question.id] ?? EMPTY_DRAFT)
  );

  const updateDraft = (
    questionId: string,
    updater: (prev: QuestionDraftState) => QuestionDraftState
  ) => {
    setSubmitError(null);
    setDraftsByQuestionId((prev) => ({
      ...prev,
      [questionId]: updater(prev[questionId] ?? EMPTY_DRAFT),
    }));
  };

  const handleToggleOption = (optionId: string) => {
    if (isDisabled) {
      return;
    }
    updateDraft(currentQuestion.id, (prev) => {
      if (currentQuestion.selectionMode === 'single') {
        return {
          ...prev,
          selectedIds: [optionId],
          customSelected: false,
        };
      }
      const alreadySelected = prev.selectedIds.includes(optionId);
      if (alreadySelected) {
        return {
          ...prev,
          selectedIds: prev.selectedIds.filter((id) => id !== optionId),
        };
      }
      const currentTotal =
        prev.selectedIds.length + (prev.customSelected ? 1 : 0);
      if (
        currentQuestion.maxSelections !== undefined &&
        currentTotal >= currentQuestion.maxSelections
      ) {
        return prev;
      }
      return {
        ...prev,
        selectedIds: [...prev.selectedIds, optionId],
      };
    });
  };

  const handleToggleCustom = () => {
    if (isDisabled) {
      return;
    }
    let nextSelected = false;
    updateDraft(currentQuestion.id, (prev) => {
      if (currentQuestion.selectionMode === 'single') {
        nextSelected = true;
        return {
          ...prev,
          selectedIds: [],
          customSelected: true,
        };
      }
      if (
        !prev.customSelected &&
        currentQuestion.maxSelections !== undefined &&
        prev.selectedIds.length >= currentQuestion.maxSelections
      ) {
        return prev;
      }
      nextSelected = !prev.customSelected;
      return {
        ...prev,
        customSelected: nextSelected,
      };
    });
    if (nextSelected) {
      queueMicrotask(() => {
        customInputRef.current?.focus();
      });
    }
  };

  const handleCustomTextChange = (nextText: string) => {
    if (isDisabled) {
      return;
    }
    updateDraft(currentQuestion.id, (prev) => ({
      ...prev,
      customSelected: true,
      customText: nextText,
    }));
  };

  const submitFormattedReply = async (
    formattedText: string,
    matchedOptionLabels: readonly string[]
  ) => {
    if (isDisabled || !chatMessage) {
      return;
    }
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await ctx?.onSubmitOptionSelection?.({
        message: chatMessage,
        toolCallId,
        formattedText,
      });
      setSubmittedReceipt({
        replyText: formattedText,
        matchedOptionLabels,
      });
    } catch (error: unknown) {
      const detail =
        error instanceof Error && error.message
          ? error.message
          : '提交失败，请稍后重试';
      setSubmitError(detail);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmSubmit = () => {
    if (!areAllQuestionsValid) {
      return;
    }
    const answers: OptionQuestionAnswer[] = schema.questions.map((question) => {
      const draft = draftsByQuestionId[question.id] ?? EMPTY_DRAFT;
      return {
        questionId: question.id,
        selectedIds: draft.selectedIds,
        customText: draft.customSelected ? draft.customText : '',
      };
    });

    const formattedText = formatOptionListReplyText(
      schema,
      answers,
      targetAgentName
    );
    const matchedOptionLabels: string[] = [];
    const seen = new Set<string>();
    for (const question of schema.questions) {
      const draft = draftsByQuestionId[question.id] ?? EMPTY_DRAFT;
      for (const label of resolveSelectedLabels(question, draft.selectedIds)) {
        if (!seen.has(label)) {
          seen.add(label);
          matchedOptionLabels.push(label);
        }
      }
    }

    void submitFormattedReply(formattedText, matchedOptionLabels);
  };

  const handleSkip = () => {
    const prefix = formatMentionPrefix(targetAgentName);
    const formattedText = `${prefix}暂不选择，请按你的推荐继续`;
    void submitFormattedReply(formattedText, []);
  };

  const currentTotalSelected =
    currentDraft.selectedIds.length + (currentDraft.customSelected ? 1 : 0);
  const reachedMaxSelections =
    currentQuestion.selectionMode === 'multi' &&
    currentQuestion.maxSelections !== undefined &&
    currentTotalSelected >= currentQuestion.maxSelections;
  const isCustomDisabled =
    isDisabled || (!currentDraft.customSelected && reachedMaxSelections);

  return (
    <div
      data-testid="option-list-card"
      className="mb-2.5 overflow-hidden rounded-item border border-line bg-surface/55 shadow-card"
    >
      <div className="flex flex-wrap items-start gap-2 border-b border-line-subtle bg-ink/[0.025] px-3.5 py-2.5">
        <ListChecks
          className="mt-0.5 h-4 w-4 shrink-0 text-brand-violet"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ui-md font-semibold text-ink">
              {currentQuestion.question}
            </span>
            <span className="inline-flex shrink-0 items-center rounded-full bg-brand-violet-soft px-2 py-0.5 text-2xs font-medium text-brand-violet">
              {formatModePillLabel(currentQuestion)}
            </span>
          </div>

          {isMultiQuestion ? (
            <div
              role="tablist"
              aria-label="问题进度"
              className="mt-2 flex flex-wrap items-center gap-1.5"
            >
              {schema.questions.map((question, index) => {
                const isCurrent = index === clampedStep;
                const isDone = isQuestionDraftValid(
                  question,
                  draftsByQuestionId[question.id] ?? EMPTY_DRAFT
                );
                return (
                  <button
                    key={question.id}
                    type="button"
                    role="tab"
                    aria-selected={isCurrent}
                    aria-current={isCurrent ? 'step' : undefined}
                    disabled={isSubmitting}
                    onClick={() => setActiveStep(index)}
                    className={cn(
                      'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium tabular-nums transition-colors',
                      isCurrent
                        ? 'border-brand-violet bg-brand-violet-soft text-brand-violet'
                        : isDone
                          ? 'border-status-online/30 bg-status-online-bg text-status-online-ink hover:border-status-online/50'
                          : 'border-line bg-surface/60 text-ink-muted hover:bg-surface/85'
                    )}
                  >
                    {isDone && !isCurrent ? (
                      <Check className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : null}
                    <span>
                      {index + 1}/{schema.questions.length}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>

      <div
        role={currentQuestion.selectionMode === 'single' ? 'radiogroup' : 'group'}
        aria-label={currentQuestion.question}
        className="space-y-1.5 p-3"
      >
        {currentQuestion.options.map((option) => {
          const isSelected = currentDraft.selectedIds.includes(option.id);
          const isOptionDisabled =
            isDisabled || (!isSelected && reachedMaxSelections);

          return (
            <button
              key={option.id}
              type="button"
              role={
                currentQuestion.selectionMode === 'single'
                  ? 'radio'
                  : 'checkbox'
              }
              aria-checked={isSelected}
              disabled={isOptionDisabled}
              onClick={() => handleToggleOption(option.id)}
              className={cn(
                'flex w-full items-start gap-2.5 rounded-chip border px-3 py-2 text-left transition-colors',
                isSelected
                  ? 'border-brand-violet bg-brand-violet-soft/50'
                  : 'border-line bg-surface/60 hover:border-line-strong hover:bg-surface/85',
                isOptionDisabled
                  ? 'cursor-not-allowed opacity-55'
                  : 'cursor-pointer'
              )}
            >
              {currentQuestion.selectionMode === 'single' ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                    isSelected
                      ? 'border-brand-violet bg-surface/85'
                      : 'border-line-strong bg-surface/85'
                  )}
                >
                  {isSelected ? (
                    <span className="h-2 w-2 rounded-full bg-brand-violet" />
                  ) : null}
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors',
                    isSelected
                      ? 'border-brand-violet bg-brand-violet text-surface'
                      : 'border-line-strong bg-surface/85'
                  )}
                >
                  {isSelected ? <Check className="h-3 w-3 stroke-[2.5]" /> : null}
                </span>
              )}

              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-ui font-semibold text-ink">
                    {option.label}
                  </span>
                  {option.recommended ? (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-brand-violet-soft px-1.5 py-0.5 text-2xs font-medium text-brand-violet">
                      推荐
                    </span>
                  ) : null}
                </span>
                {option.description ? (
                  <span className="mt-0.5 block text-ui-xs leading-snug text-ink-muted">
                    {option.description}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}

        {currentQuestion.allowCustom ? (
          <div
            className={cn(
              'rounded-chip border transition-colors',
              currentDraft.customSelected
                ? 'border-brand-violet bg-brand-violet-soft/50'
                : 'border-line bg-surface/60 hover:border-line-strong hover:bg-surface/85'
            )}
          >
            <button
              type="button"
              role={
                currentQuestion.selectionMode === 'single'
                  ? 'radio'
                  : 'checkbox'
              }
              aria-checked={currentDraft.customSelected}
              disabled={isCustomDisabled}
              onClick={handleToggleCustom}
              className={cn(
                'flex w-full items-center gap-2.5 px-3 py-2 text-left',
                isCustomDisabled
                  ? 'cursor-not-allowed opacity-55'
                  : 'cursor-pointer'
              )}
            >
              {currentQuestion.selectionMode === 'single' ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                    currentDraft.customSelected
                      ? 'border-brand-violet bg-surface/85'
                      : 'border-line-strong bg-surface/85'
                  )}
                >
                  {currentDraft.customSelected ? (
                    <span className="h-2 w-2 rounded-full bg-brand-violet" />
                  ) : null}
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors',
                    currentDraft.customSelected
                      ? 'border-brand-violet bg-brand-violet text-surface'
                      : 'border-line-strong bg-surface/85'
                  )}
                >
                  {currentDraft.customSelected ? (
                    <Check className="h-3 w-3 stroke-[2.5]" />
                  ) : null}
                </span>
              )}
              <span className="text-ui font-medium text-ink">其他…</span>
            </button>

            {currentDraft.customSelected ? (
              <div className="px-3 pb-2.5">
                <input
                  ref={customInputRef}
                  type="text"
                  value={currentDraft.customText}
                  disabled={isDisabled}
                  onChange={(event) => handleCustomTextChange(event.target.value)}
                  placeholder="输入你的补充或自定义想法…"
                  className="w-full rounded-chip border border-line-strong bg-surface/80 px-2.5 py-1.5 text-ui-sm text-ink placeholder:text-ink-subtle focus:border-brand-violet focus:outline-none disabled:opacity-60"
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle bg-ink/[0.025] px-3.5 py-2.5">
        {isReadOnlyPerspective ? (
          <span className="text-ui-xs text-ink-subtle">
            切换到「我」后可作答
          </span>
        ) : submitError ? (
          <span className="text-ui-xs text-danger">{submitError}</span>
        ) : isMultiQuestion ? (
          <button
            type="button"
            disabled={clampedStep === 0 || isDisabled}
            onClick={() => setActiveStep((prev) => Math.max(0, prev - 1))}
            className="inline-flex cursor-pointer items-center rounded-chip border border-line bg-surface/65 px-2.5 py-1 text-ui-xs font-medium text-ink-secondary transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-45"
          >
            上一题
          </button>
        ) : (
          <button
            type="button"
            disabled={isDisabled}
            onClick={handleSkip}
            className="inline-flex cursor-pointer items-center rounded-chip px-2 py-1 text-ui-xs font-medium text-ink-muted transition-colors hover:bg-ink/[0.04] hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            跳过
          </button>
        )}

        <div className="ml-auto flex items-center gap-2">
          {isMultiQuestion && clampedStep < schema.questions.length - 1 ? (
            <button
              type="button"
              disabled={!isCurrentQuestionValid || isDisabled}
              onClick={() =>
                setActiveStep((prev) =>
                  Math.min(schema.questions.length - 1, prev + 1)
                )
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-chip bg-brand-violet px-3 py-1.5 text-ui-xs font-semibold text-surface transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            >
              下一题
            </button>
          ) : (
            <button
              type="button"
              disabled={
                (isMultiQuestion
                  ? !areAllQuestionsValid
                  : !isCurrentQuestionValid) || isDisabled
              }
              onClick={handleConfirmSubmit}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-chip bg-brand-violet px-3 py-1.5 text-ui-xs font-semibold text-surface transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isSubmitting ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              <span>
                {isMultiQuestion
                  ? '提交全部选择'
                  : currentQuestion.selectionMode === 'multi' &&
                      currentValidCount > 0
                    ? `确认提交 (${currentValidCount})`
                    : '确认提交'}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
