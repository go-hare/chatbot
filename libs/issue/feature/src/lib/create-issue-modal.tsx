import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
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
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  FolderOpen,
  MessageSquare,
  Users,
  X,
} from 'lucide-react';
import { ExpandableDescriptionField } from './expandable-description-field';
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
  {
    value: 'none',
    label: '自由协作',
    hint: '未 @ 时由首位 Agent 响应，支持同时 @ 多位并行',
  },
  {
    value: 'lead',
    label: '管家派活',
    hint: '首位 Agent 主责统筹，可 @ 协作者分工汇报',
  },
  {
    value: 'pair',
    label: '做审配合',
    hint: '执行完成后自动交由审查 Agent 检查',
  },
  {
    value: 'only',
    label: '点名触发',
    hint: '进入进行中也不自动唤醒，仅在被 @ 时响应',
  },
];

function modeRequiresTwoAgents(mode: GroupCollabMode): boolean {
  return mode === 'pair' || mode === 'lead';
}

function sanitizeAssigneeIds(
  ids: readonly string[],
  validIds: ReadonlySet<string>
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (!seen.has(id) && validIds.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

interface AgentRoleBadge {
  readonly label: string;
  readonly tone: 'primary' | 'secondary' | 'muted';
}

function resolveAgentRoleBadge(
  selectedAgentIndex: number,
  selectedAgentCount: number,
  collabMode: GroupCollabMode
): AgentRoleBadge | null {
  if (selectedAgentCount < 2 || selectedAgentIndex < 0) {
    return null;
  }
  switch (collabMode) {
    case 'pair':
      if (selectedAgentIndex === 0) {
        return { label: '执行', tone: 'primary' };
      }
      if (selectedAgentIndex === 1) {
        return { label: '审查', tone: 'secondary' };
      }
      return { label: '待命', tone: 'muted' };
    case 'lead':
      return selectedAgentIndex === 0
        ? { label: '主责', tone: 'primary' }
        : { label: '协作', tone: 'secondary' };
    case 'none':
      return selectedAgentIndex === 0
        ? { label: '默认响应', tone: 'primary' }
        : null;
    case 'only':
    case 'own':
      return null;
  }
}

function buildCollabSummary(
  collabMode: GroupCollabMode,
  selectedAgents: readonly AgentSender[]
): string | null {
  if (selectedAgents.length < 2) {
    return null;
  }
  const [first, second, ...rest] = selectedAgents;
  if (!first || !second) {
    return null;
  }
  switch (collabMode) {
    case 'pair':
      return rest.length > 0
        ? `由 ${first.name} 执行，完成后自动交由 ${second.name} 审查（其余 ${rest.length} 位待命）`
        : `由 ${first.name} 执行，完成后自动交由 ${second.name} 审查`;
    case 'lead': {
      const collaborators = selectedAgents
        .slice(1)
        .map((agent) => agent.name)
        .join('、');
      return `由 ${first.name} 主责统筹，可 @ ${collaborators} 分工汇报`;
    }
    case 'none':
      return `未 @ 指定时由 ${first.name} 默认响应，也可同时 @ 多位 Agent 并行处理`;
    case 'only':
      return '进入进行中也不自动唤醒，仅在消息里被 @ 提及的 Agent 会响应';
    case 'own':
      return null;
  }
}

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

  const agentById = useMemo(
    () => new Map(availableAgents.map((agent) => [agent.id, agent])),
    [availableAgents]
  );
  const validAssigneeIds = useMemo(
    () =>
      new Set([
        ...members.map((member) => member.userId),
        ...availableAgents.map((agent) => agent.id),
      ]),
    [members, availableAgents]
  );

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [workdir, setWorkdir] = useState('');
  const [defaultDaemonWorkdir, setDefaultDaemonWorkdir] = useState<
    string | null
  >(null);
  const [pickingWorkdir, setPickingWorkdir] = useState(false);
  const [workdirError, setWorkdirError] = useState<string | null>(null);
  const [status, setStatus] = useState(initialStatus);
  const [priority, setPriority] = useState<IssuePriority>('medium');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    sanitizeAssigneeIds(defaultAssigneeIds, validAssigneeIds)
  );
  const [collabMode, setCollabMode] = useState<GroupCollabMode>(() => {
    const initialAgentCount = sanitizeAssigneeIds(
      defaultAssigneeIds,
      validAssigneeIds
    ).filter((id) => agentById.has(id)).length;
    return initialAgentCount >= 2 ? 'pair' : 'none';
  });
  const [collabModeTouched, setCollabModeTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const prevIsOpenRef = useRef(false);
  const daemonBridge = getDesktopBridge().daemon;
  const canPickWorkdir = Boolean(daemonBridge?.pickWorkdir);

  const selectedAgents = useMemo(
    () =>
      selectedIds
        .map((id) => agentById.get(id))
        .filter((agent): agent is AgentSender => Boolean(agent)),
    [selectedIds, agentById]
  );

  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;

    if (!isOpen) {
      return;
    }

    if (!wasOpen) {
      const initialIds = sanitizeAssigneeIds(
        defaultAssigneeIds,
        validAssigneeIds
      );
      const initialAgentCount = initialIds.filter((id) =>
        agentById.has(id)
      ).length;
      setStatus(initialStatus);
      setSelectedIds(initialIds);
      setCollabMode(initialAgentCount >= 2 ? 'pair' : 'none');
      setCollabModeTouched(false);
      setSubmitError(null);
      setWorkdirError(null);
      return;
    }

    const pruned = selectedIds.filter((id) => validAssigneeIds.has(id));
    if (pruned.length !== selectedIds.length) {
      setSelectedIds(pruned);
    }
    const remainingAgentCount = pruned.filter((id) =>
      agentById.has(id)
    ).length;
    if (remainingAgentCount < 2 && modeRequiresTwoAgents(collabMode)) {
      setCollabMode('none');
    }
  }, [
    isOpen,
    initialStatus,
    defaultAssigneeIds,
    validAssigneeIds,
    agentById,
    selectedIds,
    collabMode,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const daemon = getDesktopBridge().daemon;
    if (!daemon?.getStatus) {
      setDefaultDaemonWorkdir(null);
      return;
    }

    let active = true;
    void Promise.resolve()
      .then(() => daemon.getStatus())
      .then((daemonStatus) => {
        if (!active) {
          return;
        }
        const trimmed = daemonStatus?.workdir?.trim();
        setDefaultDaemonWorkdir(trimmed ? trimmed : null);
      })
      .catch(() => {
        if (active) {
          setDefaultDaemonWorkdir(null);
        }
      });

    return () => {
      active = false;
    };
  }, [isOpen]);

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
    const nextIds = selectedIds.includes(id)
      ? selectedIds.filter((item) => item !== id)
      : [...selectedIds, id];
    const prevAgentCount = selectedAgents.length;
    const nextAgentCount = nextIds.filter((itemId) =>
      agentById.has(itemId)
    ).length;

    setSelectedIds(nextIds);

    if (nextAgentCount < 2 && modeRequiresTwoAgents(collabMode)) {
      setCollabMode('none');
      return;
    }

    if (!collabModeTouched) {
      if (prevAgentCount < 2 && nextAgentCount >= 2) {
        setCollabMode('pair');
      } else if (prevAgentCount >= 2 && nextAgentCount < 2) {
        setCollabMode('none');
      }
    }
  };

  const handleSelectCollabMode = (mode: GroupCollabMode) => {
    if (modeRequiresTwoAgents(mode) && selectedAgents.length < 2) {
      return;
    }
    setCollabModeTouched(true);
    setCollabMode(mode);
  };

  const swapPairAgents = () => {
    const firstAgent = selectedAgents[0];
    const secondAgent = selectedAgents[1];
    if (!firstAgent || !secondAgent) {
      return;
    }
    setSelectedIds((prev) => {
      const firstIdx = prev.indexOf(firstAgent.id);
      const secondIdx = prev.indexOf(secondAgent.id);
      if (firstIdx < 0 || secondIdx < 0) {
        return prev;
      }
      const next = [...prev];
      next[firstIdx] = secondAgent.id;
      next[secondIdx] = firstAgent.id;
      return next;
    });
  };

  const isMultiAssignee = selectedIds.length >= 2;
  const showCollabSection = isMultiAssignee && selectedAgents.length >= 1;
  const effectiveCollabMode: GroupCollabMode =
    modeRequiresTwoAgents(collabMode) && selectedAgents.length < 2
      ? 'none'
      : collabMode;
  const collabSummary = buildCollabSummary(effectiveCollabMode, selectedAgents);
  const chatModeBadgeText =
    selectedIds.length === 0
      ? '未选成员 → 创建后可随时拉人进任务会话'
      : selectedIds.length === 1
        ? '1 位成员 → 自动创建任务单聊'
        : `${selectedIds.length} 位成员 → 自动创建任务群聊`;

  const handlePickWorkdir = async () => {
    const daemon = getDesktopBridge().daemon;
    if (!daemon?.pickWorkdir || pickingWorkdir) {
      return;
    }
    setPickingWorkdir(true);
    setWorkdirError(null);
    try {
      const result = await daemon.pickWorkdir(
        workdir.trim() || defaultDaemonWorkdir || undefined
      );
      if (result.canceled) {
        return;
      }
      if (result.error) {
        setWorkdirError(result.error);
        return;
      }
      if (result.workdir) {
        setWorkdir(result.workdir);
        setWorkdirError(null);
      }
    } catch (err) {
      setWorkdirError(
        err instanceof Error && err.message
          ? err.message
          : '选择目录失败，请稍后重试'
      );
    } finally {
      setPickingWorkdir(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const trimmedWorkdir = workdir.trim();
      const hasTwoAgents = selectedAgents.length >= 2;
      await onCreateIssue({
        title: title.trim(),
        description: description.trim(),
        status,
        priority,
        assigneeIds: selectedIds,
        ...(trimmedWorkdir ? { workdir: trimmedWorkdir } : {}),
        ...(showCollabSection
          ? {
              collab: {
                mode: effectiveCollabMode,
                ...(effectiveCollabMode === 'lead' &&
                hasTwoAgents &&
                selectedAgents[0]
                  ? { leadAgentId: selectedAgents[0].id }
                  : {}),
                ...(effectiveCollabMode === 'pair' &&
                hasTwoAgents &&
                selectedAgents[0] &&
                selectedAgents[1]
                  ? {
                      doerAgentId: selectedAgents[0].id,
                      checkerAgentId: selectedAgents[1].id,
                    }
                  : {}),
              },
            }
          : {}),
      });
      setTitle('');
      setDescription('');
      setWorkdir('');
      setWorkdirError(null);
      setPriority('medium');
      setSelectedIds([]);
      setCollabMode('none');
      setCollabModeTouched(false);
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

              <ExpandableDescriptionField
                id="issue-description-input"
                value={description}
                onChange={setDescription}
                placeholder="补充目标、验收标准或相关上下文"
                disabled={submitting}
              />

              <div className="space-y-1.5">
                <label
                  htmlFor="create-issue-workdir"
                  className="block text-ui font-semibold text-ink"
                >
                  执行目录（可选）
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative min-w-0 flex-1">
                    <input
                      id="create-issue-workdir"
                      type="text"
                      value={workdir}
                      onChange={(event) => {
                        setWorkdir(event.target.value);
                        if (workdirError) {
                          setWorkdirError(null);
                        }
                      }}
                      placeholder={
                        defaultDaemonWorkdir
                          ? `默认：${defaultDaemonWorkdir}`
                          : '留空则使用本机 Daemon 默认工作目录'
                      }
                      className={cn(
                        'ui-input w-full py-2 pl-3 font-mono text-ui-xs placeholder:font-sans placeholder:text-ink-subtle',
                        workdir ? 'pr-8' : 'pr-3'
                      )}
                    />
                    {workdir ? (
                      <button
                        type="button"
                        aria-label="清除执行目录"
                        onClick={() => {
                          setWorkdir('');
                          setWorkdirError(null);
                        }}
                        className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  {canPickWorkdir ? (
                    <button
                      type="button"
                      disabled={pickingWorkdir}
                      onClick={() => {
                        void handlePickWorkdir();
                      }}
                      className="ui-btn-secondary inline-flex h-[34px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-control px-3 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <FolderOpen
                        className="h-3.5 w-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{pickingWorkdir ? '选择中…' : '选择目录'}</span>
                    </button>
                  ) : null}
                </div>
                {workdirError ? (
                  <p
                    role="alert"
                    className="rounded-item border border-danger/20 bg-danger-bg px-3 py-1.5 text-ui-xs font-medium text-danger"
                  >
                    {workdirError}
                  </p>
                ) : null}
                <p className="text-2xs text-ink-muted">
                  仅对所有者发起的本地 Agent 生效；不填时沿用本机 Daemon 默认目录。
                </p>
              </div>

              <div className="space-y-1.5">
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
                <p className="text-2xs text-ink-muted">
                  仅当状态为「进行中」时自动启动已指派的 Agent；建在待办等其他列时，待拖入「进行中」再开始执行。
                </p>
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
                        const selectedAgentIndex = selectedAgents.findIndex(
                          (item) => item.id === agent.id
                        );
                        const roleBadge = resolveAgentRoleBadge(
                          selectedAgentIndex,
                          selectedAgents.length,
                          effectiveCollabMode
                        );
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
                            {roleBadge ? (
                              <span
                                data-testid={`agent-role-badge-${agent.id}`}
                                className={cn(
                                  'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold',
                                  roleBadge.tone === 'primary'
                                    ? 'bg-brand-violet-soft text-brand-violet'
                                    : roleBadge.tone === 'secondary'
                                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-surface-muted text-ink-muted'
                                )}
                              >
                                {roleBadge.label}
                              </span>
                            ) : null}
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

              {showCollabSection ? (
                <div className="space-y-2 rounded-card border border-line bg-surface-tint p-3">
                  <div className="text-ui-xs font-semibold text-ink">
                    任务群聊协作模式
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {COLLAB_MODE_OPTIONS.map((option) => {
                      const disabled =
                        modeRequiresTwoAgents(option.value) &&
                        selectedAgents.length < 2;
                      const active =
                        !disabled && effectiveCollabMode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          disabled={disabled}
                          aria-pressed={active}
                          onClick={() => handleSelectCollabMode(option.value)}
                          className={cn(
                            'rounded-item border px-2.5 py-1.5 text-left transition-colors',
                            disabled
                              ? 'cursor-not-allowed border-transparent bg-surface-muted/60 opacity-50'
                              : active
                                ? 'cursor-pointer border-line-ink bg-surface'
                                : 'cursor-pointer border-transparent bg-surface-muted hover:bg-surface-hover'
                          )}
                        >
                          <div className="flex items-center justify-between gap-1 text-ui-xs font-semibold text-ink">
                            <span>{option.label}</span>
                            {disabled ? (
                              <span className="text-[10px] font-normal text-ink-muted">
                                需至少选 2 位 Agent
                              </span>
                            ) : null}
                          </div>
                          <div className="text-2xs text-ink-muted">
                            {option.hint}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  {collabSummary ? (
                    <div
                      data-testid="issue-collab-summary"
                      className="flex items-center justify-between gap-2 rounded-item border border-line-subtle bg-surface px-2.5 py-1.5 text-2xs text-ink-secondary"
                    >
                      <span className="min-w-0 leading-relaxed">
                        {collabSummary}
                      </span>
                      {effectiveCollabMode === 'pair' ? (
                        <button
                          type="button"
                          onClick={swapPairAgents}
                          className="ui-btn-secondary inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-chip px-2 py-1 text-2xs font-medium text-ink"
                        >
                          <ArrowLeftRight
                            className="h-3 w-3 shrink-0"
                            aria-hidden="true"
                          />
                          <span>互换执行/审查</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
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
