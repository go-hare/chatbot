import { useMemo, useState, type DragEvent } from 'react';
import { useIssueStore } from '@chatbot/issue-data-access';
import type {
  AgentSender,
  CreateIssueInput,
  CreateIssueStatusInput,
  IssuePriority,
  IssueStatusEntry,
  Sender,
  TeamIssue,
  UpdateIssueInput,
  UpdateIssueStatusInput,
  Workspace,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Building2,
  ChevronDown,
  Filter,
  Folder,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  User,
  Users,
} from 'lucide-react';
import { CreateIssueModal } from './create-issue-modal';
import { EditIssueModal } from './edit-issue-modal';
import { StatusEditorModal } from './status-editor-modal';
import { IssueStatusIconBadge } from './status-icon';

const PRIORITY_BADGE_MAP: Record<
  IssuePriority,
  { readonly label: string; readonly className: string }
> = {
  urgent: {
    label: '紧急',
    className: 'bg-danger-bg text-danger',
  },
  high: {
    label: '高',
    className: 'bg-status-warn-bg text-status-warn-ink',
  },
  medium: {
    label: '中',
    className: 'bg-brand-violet-soft text-brand-violet',
  },
  low: {
    label: '低',
    className: 'bg-surface-muted text-ink-muted',
  },
};

function formatWorkdirBasename(workdir: string): string {
  const trimmed = workdir.trim();
  const normalized = trimmed.replace(/[\\/]+$/, '');
  if (!normalized) {
    return trimmed;
  }
  const segments = normalized.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? trimmed;
}

export interface IssueBoardViewProps {
  readonly workspaceName?: string;
  readonly workspaces?: readonly Workspace[];
  readonly activeWorkspaceId?: string;
  readonly currentUserId?: string;
  readonly members: readonly WorkspaceMember[];
  readonly availableAgents: readonly AgentSender[];
  readonly filterAgentId?: string | null;
  readonly onSwitchWorkspace?: (workspaceId: string) => void | Promise<void>;
  readonly onOpenIssueChat: (groupId: string) => void;
  readonly onUpdateIssue?: (
    issueId: string,
    patch: UpdateIssueInput
  ) => Promise<void>;
  readonly onDeleteIssue?: (issueId: string) => Promise<void>;
}

export function IssueBoardView({
  workspaceName = '核心研发空间',
  workspaces,
  activeWorkspaceId,
  currentUserId,
  members,
  availableAgents,
  filterAgentId = null,
  onSwitchWorkspace,
  onOpenIssueChat,
  onUpdateIssue,
  onDeleteIssue,
}: IssueBoardViewProps) {
  const statuses = useIssueStore((s) => s.statuses);
  const issues = useIssueStore((s) => s.issues);
  const loading = useIssueStore((s) => s.loading);
  const error = useIssueStore((s) => s.error);
  const createIssue = useIssueStore((s) => s.createIssue);
  const updateIssue = useIssueStore((s) => s.updateIssue);
  const deleteIssue = useIssueStore((s) => s.deleteIssue);
  const createStatus = useIssueStore((s) => s.createStatus);
  const updateStatus = useIssueStore((s) => s.updateStatus);
  const reorderStatuses = useIssueStore((s) => s.reorderStatuses);
  const deleteStatus = useIssueStore((s) => s.deleteStatus);

  const [showAllDespiteAgentFilter, setShowAllDespiteAgentFilter] =
    useState(false);
  const [createIssueOpen, setCreateIssueOpen] = useState(false);
  const [createDefaultStatusKey, setCreateDefaultStatusKey] = useState<
    string | undefined
  >(undefined);
  const [editingIssueId, setEditingIssueId] = useState<string | null>(null);
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [editingStatus, setEditingStatus] = useState<IssueStatusEntry | null>(
    null
  );
  const [draggingIssueId, setDraggingIssueId] = useState<string | null>(null);
  const [dragOverStatusKey, setDragOverStatusKey] = useState<string | null>(
    null
  );

  const activeStatuses = useMemo(
    () =>
      statuses
        .filter((st) => !st.archivedAt)
        .sort((a, b) => a.position - b.position),
    [statuses]
  );

  const archivedStatusesCount = useMemo(
    () => statuses.filter((st) => Boolean(st.archivedAt)).length,
    [statuses]
  );

  const editingIssue = useMemo(
    () =>
      editingIssueId
        ? (issues.find((item) => item.id === editingIssueId) ?? null)
        : null,
    [editingIssueId, issues]
  );

  const orderedWorkspaces = useMemo(() => {
    if (!workspaces || workspaces.length === 0) {
      return [] as readonly Workspace[];
    }
    return [...workspaces].sort((a, b) => {
      const aPersonal = a.kind === 'personal' ? 0 : 1;
      const bPersonal = b.kind === 'personal' ? 0 : 1;
      return aPersonal - bPersonal;
    });
  }, [workspaces]);

  const activeWorkspace = useMemo(
    () =>
      orderedWorkspaces.find((ws) => ws.id === activeWorkspaceId) ??
      orderedWorkspaces[0] ??
      null,
    [orderedWorkspaces, activeWorkspaceId]
  );

  const boardAvailableAgents = useMemo(() => {
    if (!activeWorkspaceId) {
      return availableAgents;
    }
    if (activeWorkspace?.kind === 'personal') {
      return availableAgents.filter(
        (agent) =>
          !currentUserId ||
          !agent.ownerId ||
          agent.ownerId === currentUserId ||
          Boolean(agent.mountedWorkspaceIds?.includes(activeWorkspaceId))
      );
    }
    return availableAgents.filter((agent) => {
      if (agent.mountedWorkspaceIds !== undefined) {
        return agent.mountedWorkspaceIds.includes(activeWorkspaceId);
      }
      return !agent.workspaceId || agent.workspaceId === activeWorkspaceId;
    });
  }, [
    availableAgents,
    activeWorkspaceId,
    activeWorkspace?.kind,
    currentUserId,
  ]);

  const senderDirectory = useMemo(() => {
    const map = new Map<string, Sender>();
    for (const member of members) {
      map.set(member.userId, {
        kind: 'human',
        id: member.userId,
        name: member.name,
        avatar: member.avatar,
      });
    }
    for (const agent of availableAgents) {
      map.set(agent.id, agent);
    }
    return map;
  }, [members, availableAgents]);

  const filterAgent = useMemo(
    () =>
      filterAgentId
        ? (availableAgents.find((a) => a.id === filterAgentId) ?? null)
        : null,
    [filterAgentId, availableAgents]
  );

  const isAgentFilterActive = Boolean(
    filterAgentId && !showAllDespiteAgentFilter
  );

  const visibleIssues = useMemo(() => {
    if (!isAgentFilterActive || !filterAgentId) {
      return issues;
    }
    return issues.filter((issue) => issue.assigneeIds.includes(filterAgentId));
  }, [issues, isAgentFilterActive, filterAgentId]);

  const issuesByStatusKey = useMemo(() => {
    const map = new Map<string, TeamIssue[]>();
    for (const st of activeStatuses) {
      map.set(st.key, []);
    }
    for (const issue of visibleIssues) {
      const bucket = map.get(issue.status);
      if (bucket) {
        bucket.push(issue);
      } else if (activeStatuses[0]) {
        const fallbackBucket = map.get(activeStatuses[0].key);
        fallbackBucket?.push(issue);
      }
    }
    return map;
  }, [activeStatuses, visibleIssues]);

  const handleMoveColumn = async (statusId: string, direction: -1 | 1) => {
    const idx = activeStatuses.findIndex((st) => st.id === statusId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= activeStatuses.length) {
      return;
    }
    const nextIds = activeStatuses.map((st) => st.id);
    const [moved] = nextIds.splice(idx, 1);
    if (!moved) {
      return;
    }
    nextIds.splice(targetIdx, 0, moved);
    await reorderStatuses(nextIds);
  };

  const handleOpenCreateIssue = (statusKey?: string) => {
    setCreateDefaultStatusKey(statusKey);
    setCreateIssueOpen(true);
  };

  const handleOpenCreateStatus = () => {
    setEditingStatus(null);
    setStatusModalOpen(true);
  };

  const handleOpenEditStatus = (status: IssueStatusEntry) => {
    setEditingStatus(status);
    setStatusModalOpen(true);
  };

  const handleCreateIssueSubmit = async (input: CreateIssueInput) => {
    await createIssue(input);
  };

  const handleUpdateIssueSubmit = async (
    issueId: string,
    patch: UpdateIssueInput
  ) => {
    if (onUpdateIssue) {
      await onUpdateIssue(issueId, patch);
      return;
    }
    await updateIssue(issueId, patch);
  };

  const handleDeleteIssueSubmit = async (issueId: string) => {
    if (onDeleteIssue) {
      await onDeleteIssue(issueId);
      return;
    }
    await deleteIssue(issueId);
  };

  const handleCreateStatusSubmit = async (input: CreateIssueStatusInput) => {
    await createStatus(input);
  };

  const handleUpdateStatusSubmit = async (
    statusId: string,
    patch: UpdateIssueStatusInput
  ) => {
    await updateStatus(statusId, patch);
  };

  const handleDeleteStatusSubmit = async (
    statusId: string,
    fallbackStatusKey?: string
  ) => {
    await deleteStatus(statusId, fallbackStatusKey);
  };

  const handleCardDragStart = (
    event: DragEvent<HTMLElement>,
    issueId: string
  ) => {
    event.dataTransfer?.setData('text/plain', issueId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
    setDraggingIssueId(issueId);
  };

  const handleCardDragEnd = () => {
    setDraggingIssueId(null);
    setDragOverStatusKey(null);
  };

  const handleColumnDragOver = (
    event: DragEvent<HTMLDivElement>,
    statusKey: string
  ) => {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    if (dragOverStatusKey !== statusKey) {
      setDragOverStatusKey(statusKey);
    }
  };

  const handleColumnDragLeave = (
    event: DragEvent<HTMLDivElement>,
    statusKey: string
  ) => {
    const related = event.relatedTarget as Node | null;
    if (!related || !event.currentTarget.contains(related)) {
      setDragOverStatusKey((prev) => (prev === statusKey ? null : prev));
    }
  };

  const handleColumnDrop = (
    event: DragEvent<HTMLDivElement>,
    targetStatusKey: string
  ) => {
    event.preventDefault();
    const droppedIssueId =
      event.dataTransfer?.getData('text/plain') || draggingIssueId;
    setDraggingIssueId(null);
    setDragOverStatusKey(null);
    if (!droppedIssueId) {
      return;
    }
    const targetIssue = issues.find((item) => item.id === droppedIssueId);
    if (!targetIssue || targetIssue.status === targetStatusKey) {
      return;
    }
    void updateIssue(droppedIssueId, { status: targetStatusKey });
  };

  return (
    <section
      aria-label="团队任务看板"
      className="ui-page-gradient flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <header className="desktop-drag-region ui-header-gradient flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h1 className="text-[18px] font-bold tracking-[-0.015em] text-ink">
            任务看板
          </h1>
          {orderedWorkspaces.length > 0 && onSwitchWorkspace ? (
            <div
              role="group"
              aria-label="切换看板空间"
              className="desktop-no-drag inline-flex flex-wrap items-center gap-1 rounded-full border border-line bg-surface-muted p-0.5"
            >
              {orderedWorkspaces.map((ws) => {
                const isSelected = ws.id === activeWorkspace?.id;
                const isPersonal = ws.kind === 'personal';
                return (
                  <button
                    key={ws.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      if (!isSelected) {
                        void onSwitchWorkspace(ws.id);
                      }
                    }}
                    className={cn(
                      'desktop-no-drag inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-ui-xs font-semibold transition-all',
                      isSelected
                        ? 'bg-surface text-ink shadow-card'
                        : 'text-ink-muted hover:text-ink'
                    )}
                  >
                    {isPersonal ? (
                      <User className="h-3 w-3 shrink-0 text-brand-human" />
                    ) : (
                      <Building2 className="h-3 w-3 shrink-0 text-brand-violet" />
                    )}
                    <span className="max-w-[140px] truncate">{ws.name}</span>
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-[1px] font-mono text-[10px] font-medium',
                        isSelected
                          ? 'bg-surface-muted text-ink-secondary'
                          : 'bg-surface/70 text-ink-subtle'
                      )}
                    >
                      {ws.issuePrefix}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-ui-xs font-medium text-ink-secondary">
              {workspaceName}
            </span>
          )}
          <span className="text-ui-xs text-ink-muted">
            {activeStatuses.length} 个状态 · {visibleIssues.length} 项任务
          </span>

          {filterAgentId ? (
            <button
              type="button"
              onClick={() => setShowAllDespiteAgentFilter((prev) => !prev)}
              className={cn(
                'desktop-no-drag inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-ui-xs font-medium transition-colors',
                isAgentFilterActive
                  ? 'border-brand-violet/30 bg-brand-violet-soft text-brand-violet'
                  : 'border-line bg-surface-muted text-ink-secondary hover:bg-surface-hover'
              )}
            >
              <Filter className="h-3 w-3" />
              <span>
                {isAgentFilterActive
                  ? `仅看 ${filterAgent?.name ?? filterAgentId} · 点击显示全部`
                  : `已显示全部任务 · 点击仅看 ${filterAgent?.name ?? filterAgentId}`}
              </span>
            </button>
          ) : null}
        </div>

        <div className="desktop-no-drag flex items-center gap-2">
          {archivedStatusesCount > 0 ? (
            <button
              type="button"
              onClick={handleOpenCreateStatus}
              className="desktop-no-drag ui-btn-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-ui font-medium"
            >
              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              <span>已归档列 ({archivedStatusesCount})</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={handleOpenCreateStatus}
            className="desktop-no-drag ui-btn-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-ui font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加状态</span>
          </button>
          <button
            type="button"
            onClick={() => handleOpenCreateIssue()}
            className="desktop-no-drag ui-btn-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-4 text-ui font-semibold"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建任务</span>
          </button>
        </div>
      </header>

      {error ? (
        <div
          role="alert"
          className="mx-6 mt-3 rounded-item border border-danger/20 bg-danger-bg px-3.5 py-2 text-ui-xs text-danger"
        >
          {error}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden px-6 py-5">
        {loading && activeStatuses.length === 0 ? (
          <div className="flex h-full items-center justify-center text-ui text-ink-muted">
            正在加载任务看板…
          </div>
        ) : (
          <div className="flex h-full items-start gap-4">
            {activeStatuses.map((status, columnIndex) => {
              const columnIssues = issuesByStatusKey.get(status.key) ?? [];
              const isDropTarget = dragOverStatusKey === status.key;
              return (
                <div
                  key={status.id}
                  data-testid={`issue-column-${status.key}`}
                  data-status-column={status.key}
                  onDragOver={(event) =>
                    handleColumnDragOver(event, status.key)
                  }
                  onDragLeave={(event) =>
                    handleColumnDragLeave(event, status.key)
                  }
                  onDrop={(event) => handleColumnDrop(event, status.key)}
                  className={cn(
                    'flex max-h-full w-[304px] shrink-0 flex-col rounded-panel border border-line bg-surface/65 backdrop-blur-sm transition-colors',
                    isDropTarget &&
                      'ring-2 ring-brand-violet/40 bg-brand-violet-soft/30'
                  )}
                >
                  <div className="flex items-center gap-2 px-3.5 py-3">
                    <IssueStatusIconBadge
                      icon={status.icon}
                      color={status.color}
                    />
                    <span className="truncate text-ui font-semibold text-ink">
                      {status.name}
                    </span>
                    <span className="rounded-full bg-surface px-2 py-0.5 text-2xs font-semibold text-ink-muted">
                      {columnIssues.length}
                    </span>

                    <div className="ml-auto flex items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={`编辑状态 ${status.name}`}
                        onClick={() => handleOpenEditStatus(status)}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-chip text-ink-muted transition-colors hover:bg-surface hover:text-ink"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`左移状态 ${status.name}`}
                        disabled={columnIndex === 0}
                        onClick={() => void handleMoveColumn(status.id, -1)}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-chip text-ink-muted transition-colors hover:bg-surface hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <ArrowLeft className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`右移状态 ${status.name}`}
                        disabled={columnIndex === activeStatuses.length - 1}
                        onClick={() => void handleMoveColumn(status.id, 1)}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-chip text-ink-muted transition-colors hover:bg-surface hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <ArrowRight className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`归档或删除状态 ${status.name}`}
                        onClick={() => handleOpenEditStatus(status)}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-chip text-ink-muted transition-colors hover:bg-danger-bg hover:text-danger"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-2.5 pb-2.5">
                    {columnIssues.map((issue) => {
                      const priorityMeta = PRIORITY_BADGE_MAP[issue.priority];
                      const assignees = issue.assigneeIds
                        .map((id) => senderDirectory.get(id))
                        .filter((s): s is Sender => Boolean(s));

                      return (
                        <article
                          key={issue.id}
                          draggable
                          data-issue-id={issue.id}
                          data-testid={`issue-card-${issue.identifier}`}
                          onDragStart={(event) =>
                            handleCardDragStart(event, issue.id)
                          }
                          onDragEnd={handleCardDragEnd}
                          className={cn(
                            'group cursor-grab rounded-card border border-line bg-surface/95 p-3 shadow-card transition-all hover:border-line-strong active:cursor-grabbing',
                            draggingIssueId === issue.id &&
                              'opacity-60 ring-2 ring-brand-violet/40'
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-2xs font-semibold text-ink-muted">
                              {issue.identifier}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <span
                                className={cn(
                                  'rounded-full px-2 py-0.5 text-2xs font-medium',
                                  priorityMeta.className
                                )}
                              >
                                {priorityMeta.label}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-2xs font-medium text-ink-secondary">
                                {issue.chatMode === 'group' ? (
                                  <>
                                    <Users className="h-2.5 w-2.5" />
                                    <span>群聊</span>
                                  </>
                                ) : (
                                  <>
                                    <MessageSquare className="h-2.5 w-2.5" />
                                    <span>单聊</span>
                                  </>
                                )}
                              </span>
                              <button
                                type="button"
                                aria-label={`编辑任务 ${issue.identifier}`}
                                title="编辑任务"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setEditingIssueId(issue.id);
                                }}
                                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-chip text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink"
                              >
                                <Pencil
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                              </button>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => onOpenIssueChat(issue.groupId)}
                            className="mt-2 block w-full cursor-pointer text-left text-ui-md font-semibold leading-snug text-ink transition-colors group-hover:text-brand-violet"
                          >
                            {issue.title}
                          </button>

                          {issue.description ? (
                            <p className="mt-1 line-clamp-2 text-ui-xs leading-relaxed text-ink-muted">
                              {issue.description}
                            </p>
                          ) : null}

                          {issue.workdir?.trim() ? (
                            <div className="mt-2 flex items-center">
                              <span
                                data-testid={`issue-workdir-${issue.identifier}`}
                                title={issue.workdir}
                                className="inline-flex max-w-full items-center gap-1 rounded-chip bg-surface-muted px-2 py-0.5 font-mono text-2xs text-ink-muted"
                              >
                                <Folder
                                  className="h-3 w-3 shrink-0 text-ink-subtle"
                                  aria-hidden="true"
                                />
                                <span className="truncate">
                                  {formatWorkdirBasename(issue.workdir)}
                                </span>
                              </span>
                            </div>
                          ) : null}

                          <div className="mt-3 flex items-center justify-between gap-2 border-t border-line-subtle pt-2.5">
                            <div className="flex items-center -space-x-1.5">
                              {assignees.slice(0, 4).map((assignee) => (
                                <span
                                  key={assignee.id}
                                  title={assignee.name}
                                  className="inline-flex rounded-full ring-2 ring-surface"
                                >
                                  <AgentAvatar
                                    sender={assignee}
                                    size="xs"
                                    showStatusDot={false}
                                  />
                                </span>
                              ))}
                              {assignees.length > 4 ? (
                                <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface-muted text-2xs font-semibold text-ink-muted ring-2 ring-surface">
                                  +{assignees.length - 4}
                                </span>
                              ) : null}
                              {assignees.length === 0 ? (
                                <span className="text-2xs text-ink-subtle">
                                  未指派
                                </span>
                              ) : null}
                            </div>

                            <div className="relative inline-flex shrink-0 items-center">
                              <select
                                aria-label={`切换任务 ${issue.identifier} 状态`}
                                value={issue.status}
                                onClick={(event) => event.stopPropagation()}
                                onChange={(event) => {
                                  event.stopPropagation();
                                  void updateIssue(issue.id, {
                                    status: event.target.value,
                                  });
                                }}
                                className="h-6 cursor-pointer appearance-none rounded-chip border border-line bg-surface-muted pr-6 pl-2.5 text-2xs leading-none font-medium text-ink-secondary transition-colors hover:border-line-strong hover:text-ink focus:border-line-ink focus:outline-none"
                              >
                                {activeStatuses.map((st) => (
                                  <option key={st.id} value={st.key}>
                                    {st.name}
                                  </option>
                                ))}
                              </select>
                              <ChevronDown
                                className="pointer-events-none absolute right-2 h-3 w-3 text-ink-muted"
                                aria-hidden="true"
                              />
                            </div>
                          </div>
                        </article>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => handleOpenCreateIssue(status.key)}
                      className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-item border border-dashed border-line-strong py-2 text-ui-xs font-medium text-ink-muted transition-colors hover:bg-surface hover:text-ink"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>在「{status.name}」新建任务</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <CreateIssueModal
        isOpen={createIssueOpen}
        onOpenChange={setCreateIssueOpen}
        statuses={statuses}
        members={members}
        availableAgents={boardAvailableAgents}
        isPersonalSpace={activeWorkspace?.kind === 'personal'}
        defaultStatusKey={createDefaultStatusKey}
        defaultAssigneeIds={
          filterAgentId &&
          isAgentFilterActive &&
          boardAvailableAgents.some((agent) => agent.id === filterAgentId)
            ? [filterAgentId]
            : []
        }
        onCreateIssue={handleCreateIssueSubmit}
      />

      <EditIssueModal
        isOpen={editingIssue !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditingIssueId(null);
          }
        }}
        issue={editingIssue}
        statuses={statuses}
        members={members}
        availableAgents={boardAvailableAgents}
        isPersonalSpace={activeWorkspace?.kind === 'personal'}
        onUpdateIssue={handleUpdateIssueSubmit}
        onDeleteIssue={handleDeleteIssueSubmit}
      />

      <StatusEditorModal
        isOpen={statusModalOpen}
        onOpenChange={setStatusModalOpen}
        editingStatus={editingStatus}
        allStatuses={statuses}
        onCreateStatus={handleCreateStatusSubmit}
        onUpdateStatus={handleUpdateStatusSubmit}
        onDeleteStatus={handleDeleteStatusSubmit}
      />
    </section>
  );
}
