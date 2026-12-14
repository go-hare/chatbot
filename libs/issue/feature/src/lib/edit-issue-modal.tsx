import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  AgentSender,
  HumanSender,
  IssuePriority,
  IssueStatusEntry,
  TeamIssue,
  UpdateIssueInput,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/shared-ui';
import {
  Check,
  ChevronDown,
  FolderOpen,
  MessageSquare,
  Trash2,
  Users,
  X,
} from 'lucide-react';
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

export interface EditIssueModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly issue: TeamIssue | null;
  readonly statuses: readonly IssueStatusEntry[];
  readonly members: readonly WorkspaceMember[];
  readonly availableAgents: readonly AgentSender[];
  readonly isPersonalSpace?: boolean;
  readonly onUpdateIssue: (
    issueId: string,
    patch: UpdateIssueInput
  ) => Promise<void>;
  readonly onDeleteIssue: (issueId: string) => Promise<void>;
}

export function EditIssueModal({
  isOpen,
  onOpenChange,
  issue,
  statuses,
  members,
  availableAgents,
  isPersonalSpace = false,
  onUpdateIssue,
  onDeleteIssue,
}: EditIssueModalProps) {
  const selectableStatuses = useMemo(() => {
    const active = statuses
      .filter((st) => !st.archivedAt)
      .sort((a, b) => a.position - b.position);
    if (!issue) {
      return active;
    }
    if (active.some((st) => st.key === issue.status)) {
      return active;
    }
    const currentArchived = statuses.find((st) => st.key === issue.status);
    return currentArchived ? [...active, currentArchived] : active;
  }, [statuses, issue]);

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
  const [status, setStatus] = useState('todo');
  const [priority, setPriority] = useState<IssuePriority>('medium');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const initializedKeyRef = useRef<string | null>(null);
  const daemonBridge = getDesktopBridge().daemon;
  const canPickWorkdir = Boolean(daemonBridge?.pickWorkdir);

  useEffect(() => {
    if (!isOpen || !issue) {
      initializedKeyRef.current = null;
      return;
    }

    const openKey = `${issue.id}:${issue.updatedAt}`;
    if (initializedKeyRef.current !== openKey) {
      initializedKeyRef.current = openKey;
      setTitle(issue.title);
      setDescription(issue.description ?? '');
      setWorkdir(issue.workdir ?? '');
      setStatus(issue.status);
      setPriority(issue.priority);
      setSelectedIds(sanitizeAssigneeIds(issue.assigneeIds, validAssigneeIds));
      setConfirmingDelete(false);
      setSubmitError(null);
      setWorkdirError(null);
      return;
    }

    setSelectedIds((prev) => {
      const pruned = prev.filter((id) => validAssigneeIds.has(id));
      return pruned.length === prev.length ? prev : pruned;
    });
  }, [isOpen, issue, validAssigneeIds]);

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
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const isMultiAssignee = selectedIds.length >= 2;
  const chatModeBadgeText =
    selectedIds.length === 0
      ? '未指派成员'
      : selectedIds.length === 1
        ? '1 位成员 · 任务单聊'
        : `${selectedIds.length} 位成员 · 任务群聊`;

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
    if (!issue || !title.trim() || submitting || deleting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const trimmedWorkdir = workdir.trim();
      const shouldIncludeWorkdir =
        trimmedWorkdir.length > 0 || Boolean(issue.workdir?.trim());
      await onUpdateIssue(issue.id, {
        title: title.trim(),
        description: description.trim(),
        status,
        priority,
        assigneeIds: selectedIds,
        ...(shouldIncludeWorkdir ? { workdir: trimmedWorkdir } : {}),
      });
      onOpenChange(false);
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : '保存任务失败，请稍后重试'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!issue || deleting || submitting) {
      return;
    }
    setDeleting(true);
    setSubmitError(null);
    try {
      await onDeleteIssue(issue.id);
      setConfirmingDelete(false);
      onOpenChange(false);
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : '删除任务失败，请稍后重试'
      );
    } finally {
      setDeleting(false);
    }
  };

  const busy = submitting || deleting;
  const selectedStatusEntry = selectableStatuses.find((s) => s.key === status);

  return (
    <Modal.Backdrop
      isOpen={isOpen && issue !== null}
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
              <div className="flex items-center gap-2">
                <Modal.Heading className="text-[19px] font-bold tracking-[-0.015em] text-ink">
                  编辑任务
                </Modal.Heading>
                {issue ? (
                  <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-2xs font-semibold text-ink-secondary">
                    {issue.identifier}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-ui text-ink-secondary">
                修改任务标题、状态、优先级、指派成员或执行目录
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
              <div className="space-y-1.5">
                <label
                  htmlFor="edit-issue-title-input"
                  className="block text-ui font-semibold text-ink"
                >
                  任务标题
                </label>
                <input
                  id="edit-issue-title-input"
                  type="text"
                  required
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="请输入任务标题"
                  className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="edit-issue-description-input"
                  className="block text-ui font-semibold text-ink"
                >
                  任务描述（可选）
                </label>
                <textarea
                  id="edit-issue-description-input"
                  rows={2}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="补充目标、验收标准或相关上下文"
                  className="ui-input w-full resize-none px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="edit-issue-workdir"
                  className="block text-ui font-semibold text-ink"
                >
                  执行目录（可选）
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative min-w-0 flex-1">
                    <input
                      id="edit-issue-workdir"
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
                      disabled={pickingWorkdir || busy}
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
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="edit-issue-status-select"
                    className="block text-ui font-semibold text-ink"
                  >
                    任务状态
                  </label>
                  <div className="relative flex items-center">
                    {selectedStatusEntry ? (
                      <span className="pointer-events-none absolute left-3">
                        <IssueStatusIconBadge
                          icon={selectedStatusEntry.icon}
                          color={selectedStatusEntry.color}
                        />
                      </span>
                    ) : null}
                    <select
                      id="edit-issue-status-select"
                      value={status}
                      onChange={(event) => setStatus(event.target.value)}
                      className="ui-input w-full appearance-none py-2 pr-8 pl-9 text-ui"
                    >
                      {selectableStatuses.map((st) => (
                        <option key={st.id} value={st.key}>
                          {st.archivedAt ? `${st.name}（已归档）` : st.name}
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
                    data-testid="edit-issue-chat-mode-badge"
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

              {confirmingDelete ? (
                <div
                  role="alert"
                  className="space-y-2.5 rounded-card border border-danger/25 bg-danger-bg p-3.5"
                >
                  <p className="text-ui-xs font-medium text-danger">
                    删除任务将同时移除其绑定的任务会话，确认删除？
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleConfirmDelete()}
                      className="ui-btn-danger inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{deleting ? '删除中…' : '确认删除'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmingDelete(false)}
                      className="ui-btn-secondary h-8 cursor-pointer rounded-full px-3 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      取消删除
                    </button>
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

              <div className="flex items-center justify-between gap-2 pt-1">
                {!confirmingDelete ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setSubmitError(null);
                      setConfirmingDelete(true);
                    }}
                    className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-danger/25 bg-danger-bg/60 px-3.5 text-ui-xs font-medium text-danger transition-colors hover:bg-danger-bg disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>删除任务</span>
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onOpenChange(false)}
                    className="ui-btn-secondary h-10 cursor-pointer rounded-full px-4 text-ui font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={!title.trim() || busy}
                    className="ui-btn-primary h-10 cursor-pointer rounded-full px-5 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {submitting ? '保存中…' : '保存修改'}
                  </button>
                </div>
              </div>
            </form>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
