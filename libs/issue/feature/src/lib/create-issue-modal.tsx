import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  AgentSender,
  CreateIssueInput,
  GroupCollabMode,
  HumanSender,
  IssuePriority,
  IssueStatusEntry,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/shared-ui';
import { Check, ChevronDown, MessageSquare, Users } from 'lucide-react';
import { IssueStatusIconBadge } from './status-icon';

const PRIORITY_OPTIONS: readonly {
  readonly value: IssuePriority;
  readonly label: string;
}[] = [
  { value: 'urgent', label: '紧急' },
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' },
];

const COLLAB_MODE_OPTIONS: readonly {
  readonly value: GroupCollabMode;
  readonly label: string;
  readonly hint: string;
}[] = [
  { value: 'none', label: '自由协作', hint: '成员与 Agent 自由讨论' },
  { value: 'lead', label: '管家派活', hint: '由首位 Agent 统筹拆解' },
  { value: 'pair', label: '做审配合', hint: '一个负责执行、一个负责审查' },
  { value: 'only', label: '点名触发', hint: '仅被 @ 提及的 Agent 回复' },
];

export interface CreateIssueModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly statuses: readonly IssueStatusEntry[];
  readonly members: readonly WorkspaceMember[];
  readonly availableAgents: readonly AgentSender[];
  readonly isPersonalSpace?: boolean;
  readonly defaultStatusKey?: string;
  readonly defaultAssigneeIds?: readonly string[];
  readonly onCreateIssue: (input: CreateIssueInput) => Promise<void>;
}

export function CreateIssueModal({
  isOpen,
  onOpenChange,
  statuses,
  members,
  availableAgents,
  isPersonalSpace = false,
  defaultStatusKey,
  defaultAssigneeIds = [],
  onCreateIssue,
}: CreateIssueModalProps) {
  const activeStatuses = useMemo(
    () =>
      statuses
        .filter((st) => !st.archivedAt)
        .sort((a, b) => a.position - b.position),
    [statuses]
  );

  const initialStatus =
    defaultStatusKey ||
    activeStatuses.find((st) => st.key === 'todo')?.key ||
    activeStatuses[0]?.key ||
    'todo';

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState(initialStatus);
  const [priority, setPriority] = useState<IssuePriority>('medium');
  const [selectedIds, setSelectedIds] = useState<string[]>([
    ...defaultAssigneeIds,
  ]);
  const [collabMode, setCollabMode] = useState<GroupCollabMode>('none');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const defaultAssigneeKey = defaultAssigneeIds.join('\0');
  const availableAgentIdsKey = useMemo(
    () => availableAgents.map((agent) => agent.id).join('\0'),
    [availableAgents]
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setStatus(initialStatus);
    setSelectedIds(defaultAssigneeKey ? defaultAssigneeKey.split('\0') : []);
    setSubmitError(null);
  }, [isOpen, initialStatus, defaultAssigneeKey, availableAgentIdsKey]);

  const humanSenders = useMemo<HumanSender[]>(
    () =>
      members.map((member) => ({
        kind: 'human',
        id: member.userId,
        name: member.name,
        avatar: member.avatar,
      })),
    [members]
  );

  const toggleAssignee = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const isMultiAssignee = selectedIds.length >= 2;
  const chatModeBadgeText =
    selectedIds.length === 0
      ? '未选成员 → 创建后可随时拉人进任务会话'
      : selectedIds.length === 1
        ? '1 位成员 → 自动创建任务单聊'
        : `${selectedIds.length} 位成员 → 自动创建任务群聊`;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const selectedAgents = availableAgents.filter((a) =>
        selectedIds.includes(a.id)
      );
      await onCreateIssue({
        title: title.trim(),
        description: description.trim(),
        status,
        priority,
        assigneeIds: selectedIds,
        ...(isMultiAssignee
          ? {
              collab: {
                mode: collabMode,
                ...(collabMode === 'lead' && selectedAgents[0]
                  ? { leadAgentId: selectedAgents[0].id }
                  : {}),
                ...(collabMode === 'pair' && selectedAgents[0]
                  ? {
                      doerAgentId: selectedAgents[0].id,
                      checkerAgentId: selectedAgents[1]?.id,
                    }
                  : {}),
              },
            }
          : {}),
      });
      setTitle('');
      setDescription('');
      setPriority('medium');
      setSelectedIds([]);
      setCollabMode('none');
      onOpenChange(false);
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : '创建任务失败，请稍后重试'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container
        placement="center"
        scroll="inside"
        size="md"
        className="p-4"
      >
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(520px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-4 right-4 z-10"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            <div className="border-b border-line-subtle bg-surface-tint px-6 pt-6 pb-4">
              <Modal.Heading className="text-[19px] font-bold tracking-[-0.015em] text-ink">
                {isPersonalSpace ? '新建个人任务' : '新建团队任务'}
              </Modal.Heading>
              <p className="mt-1 text-ui text-ink-secondary">
                每项任务都会自动绑定专属单聊或群聊，人机协同进度实时同步
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
              <div className="space-y-1.5">
                <label
                  htmlFor="issue-title-input"
                  className="block text-ui font-semibold text-ink"
                >
                  任务标题
                </label>
                <input
                  id="issue-title-input"
                  type="text"
                  required
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="例如：接入流式工具调用卡片与状态筛选"
                  className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="issue-description-input"
                  className="block text-ui font-semibold text-ink"
                >
                  任务描述（可选）
                </label>
                <textarea
                  id="issue-description-input"
                  rows={2}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="补充目标、验收标准或相关上下文"
                  className="ui-input w-full resize-none px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="issue-status-select"
                    className="block text-ui font-semibold text-ink"
                  >
                    初始状态
                  </label>
                  <div className="relative flex items-center">
                    {activeStatuses.find((s) => s.key === status) ? (
                      <span className="pointer-events-none absolute left-3">
                        <IssueStatusIconBadge
                          icon={
                            activeStatuses.find((s) => s.key === status)
                              ?.icon ?? 'circle'
                          }
                          color={
                            activeStatuses.find((s) => s.key === status)
                              ?.color ?? 'currentColor'
                          }
                        />
                      </span>
                    ) : null}
                    <select
                      id="issue-status-select"
                      value={status}
                      onChange={(event) => setStatus(event.target.value)}
                      className="ui-input w-full appearance-none py-2 pr-8 pl-9 text-ui"
                    >
                      {activeStatuses.map((st) => (
                        <option key={st.id} value={st.key}>
                          {st.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                      aria-hidden="true"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-ui font-semibold text-ink">优先级</div>
                  <div
                    role="radiogroup"
                    aria-label="选择任务优先级"
                    className="grid grid-cols-4 gap-1 rounded-control bg-surface-muted p-1"
                  >
                    {PRIORITY_OPTIONS.map((opt) => {
                      const active = priority === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setPriority(opt.value)}
                          className={cn(
                            'cursor-pointer rounded-chip py-1 text-ui-xs font-medium transition-colors',
                            active
                              ? 'bg-surface text-ink shadow-card'
                              : 'text-ink-muted hover:text-ink'
                          )}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui font-semibold text-ink">
                    指派成员与 Agent
                  </span>
                  <span
                    data-testid="issue-chat-mode-badge"
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-2xs font-medium',
                      isMultiAssignee
                        ? 'bg-brand-violet-soft text-brand-violet'
                        : 'bg-surface-muted text-ink-secondary'
                    )}
                  >
                    {isMultiAssignee ? (
                      <Users className="h-3 w-3" />
                    ) : (
                      <MessageSquare className="h-3 w-3" />
                    )}
                    <span>{chatModeBadgeText}</span>
                  </span>
                </div>

                {humanSenders.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-2xs font-medium text-ink-muted">
                      团队成员
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {humanSenders.map((human) => {
                        const selected = selectedIds.includes(human.id);
                        return (
                          <button
                            key={human.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => toggleAssignee(human.id)}
                            className={cn(
                              'flex cursor-pointer items-center gap-2 rounded-item border px-2.5 py-2 text-left transition-colors',
                              selected
                                ? 'border-line-ink bg-surface shadow-card'
                                : 'border-transparent bg-surface-muted hover:bg-surface-hover'
                            )}
                          >
                            <AgentAvatar
                              sender={human}
                              size="sm"
                              showStatusDot={false}
                            />
                            <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">
                              {human.name}
                            </span>
                            <span
                              aria-hidden="true"
                              className={cn(
                                'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                                selected
                                  ? 'border-line-ink bg-surface-inverse text-white'
                                  : 'border-line-strong bg-surface'
                              )}
                            >
                              {selected ? <Check className="h-2.5 w-2.5" /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {availableAgents.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-2xs font-medium text-ink-muted">
                      {isPersonalSpace ? '我的 Agent' : '组织 Agent'}
                    </div>
                    <div className="grid max-h-[168px] grid-cols-2 gap-2 overflow-y-auto pr-0.5">
                      {availableAgents.map((agent) => {
                        const selected = selectedIds.includes(agent.id);
                        return (
                          <button
                            key={agent.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => toggleAssignee(agent.id)}
                            className={cn(
                              'flex cursor-pointer items-center gap-2 rounded-item border px-2.5 py-2 text-left transition-colors',
                              selected
                                ? 'border-line-ink bg-surface shadow-card'
                                : 'border-transparent bg-surface-muted hover:bg-surface-hover'
                            )}
                          >
                            <AgentAvatar
                              sender={agent}
                              size="sm"
                              showStatusDot={false}
                            />
                            <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">
                              {agent.name}
                            </span>
                            <span
                              aria-hidden="true"
                              className={cn(
                                'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                                selected
                                  ? 'border-line-ink bg-surface-inverse text-white'
                                  : 'border-line-strong bg-surface'
                              )}
                            >
                              {selected ? <Check className="h-2.5 w-2.5" /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>

              {isMultiAssignee ? (
                <div className="space-y-1.5 rounded-card border border-line bg-surface-tint p-3">
                  <div className="text-ui-xs font-semibold text-ink">
                    任务群聊协作模式（可选）
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {COLLAB_MODE_OPTIONS.map((option) => {
                      const active = collabMode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => setCollabMode(option.value)}
                          className={cn(
                            'cursor-pointer rounded-item border px-2.5 py-1.5 text-left transition-colors',
                            active
                              ? 'border-line-ink bg-surface'
                              : 'border-transparent bg-surface-muted hover:bg-surface-hover'
                          )}
                        >
                          <div className="text-ui-xs font-semibold text-ink">
                            {option.label}
                          </div>
                          <div className="text-2xs text-ink-muted">
                            {option.hint}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {submitError ? (
                <p
                  role="alert"
                  className="rounded-item border border-danger/20 bg-danger-bg px-3 py-2 text-ui-xs font-medium text-danger"
                >
                  {submitError}
                </p>
              ) : null}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="ui-btn-secondary h-10 cursor-pointer rounded-full px-4 text-ui font-medium"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!title.trim() || submitting}
                  className="ui-btn-primary h-10 cursor-pointer rounded-full px-5 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? '创建中…' : '创建任务'}
                </button>
              </div>
            </form>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
