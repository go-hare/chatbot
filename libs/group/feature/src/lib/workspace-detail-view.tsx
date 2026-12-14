import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  buildWorkspaceInviteUrl,
  extractInviteCode,
  resolveAgentPlatformMeta,
  type AgentSender,
  type HumanSender,
  type JoinWorkspaceResponse,
  type UpdateWorkspaceInput,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceMember,
} from '@chatbot/shared-util-domain';
import {
  AgentAvatar,
  PlatformBadge,
  WakeStateBadge,
  cn,
} from '@chatbot/shared-ui';
import {
  Archive,
  Bot,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crown,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Shield,
  UserPlus,
  X,
} from 'lucide-react';

export interface WorkspaceDetailViewProps {
  readonly currentUser: HumanSender | null;
  readonly workspaces: readonly Workspace[];
  readonly activeWorkspaceId: string;
  readonly members: readonly WorkspaceMember[];
  readonly agents: readonly AgentSender[];
  readonly onSwitchWorkspace: (workspaceId: string) => void | Promise<void>;
  readonly onCreateWorkspace: (
    name: string,
    issuePrefix?: string
  ) => void | Promise<void>;
  readonly onUpdateWorkspace: (
    workspaceId: string,
    patch: UpdateWorkspaceInput
  ) => void | Promise<void>;
  readonly onCreateInvite: (workspaceId?: string) => Promise<WorkspaceInvite>;
  readonly onJoinWorkspace: (code: string) => Promise<JoinWorkspaceResponse>;
  readonly onMountAgent?: (
    workspaceId: string,
    agentId: string
  ) => void | Promise<void>;
  readonly onUnmountAgent?: (
    workspaceId: string,
    agentId: string
  ) => void | Promise<void>;
  readonly onRemoveMember?: (
    workspaceId: string,
    userId: string
  ) => Promise<void> | void;
  readonly archivedAgents?: readonly AgentSender[];
  readonly onRestoreAgent?: (agentId: string) => Promise<void> | void;
  readonly onSelectAgent?: (agent: AgentSender) => void;
  readonly onSelectMember?: (member: HumanSender) => void;
}

type DetailTab = 'all' | 'members' | 'agents' | 'invites';
type SwitcherSubForm = 'none' | 'create' | 'join';

const ROLE_META: Record<
  string,
  {
    readonly label: string;
    readonly pillClass: string;
    readonly icon: 'crown' | 'shield' | 'none';
  }
> = {
  owner: {
    label: '所有者',
    pillClass: 'bg-status-warn-bg text-status-warn-ink',
    icon: 'crown',
  },
  admin: {
    label: '管理员',
    pillClass: 'bg-brand-violet-soft text-brand-violet',
    icon: 'shield',
  },
};

function resolveRoleMeta(role: string) {
  return (
    ROLE_META[role.toLowerCase()] ?? {
      label: '成员',
      pillClass: 'bg-surface-muted text-ink-secondary',
      icon: 'none' as const,
    }
  );
}

function formatJoinedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '已加入';
  }
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}/${mm}/${dd} 加入`;
}

function formatExpiryTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '有效期 24 小时';
  }
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `有效期至 ${yyyy}/${mm}/${dd} ${hh}:${min}`;
}

function isOwnedByCurrentUser(
  agent: AgentSender,
  currentUser: HumanSender | null
): boolean {
  if (!currentUser) {
    return false;
  }
  if (agent.ownerId) {
    return agent.ownerId === currentUser.id;
  }
  if (agent.ownerName) {
    return agent.ownerName === currentUser.name;
  }
  return true;
}

function toHumanSender(
  member: WorkspaceMember,
  currentUser: HumanSender | null
): HumanSender {
  return {
    kind: 'human',
    id: member.userId,
    name: member.name,
    avatar: member.avatar,
    isSelf: Boolean(currentUser && member.userId === currentUser.id),
  };
}

function resolveAgentPlatformLabel(agent: AgentSender): string {
  const meta = resolveAgentPlatformMeta(agent);
  return meta.id === 'other' ? agent.badge || meta.displayName : meta.displayName;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  const desktopCopy = (
    window as {
      readonly chatbotDesktop?: {
        readonly copyText?: (value: string) => Promise<boolean>;
      };
    }
  ).chatbotDesktop?.copyText;
  if (typeof desktopCopy === 'function') {
    try {
      const ok = await desktopCopy(text);
      if (ok) {
        return true;
      }
    } catch {
      // Fall through to browser clipboard API
    }
  }
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.clipboard?.writeText !== 'function'
  ) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function WorkspaceDetailView({
  currentUser,
  workspaces,
  activeWorkspaceId,
  members,
  agents,
  onSwitchWorkspace,
  onCreateWorkspace,
  onUpdateWorkspace,
  onCreateInvite,
  onJoinWorkspace,
  onMountAgent,
  onUnmountAgent,
  onRemoveMember,
  archivedAgents = [],
  onRestoreAgent,
  onSelectAgent,
  onSelectMember,
}: WorkspaceDetailViewProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Switcher popover state
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherSubForm, setSwitcherSubForm] =
    useState<SwitcherSubForm>('none');
  const [newWsName, setNewWsName] = useState('');
  const [newWsPrefix, setNewWsPrefix] = useState('');
  const [switcherJoinCode, setSwitcherJoinCode] = useState('');
  const [switcherBusy, setSwitcherBusy] = useState(false);
  const [switcherError, setSwitcherError] = useState<string | null>(null);
  const switcherRef = useRef<HTMLDivElement | null>(null);

  // Edit workspace popover state
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPrefix, setEditPrefix] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const editRef = useRef<HTMLDivElement | null>(null);

  // Mount my agents popover state
  const [mountPopoverOpen, setMountPopoverOpen] = useState(false);
  const [mountingAgentId, setMountingAgentId] = useState<string | null>(null);
  const [mountError, setMountError] = useState<string | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);

  // Remove / leave member state
  const [confirmRemoveMemberId, setConfirmRemoveMemberId] = useState<
    string | null
  >(null);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);
  const [archivedAgentsExpanded, setArchivedAgentsExpanded] = useState(false);
  const [restoringAgentId, setRestoringAgentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Invites & join state
  const [invites, setInvites] = useState<readonly WorkspaceInvite[]>([]);
  const [latestInvite, setLatestInvite] = useState<WorkspaceInvite | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [tabJoinCode, setTabJoinCode] = useState('');
  const [tabJoinBusy, setTabJoinBusy] = useState(false);
  const [tabJoinMessage, setTabJoinMessage] = useState<{
    readonly tone: 'success' | 'error';
    readonly text: string;
  } | null>(null);

  const teamWorkspaces = useMemo(
    () => workspaces.filter((ws) => ws.kind !== 'personal'),
    [workspaces]
  );

  const activeWorkspace = useMemo(
    () =>
      teamWorkspaces.find((ws) => ws.id === activeWorkspaceId) ??
      teamWorkspaces[0] ??
      null,
    [teamWorkspaces, activeWorkspaceId]
  );

  useEffect(() => {
    const selectedWs = workspaces.find((ws) => ws.id === activeWorkspaceId);
    if (selectedWs?.kind === 'personal' && teamWorkspaces[0]) {
      void onSwitchWorkspace(teamWorkspaces[0].id);
    }
  }, [workspaces, activeWorkspaceId, teamWorkspaces, onSwitchWorkspace]);

  useEffect(() => {
    setConfirmRemoveMemberId(null);
    setActionError(null);
    setEditError(null);
  }, [activeWorkspace?.id]);

  const currentMemberRole = useMemo(
    () =>
      members
        .find((m) => currentUser && m.userId === currentUser.id)
        ?.role.toLowerCase(),
    [members, currentUser]
  );

  const workspaceInvites = useMemo(
    () =>
      activeWorkspace
        ? invites.filter((inv) => inv.workspaceId === activeWorkspace.id)
        : invites,
    [invites, activeWorkspace]
  );

  const visibleBannerInvite =
    latestInvite &&
    (!activeWorkspace || latestInvite.workspaceId === activeWorkspace.id)
      ? latestInvite
      : null;

  useEffect(() => {
    if (!switcherOpen && !editOpen && !mountPopoverOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setSwitcherOpen(false);
        setEditOpen(false);
        setMountPopoverOpen(false);
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (switcherOpen && !switcherRef.current?.contains(target)) {
        setSwitcherOpen(false);
      }
      if (editOpen && !editRef.current?.contains(target)) {
        setEditOpen(false);
      }
      if (mountPopoverOpen && !mountRef.current?.contains(target)) {
        setMountPopoverOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [switcherOpen, editOpen, mountPopoverOpen]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const mountedAgents = useMemo(() => {
    if (!activeWorkspace) {
      return [];
    }
    return agents.filter((agent) => {
      if (agent.archivedAt) {
        return false;
      }
      if (agent.mountedWorkspaceIds !== undefined) {
        return agent.mountedWorkspaceIds.includes(activeWorkspace.id);
      }
      return !agent.workspaceId || agent.workspaceId === activeWorkspace.id;
    });
  }, [agents, activeWorkspace]);

  const mountedAgentIdSet = useMemo(
    () => new Set(mountedAgents.map((agent) => agent.id)),
    [mountedAgents]
  );

  const ownPersonalAgents = useMemo(
    () =>
      agents.filter(
        (agent) => !agent.archivedAt && isOwnedByCurrentUser(agent, currentUser)
      ),
    [agents, currentUser]
  );

  const filteredMembers = useMemo(() => {
    if (!normalizedQuery) {
      return members;
    }
    return members.filter((member) => {
      const roleLabel = resolveRoleMeta(member.role).label.toLowerCase();
      return (
        member.name.toLowerCase().includes(normalizedQuery) ||
        roleLabel.includes(normalizedQuery)
      );
    });
  }, [members, normalizedQuery]);

  const filteredAgents = useMemo(() => {
    if (!normalizedQuery) {
      return mountedAgents;
    }
    return mountedAgents.filter((agent) => {
      const platformLabel = resolveAgentPlatformLabel(agent).toLowerCase();
      return (
        agent.name.toLowerCase().includes(normalizedQuery) ||
        agent.badge.toLowerCase().includes(normalizedQuery) ||
        agent.platform.toLowerCase().includes(normalizedQuery) ||
        platformLabel.includes(normalizedQuery) ||
        (agent.ownerName?.toLowerCase().includes(normalizedQuery) ?? false)
      );
    });
  }, [mountedAgents, normalizedQuery]);

  const filteredArchivedAgents = useMemo(() => {
    const list = archivedAgents.filter((agent) => Boolean(agent.archivedAt));
    if (!normalizedQuery) {
      return list;
    }
    return list.filter((agent) => {
      const platformLabel = resolveAgentPlatformLabel(agent).toLowerCase();
      return (
        agent.name.toLowerCase().includes(normalizedQuery) ||
        agent.badge.toLowerCase().includes(normalizedQuery) ||
        agent.platform.toLowerCase().includes(normalizedQuery) ||
        platformLabel.includes(normalizedQuery) ||
        (agent.ownerName?.toLowerCase().includes(normalizedQuery) ?? false)
      );
    });
  }, [archivedAgents, normalizedQuery]);

  const filteredInvites = useMemo(() => {
    if (!normalizedQuery) {
      return workspaceInvites;
    }
    return workspaceInvites.filter(
      (inv) =>
        inv.code.toLowerCase().includes(normalizedQuery) ||
        buildWorkspaceInviteUrl(inv.code).toLowerCase().includes(normalizedQuery)
    );
  }, [workspaceInvites, normalizedQuery]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopyInviteText = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (!ok) {
      return;
    }
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    setCopiedKey(key);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleGenerateInvite = async () => {
    if (creatingInvite || !activeWorkspace) {
      return;
    }
    setCreatingInvite(true);
    setActionError(null);
    try {
      const invite = await onCreateInvite(activeWorkspace.id);
      setInvites((prev) => [
        invite,
        ...prev.filter((item) => item.code !== invite.code),
      ]);
      setLatestInvite(invite);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : '生成邀请码失败，请稍后重试'
      );
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleSelectWorkspace = (workspaceId: string) => {
    setSwitcherOpen(false);
    setSwitcherSubForm('none');
    setSwitcherError(null);
    if (workspaceId !== activeWorkspace?.id) {
      void onSwitchWorkspace(workspaceId);
    }
  };

  const handleCreateWorkspaceSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newWsName.trim();
    if (!trimmed || switcherBusy) {
      return;
    }
    setSwitcherBusy(true);
    setSwitcherError(null);
    try {
      await onCreateWorkspace(trimmed, newWsPrefix.trim() || undefined);
      setNewWsName('');
      setNewWsPrefix('');
      setSwitcherSubForm('none');
      setSwitcherOpen(false);
    } catch (err) {
      setSwitcherError(
        err instanceof Error ? err.message : '创建组织失败，请稍后重试'
      );
    } finally {
      setSwitcherBusy(false);
    }
  };

  const handleSwitcherJoinSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const code = extractInviteCode(switcherJoinCode);
    if (!code || switcherBusy) {
      return;
    }
    setSwitcherBusy(true);
    setSwitcherError(null);
    try {
      await onJoinWorkspace(code);
      setSwitcherJoinCode('');
      setSwitcherSubForm('none');
      setSwitcherOpen(false);
    } catch (err) {
      setSwitcherError(
        err instanceof Error ? err.message : '邀请码无效或已过期'
      );
    } finally {
      setSwitcherBusy(false);
    }
  };

  const handleTabJoinSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const code = extractInviteCode(tabJoinCode);
    if (!code || tabJoinBusy) {
      return;
    }
    setTabJoinBusy(true);
    setTabJoinMessage(null);
    try {
      const joined = await onJoinWorkspace(code);
      setTabJoinCode('');
      setTabJoinMessage({
        tone: 'success',
        text: `已加入组织「${joined.workspace.name}」`,
      });
    } catch (err) {
      setTabJoinMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : '邀请码无效或已过期',
      });
    } finally {
      setTabJoinBusy(false);
    }
  };

  const handleOpenEdit = () => {
    if (!activeWorkspace) {
      return;
    }
    setSwitcherOpen(false);
    setEditName(activeWorkspace.name);
    setEditDescription(activeWorkspace.description);
    setEditPrefix(activeWorkspace.issuePrefix);
    setEditError(null);
    setEditOpen((prev) => !prev);
  };

  const handleEditSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace || !editName.trim() || editBusy) {
      return;
    }
    setEditBusy(true);
    setEditError(null);
    try {
      await onUpdateWorkspace(activeWorkspace.id, {
        name: editName.trim(),
        description: editDescription.trim(),
        issuePrefix: editPrefix.trim().toUpperCase() || activeWorkspace.issuePrefix,
      });
      setEditOpen(false);
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : '更新组织信息失败，请稍后重试'
      );
    } finally {
      setEditBusy(false);
    }
  };

  const handleToggleMount = async (agentId: string, currentlyMounted: boolean) => {
    if (!activeWorkspace || mountingAgentId) {
      return;
    }
    const handler = currentlyMounted ? onUnmountAgent : onMountAgent;
    if (!handler) {
      return;
    }
    setMountingAgentId(agentId);
    setMountError(null);
    try {
      await handler(activeWorkspace.id, agentId);
    } catch (err) {
      setMountError(
        err instanceof Error
          ? err.message
          : currentlyMounted
            ? '移出组织失败，请稍后重试'
            : '挂载 Agent 失败，请稍后重试'
      );
    } finally {
      setMountingAgentId(null);
    }
  };

  const handleConfirmRemoveMember = async (
    userId: string,
    isSelfLeave: boolean
  ) => {
    if (!activeWorkspace || !onRemoveMember || removingMemberId) {
      return;
    }
    setRemovingMemberId(userId);
    setActionError(null);
    try {
      await onRemoveMember(activeWorkspace.id, userId);
      setConfirmRemoveMemberId((current) =>
        current === userId ? null : current
      );
    } catch (err) {
      setConfirmRemoveMemberId(null);
      setActionError(
        err instanceof Error
          ? err.message
          : isSelfLeave
            ? '退出组织失败，请稍后重试'
            : '移出成员失败，请稍后重试'
      );
    } finally {
      setRemovingMemberId(null);
    }
  };

  const handleRestoreAgent = async (agentId: string) => {
    if (!onRestoreAgent || restoringAgentId) {
      return;
    }
    setRestoringAgentId(agentId);
    setActionError(null);
    try {
      await onRestoreAgent(agentId);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : '恢复启用 Agent 失败，请稍后重试'
      );
    } finally {
      setRestoringAgentId(null);
    }
  };

  const tabs: ReadonlyArray<{
    readonly id: DetailTab;
    readonly label: string;
    readonly count: number;
    readonly highlight?: boolean;
  }> = [
    { id: 'all', label: '全部', count: members.length + mountedAgents.length },
    { id: 'members', label: '成员', count: members.length },
    { id: 'agents', label: 'Agent', count: mountedAgents.length },
    {
      id: 'invites',
      label: '分享链接',
      count: workspaceInvites.length,
      highlight: workspaceInvites.length > 0,
    },
  ];

  const showMembers = activeTab === 'all' || activeTab === 'members';
  const showAgents = activeTab === 'all' || activeTab === 'agents';
  const isDirectoryEmpty =
    (showMembers ? filteredMembers.length : 0) +
      (showAgents ? filteredAgents.length : 0) ===
    0;

  return (
    <section
      aria-label="组织管理"
      className="ui-page-gradient flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden select-text"
    >
      {/* Top Header */}
      <header className="desktop-drag-region ui-header-gradient relative z-20 flex flex-none items-center justify-between gap-3 border-b border-line px-6 py-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-item bg-brand-violet-soft text-brand-violet">
              <Building2 className="h-4 w-4" />
            </span>
            <h1 className="text-ui-lg font-bold tracking-[-0.015em] text-ink">
              组织
            </h1>
          </div>

          {activeWorkspace ? (
            <>
              {/* Workspace Switcher Pill */}
              <div ref={switcherRef} className="desktop-no-drag relative">
                <button
                  type="button"
                  aria-label="切换组织"
                  aria-haspopup="dialog"
                  aria-expanded={switcherOpen}
                  onClick={() => {
                    setEditOpen(false);
                    setSwitcherOpen((prev) => !prev);
                  }}
                  className={cn(
                    'desktop-no-drag inline-flex h-8 max-w-[260px] cursor-pointer items-center gap-2 rounded-full border border-line bg-surface-muted px-3 text-ui font-semibold text-ink transition-colors hover:bg-surface-hover',
                    switcherOpen && 'border-line-strong bg-surface shadow-card'
                  )}
                >
                  <Building2 className="h-3.5 w-3.5 shrink-0 text-brand-violet" />
                  <span className="truncate">{activeWorkspace.name}</span>
                  <span className="shrink-0 rounded-full bg-surface px-1.5 py-0.5 font-mono text-2xs font-medium text-ink-muted">
                    {activeWorkspace.issuePrefix}
                  </span>
                  <ChevronDown
                    className={cn(
                      'h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform',
                      switcherOpen && 'rotate-180'
                    )}
                  />
                </button>

                {switcherOpen ? (
                  <div
                    role="dialog"
                    aria-label="组织切换器"
                    className="absolute top-[calc(100%+8px)] left-0 z-40 w-[300px] max-h-[440px] overflow-y-auto rounded-card border border-line bg-surface p-2 shadow-popover"
                  >
                    <div className="px-2 py-1 text-2xs font-semibold text-ink-subtle">
                      切换组织
                    </div>
                    <div className="space-y-0.5">
                      {teamWorkspaces.map((ws) => {
                        const isCurrent = ws.id === activeWorkspace.id;
                        return (
                          <button
                            key={ws.id}
                            type="button"
                            onClick={() => handleSelectWorkspace(ws.id)}
                            className={cn(
                              'flex w-full cursor-pointer items-center justify-between gap-2 rounded-item px-2.5 py-2 text-left transition-colors',
                              isCurrent
                                ? 'bg-brand-violet-soft text-brand-violet'
                                : 'text-ink hover:bg-surface-muted'
                            )}
                          >
                            <div className="min-w-0">
                              <div className="truncate text-ui font-semibold">
                                {ws.name}
                              </div>
                              <div className="truncate text-2xs text-ink-muted">
                                前缀 {ws.issuePrefix}
                              </div>
                            </div>
                            {isCurrent ? (
                              <Check className="h-3.5 w-3.5 shrink-0 text-brand-violet" />
                            ) : null}
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-2 space-y-1.5 border-t border-line pt-2">
                      {switcherSubForm === 'create' ? (
                        <form
                          onSubmit={(event) =>
                            void handleCreateWorkspaceSubmit(event)
                          }
                          className="space-y-2 rounded-item bg-surface-muted p-2.5"
                        >
                          <div className="text-2xs font-semibold text-ink-secondary">
                            新建组织
                          </div>
                          <input
                            type="text"
                            aria-label="新组织名称"
                            placeholder="输入组织名称，如 ChatBot"
                            value={newWsName}
                            onChange={(event) => setNewWsName(event.target.value)}
                            className="ui-input h-8 w-full px-2.5 text-ui-xs"
                            autoFocus
                          />
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              aria-label="任务前缀（可选）"
                              placeholder="前缀（如 PROD）"
                              value={newWsPrefix}
                              onChange={(event) =>
                                setNewWsPrefix(event.target.value.toUpperCase())
                              }
                              maxLength={8}
                              className="ui-input h-8 w-24 px-2 font-mono text-ui-xs uppercase"
                            />
                            <button
                              type="submit"
                              disabled={!newWsName.trim() || switcherBusy}
                              className="ui-btn-primary h-8 flex-1 cursor-pointer rounded-control px-2.5 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {switcherBusy ? '创建中…' : '创建'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSwitcherSubForm('none');
                                setNewWsName('');
                                setNewWsPrefix('');
                                setSwitcherError(null);
                              }}
                              className="ui-btn-secondary h-8 cursor-pointer rounded-control px-2 text-ui-xs font-medium"
                            >
                              取消
                            </button>
                          </div>
                        </form>
                      ) : switcherSubForm === 'join' ? (
                        <form
                          onSubmit={(event) =>
                            void handleSwitcherJoinSubmit(event)
                          }
                          className="space-y-2 rounded-item bg-surface-muted p-2.5"
                        >
                          <div className="text-2xs font-semibold text-ink-secondary">
                            加入组织
                          </div>
                          <input
                            type="text"
                            aria-label="组织邀请码"
                            placeholder="输入邀请码或粘贴邀请链接"
                            value={switcherJoinCode}
                            onChange={(event) =>
                              setSwitcherJoinCode(event.target.value)
                            }
                            className="ui-input h-8 w-full px-2.5 font-mono text-ui-xs"
                            autoFocus
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="submit"
                              disabled={
                                !switcherJoinCode.trim() || switcherBusy
                              }
                              className="ui-btn-primary h-8 flex-1 cursor-pointer rounded-control px-2.5 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {switcherBusy ? '加入中…' : '确认加入'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSwitcherSubForm('none');
                                setSwitcherJoinCode('');
                                setSwitcherError(null);
                              }}
                              className="ui-btn-secondary h-8 cursor-pointer rounded-control px-2 text-ui-xs font-medium"
                            >
                              取消
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="space-y-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSwitcherError(null);
                              setSwitcherSubForm('create');
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-item px-2.5 py-1.5 text-ui-xs font-semibold text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>新建组织</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSwitcherError(null);
                              setSwitcherSubForm('join');
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-item px-2.5 py-1.5 text-ui-xs font-semibold text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            <span>加入组织</span>
                          </button>
                        </div>
                      )}

                      {switcherError ? (
                        <p
                          role="alert"
                          className="rounded-item bg-danger-bg px-2.5 py-1.5 text-2xs font-medium text-danger"
                        >
                          {switcherError}
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Edit Workspace Button & Popover */}
              <div ref={editRef} className="desktop-no-drag relative">
                <button
                  type="button"
                  aria-label="编辑组织信息"
                  title="编辑组织名称、简介与任务前缀"
                  aria-haspopup="dialog"
                  aria-expanded={editOpen}
                  onClick={handleOpenEdit}
                  className={cn(
                    'desktop-no-drag flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-line bg-surface text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink',
                    editOpen && 'border-line-strong bg-surface-muted text-ink'
                  )}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>

                {editOpen ? (
                  <div
                    role="dialog"
                    aria-label="编辑组织"
                    className="absolute top-[calc(100%+8px)] left-0 z-40 w-[320px] rounded-card border border-line bg-surface p-4 shadow-popover"
                  >
                    <div className="mb-3 flex items-center justify-between">
                      <h2 className="text-ui-md font-bold text-ink">
                        编辑组织信息
                      </h2>
                      <button
                        type="button"
                        aria-label="关闭编辑组织"
                        onClick={() => setEditOpen(false)}
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-ink-muted hover:bg-surface-muted hover:text-ink"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <form
                      onSubmit={(event) => void handleEditSubmit(event)}
                      className="space-y-3"
                    >
                      <label className="flex flex-col gap-1.5">
                        <span className="text-2xs font-semibold text-ink-secondary">
                          组织名称
                        </span>
                        <input
                          type="text"
                          aria-label="组织名称"
                          value={editName}
                          onChange={(event) => setEditName(event.target.value)}
                          className="ui-input h-9 w-full px-3 text-ui"
                          autoFocus
                        />
                      </label>
                      <label className="flex flex-col gap-1.5">
                        <span className="text-2xs font-semibold text-ink-secondary">
                          组织简介
                        </span>
                        <input
                          type="text"
                          aria-label="组织简介"
                          placeholder="简短描述这个组织的协作目标"
                          value={editDescription}
                          onChange={(event) =>
                            setEditDescription(event.target.value)
                          }
                          className="ui-input h-9 w-full px-3 text-ui"
                        />
                      </label>
                      <label className="flex flex-col gap-1.5">
                        <span className="text-2xs font-semibold text-ink-secondary">
                          任务前缀
                        </span>
                        <input
                          type="text"
                          aria-label="任务前缀"
                          value={editPrefix}
                          onChange={(event) =>
                            setEditPrefix(event.target.value.toUpperCase())
                          }
                          maxLength={8}
                          className="ui-input h-9 w-32 px-3 font-mono text-ui uppercase"
                        />
                      </label>
                      {editError ? (
                        <p
                          role="alert"
                          className="rounded-item bg-danger-bg px-2.5 py-1.5 text-2xs font-medium text-danger"
                        >
                          {editError}
                        </p>
                      ) : null}
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setEditOpen(false)}
                          className="ui-btn-secondary h-8 cursor-pointer rounded-full px-3.5 text-ui-xs font-medium"
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          disabled={!editName.trim() || editBusy}
                          className="ui-btn-primary h-8 cursor-pointer rounded-full px-4 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {editBusy ? '保存中…' : '保存'}
                        </button>
                      </div>
                    </form>
                  </div>
                ) : null}
              </div>

              {activeWorkspace.description ? (
                <span className="hidden max-w-[320px] truncate text-ui-xs text-ink-muted lg:inline">
                  {activeWorkspace.description}
                </span>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="desktop-no-drag flex shrink-0 items-center gap-2">
          {activeWorkspace && (onMountAgent || onUnmountAgent) ? (
            <div ref={mountRef} className="desktop-no-drag relative">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={mountPopoverOpen}
                onClick={() => {
                  setSwitcherOpen(false);
                  setEditOpen(false);
                  setMountError(null);
                  setMountPopoverOpen((prev) => !prev);
                }}
                className={cn(
                  'desktop-no-drag ui-btn-secondary inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-ui font-semibold',
                  mountPopoverOpen && 'border-line-strong bg-surface-muted'
                )}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>挂载我的 Agent</span>
              </button>

              {mountPopoverOpen ? (
                <div
                  role="dialog"
                  aria-label="挂载我的 Agent"
                  className="absolute top-[calc(100%+8px)] right-0 z-40 w-[340px] max-h-[420px] overflow-y-auto rounded-card border border-line bg-surface p-3 shadow-popover"
                >
                  <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-line">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-ui-md font-bold text-ink">
                        <Bot className="h-4 w-4 text-brand-violet" />
                        <span>我的个人 Agent</span>
                      </div>
                      <p className="mt-0.5 text-2xs leading-relaxed text-ink-muted">
                        选择挂载到「{activeWorkspace.name}」的 Agent；移出仅解除组织关联，不会删除个人 Agent。
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label="关闭挂载面板"
                      onClick={() => setMountPopoverOpen(false)}
                      className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted hover:bg-surface-muted hover:text-ink"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {mountError ? (
                    <p
                      role="alert"
                      className="mt-2 rounded-item bg-danger-bg px-2.5 py-1.5 text-2xs font-medium text-danger"
                    >
                      {mountError}
                    </p>
                  ) : null}

                  {ownPersonalAgents.length === 0 ? (
                    <div className="px-3 py-6 text-center text-ui-xs text-ink-muted">
                      暂无个人 Agent，可在左侧边栏配对创建
                    </div>
                  ) : (
                    <div className="mt-2 divide-y divide-line">
                      {ownPersonalAgents.map((agent) => {
                        const isMounted = mountedAgentIdSet.has(agent.id);
                        const isBusy = mountingAgentId === agent.id;
                        const platformLabel = resolveAgentPlatformLabel(agent);
                        return (
                          <div
                            key={agent.id}
                            data-testid={`mount-agent-row-${agent.id}`}
                            className="flex items-center justify-between gap-2.5 py-2.5"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <AgentAvatar
                                sender={agent}
                                size="sm"
                                showStatusDot={false}
                              />
                              <div className="min-w-0">
                                <div className="truncate text-ui font-semibold text-ink">
                                  {agent.name}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5">
                                  <span className="text-2xs text-ink-muted">
                                    {platformLabel}
                                  </span>
                                  {isMounted ? (
                                    <span className="rounded-full bg-status-online-bg px-1.5 py-[1px] text-[10px] font-semibold text-status-online-ink">
                                      已挂载
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                            </div>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleToggleMount(agent.id, isMounted)
                              }
                              className={cn(
                                'shrink-0 cursor-pointer rounded-full px-3 py-1 text-2xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                                isMounted
                                  ? 'border border-line bg-surface-muted text-ink-secondary hover:border-danger/30 hover:bg-danger-bg hover:text-danger'
                                  : 'bg-brand-violet-soft text-brand-violet hover:bg-brand-violet hover:text-white'
                              )}
                            >
                              {isBusy
                                ? '处理中…'
                                : isMounted
                                  ? '移出组织'
                                  : '挂载到本组织'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {activeWorkspace ? (
            <button
              type="button"
              disabled={creatingInvite}
              onClick={() => void handleGenerateInvite()}
              className="desktop-no-drag ui-btn-primary inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-4 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-50"
            >
              <UserPlus className="h-4 w-4" />
              <span>{creatingInvite ? '生成中…' : '邀请成员'}</span>
            </button>
          ) : null}
        </div>
      </header>

      {!activeWorkspace ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
          <div className="w-full max-w-[460px] rounded-card border border-line bg-surface/90 p-6 text-center shadow-card backdrop-blur-sm">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-bubble bg-brand-violet-soft text-brand-violet">
              <Building2 className="h-6 w-6" />
            </div>
            <h2 className="mt-4 text-ui-lg font-bold text-ink">
              还没有加入任何组织
            </h2>
            <p className="mt-1.5 text-ui-xs leading-relaxed text-ink-muted">
              新建一个团队组织，或使用邀请码加入已有组织，与队友和 Agent 一起协作。
            </p>

            {switcherSubForm === 'create' ? (
              <form
                onSubmit={(event) => void handleCreateWorkspaceSubmit(event)}
                className="mt-5 space-y-3 rounded-item bg-surface-muted p-4 text-left"
              >
                <div className="text-ui-xs font-semibold text-ink-secondary">
                  新建组织
                </div>
                <input
                  type="text"
                  aria-label="新组织名称"
                  placeholder="输入组织名称，如 ChatBot"
                  value={newWsName}
                  onChange={(event) => setNewWsName(event.target.value)}
                  className="ui-input h-9 w-full px-3 text-ui-xs"
                  autoFocus
                />
                <input
                  type="text"
                  aria-label="任务前缀（可选）"
                  placeholder="任务前缀（可选，如 PROD）"
                  value={newWsPrefix}
                  onChange={(event) =>
                    setNewWsPrefix(event.target.value.toUpperCase())
                  }
                  maxLength={8}
                  className="ui-input h-9 w-full px-3 font-mono text-ui-xs uppercase"
                />
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={!newWsName.trim() || switcherBusy}
                    className="ui-btn-primary h-9 flex-1 cursor-pointer rounded-full px-4 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {switcherBusy ? '创建中…' : '创建'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSwitcherSubForm('none');
                      setNewWsName('');
                      setNewWsPrefix('');
                      setSwitcherError(null);
                    }}
                    className="ui-btn-secondary h-9 cursor-pointer rounded-full px-4 text-ui-xs font-medium"
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : switcherSubForm === 'join' ? (
              <form
                onSubmit={(event) => void handleSwitcherJoinSubmit(event)}
                className="mt-5 space-y-3 rounded-item bg-surface-muted p-4 text-left"
              >
                <div className="text-ui-xs font-semibold text-ink-secondary">
                  加入组织
                </div>
                <input
                  type="text"
                  aria-label="组织邀请码"
                  placeholder="输入邀请码或粘贴邀请链接"
                  value={switcherJoinCode}
                  onChange={(event) => setSwitcherJoinCode(event.target.value)}
                  className="ui-input h-9 w-full px-3 font-mono text-ui-xs"
                  autoFocus
                />
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={!switcherJoinCode.trim() || switcherBusy}
                    className="ui-btn-primary h-9 flex-1 cursor-pointer rounded-full px-4 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {switcherBusy ? '加入中…' : '确认加入'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSwitcherSubForm('none');
                      setSwitcherJoinCode('');
                      setSwitcherError(null);
                    }}
                    className="ui-btn-secondary h-9 cursor-pointer rounded-full px-4 text-ui-xs font-medium"
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setSwitcherError(null);
                    setSwitcherSubForm('create');
                  }}
                  className="ui-btn-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-4 text-ui font-semibold"
                >
                  <Plus className="h-4 w-4" />
                  <span>新建组织</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSwitcherError(null);
                    setSwitcherSubForm('join');
                  }}
                  className="ui-btn-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-4 text-ui font-semibold"
                >
                  <KeyRound className="h-4 w-4" />
                  <span>加入组织</span>
                </button>
              </div>
            )}

            {switcherError ? (
              <p
                role="alert"
                className="mt-3 rounded-item bg-danger-bg px-3 py-2 text-left text-ui-xs font-medium text-danger"
              >
                {switcherError}
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {/* Newly Generated Invite Banner */}
      {visibleBannerInvite ? (
        <div
          role="status"
          aria-label="最新生成的组织邀请码"
          className="ui-banner-gradient mx-6 mt-4 flex flex-none flex-wrap items-center justify-between gap-3 rounded-card border border-brand-violet/18 px-4 py-3"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-item bg-surface text-brand-violet shadow-card">
              <Link2 className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ui font-semibold text-ink">
                  邀请链接已生成
                </span>
                <code className="rounded-chip border border-line bg-surface px-2 py-0.5 font-mono text-ui-xs font-semibold text-brand-violet">
                  {visibleBannerInvite.code}
                </code>
              </div>
              <div className="mt-1 truncate font-mono text-2xs text-ink-secondary select-all">
                {buildWorkspaceInviteUrl(visibleBannerInvite.code)}
              </div>
              <p className="mt-0.5 text-2xs text-ink-muted">
                分享邀请链接或邀请码给队友即可加入当前组织 ·{' '}
                {formatExpiryTime(visibleBannerInvite.expiresAt)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void handleCopyInviteText(
                  `link:${visibleBannerInvite.code}`,
                  buildWorkspaceInviteUrl(visibleBannerInvite.code)
                )
              }
              className="ui-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-ui-xs font-semibold"
            >
              {copiedKey === `link:${visibleBannerInvite.code}` ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>已复制链接</span>
                </>
              ) : (
                <>
                  <Link2 className="h-3.5 w-3.5" />
                  <span>复制邀请链接</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() =>
                void handleCopyInviteText(
                  `code:${visibleBannerInvite.code}`,
                  visibleBannerInvite.code
                )
              }
              className="ui-btn-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-ui-xs font-semibold"
            >
              {copiedKey === `code:${visibleBannerInvite.code}` ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>复制邀请码</span>
                </>
              )}
            </button>
            {activeTab !== 'invites' ? (
              <button
                type="button"
                onClick={() => setActiveTab('invites')}
                className="ui-btn-secondary h-8 cursor-pointer rounded-full px-3 text-ui-xs font-medium"
              >
                查看分享链接
              </button>
            ) : null}
            <button
              type="button"
              aria-label="收起邀请码提示"
              onClick={() => setLatestInvite(null)}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-muted hover:bg-surface hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Toolbar Row */}
      <div className="flex flex-none flex-wrap items-center justify-between gap-3 px-6 pt-5 pb-3">
        <div
          role="tablist"
          aria-label="组织成员筛选"
          className="inline-flex items-center gap-0.5 rounded-item bg-surface-muted p-1"
        >
          {tabs.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[9px] px-3 text-ui font-semibold transition-all',
                  selected
                    ? 'bg-surface text-ink shadow-card'
                    : 'text-ink-muted hover:text-ink'
                )}
              >
                <span>{tab.label}</span>
                <span
                  className={cn(
                    'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-2xs font-semibold tabular-nums',
                    tab.highlight && !selected
                      ? 'bg-brand-violet-soft text-brand-violet'
                      : selected
                        ? 'bg-surface-muted text-ink-secondary'
                        : 'bg-surface/70 text-ink-subtle'
                  )}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle"
          />
          <input
            type="search"
            aria-label="搜索成员或 Agent"
            placeholder="搜索姓名、Agent 或归属人"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            className="ui-input h-9 w-[240px] pr-3 pl-8 text-ui-xs"
          />
        </div>
      </div>

      {/* Main Content Card List */}
      {actionError ? (
        <div
          role="alert"
          className="mx-6 mb-3 flex flex-none items-center justify-between gap-2 rounded-item border border-danger/20 bg-danger-bg px-3.5 py-2 text-ui-xs font-medium text-danger"
        >
          <span>{actionError}</span>
          <button
            type="button"
            aria-label="关闭错误提示"
            onClick={() => setActionError(null)}
            className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-danger/70 hover:bg-danger/10 hover:text-danger"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        {activeTab === 'invites' ? (
          <div className="space-y-4">
            <div className="overflow-hidden rounded-card border border-line bg-surface/90 backdrop-blur-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-tint px-4 py-3">
                <div>
                  <h2 className="text-ui-md font-semibold text-ink">
                    组织分享链接与邀请码
                  </h2>
                  <p className="mt-0.5 text-2xs text-ink-muted">
                    分享有效邀请码给团队成员，对方可一键加入当前组织。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={creatingInvite}
                  onClick={() => void handleGenerateInvite()}
                  className="ui-btn-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>生成邀请码</span>
                </button>
              </div>

              {filteredInvites.length === 0 ? (
                <div className="px-6 py-10 text-center">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-surface-muted text-ink-subtle">
                    <Link2 className="h-4 w-4" />
                  </div>
                  <p className="mt-3 text-ui font-medium text-ink-secondary">
                    {normalizedQuery
                      ? '没有匹配的邀请码'
                      : '当前组织还没有生成的邀请码'}
                  </p>
                  {!normalizedQuery ? (
                    <p className="mt-1 text-2xs text-ink-muted">
                      点击右上角「邀请成员」或「生成邀请码」即可创建 24 小时有效的邀请码。
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="divide-y divide-line">
                  {filteredInvites.map((invite) => {
                    const inviteUrl = buildWorkspaceInviteUrl(invite.code);
                    const isLinkCopied = copiedKey === `tab-link:${invite.code}`;
                    const isCodeCopied = copiedKey === `tab-code:${invite.code}`;
                    return (
                      <div
                        key={invite.code}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-violet-soft text-brand-violet">
                            <Link2 className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <code className="font-mono text-ui-md font-semibold text-ink">
                                {invite.code}
                              </code>
                              <span className="rounded-full bg-status-online-bg px-2 py-0.5 text-2xs font-medium text-status-online-ink">
                                有效
                              </span>
                            </div>
                            <div className="mt-0.5 truncate font-mono text-2xs text-ink-secondary select-all">
                              {inviteUrl}
                            </div>
                            <div className="mt-0.5 text-2xs text-ink-muted">
                              {formatExpiryTime(invite.expiresAt)}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopyInviteText(
                                `tab-link:${invite.code}`,
                                inviteUrl
                              )
                            }
                            className="ui-btn-primary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-ui-xs font-semibold"
                          >
                            {isLinkCopied ? (
                              <>
                                <Check className="h-3.5 w-3.5" />
                                <span>已复制链接</span>
                              </>
                            ) : (
                              <>
                                <Link2 className="h-3.5 w-3.5" />
                                <span>复制邀请链接</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopyInviteText(
                                `tab-code:${invite.code}`,
                                invite.code
                              )
                            }
                            className="ui-btn-secondary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-ui-xs font-semibold"
                          >
                            {isCodeCopied ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-status-online-ink" />
                                <span>已复制</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" />
                                <span>复制邀请码</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Inline join another workspace card */}
            <div className="rounded-card border border-line bg-surface/90 p-4 backdrop-blur-sm">
              <div className="flex items-center gap-2 text-ui-md font-semibold text-ink">
                <KeyRound className="h-4 w-4 text-ink-secondary" />
                <span>凭邀请码加入其他组织</span>
              </div>
              <p className="mt-1 text-2xs text-ink-muted">
                输入团队分享的邀请码，立即加入并切换到该组织工作空间。
              </p>
              <form
                onSubmit={(event) => void handleTabJoinSubmit(event)}
                className="mt-3 flex flex-wrap items-center gap-2"
              >
                <input
                  type="text"
                  aria-label="输入组织邀请码"
                  placeholder="输入邀请码或粘贴邀请链接"
                  value={tabJoinCode}
                  onChange={(event) => setTabJoinCode(event.target.value)}
                  className="ui-input h-9 min-w-[220px] flex-1 max-w-[340px] px-3 font-mono text-ui-xs"
                />
                <button
                  type="submit"
                  disabled={!tabJoinCode.trim() || tabJoinBusy}
                  className="ui-btn-primary h-9 cursor-pointer rounded-full px-4 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {tabJoinBusy ? '加入中…' : '加入组织'}
                </button>
              </form>
              {tabJoinMessage ? (
                <p
                  role={tabJoinMessage.tone === 'error' ? 'alert' : 'status'}
                  className={cn(
                    'mt-2 inline-block rounded-chip px-2.5 py-1 text-2xs font-medium',
                    tabJoinMessage.tone === 'error'
                      ? 'bg-danger-bg text-danger'
                      : 'bg-status-online-bg text-status-online-ink'
                  )}
                >
                  {tabJoinMessage.text}
                </p>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            {isDirectoryEmpty ? (
              <div className="rounded-card border border-line bg-surface/90 px-6 py-12 text-center backdrop-blur-sm">
                <p className="text-ui font-medium text-ink-secondary">
                  {normalizedQuery
                    ? `没有找到与「${searchQuery.trim()}」匹配的成员或 Agent`
                    : '当前列表为空'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface/90 backdrop-blur-sm">
            {showMembers
              ? filteredMembers.map((member) => {
                  const isSelf = Boolean(
                    currentUser && member.userId === currentUser.id
                  );
                  const memberRole = member.role.toLowerCase();
                  const roleMeta = resolveRoleMeta(member.role);
                  const humanSender = toHumanSender(member, currentUser);
                  const canRemoveOther =
                    !isSelf &&
                    (currentMemberRole === 'owner' ||
                      (currentMemberRole === 'admin' &&
                        memberRole === 'member'));
                  const canLeaveSelf = isSelf && memberRole !== 'owner';
                  const canActOnMember = Boolean(
                    onRemoveMember &&
                      activeWorkspace &&
                      activeWorkspace.kind !== 'personal' &&
                      memberRole !== 'owner' &&
                      (canRemoveOther || canLeaveSelf)
                  );
                  const isConfirming = confirmRemoveMemberId === member.userId;
                  const isBusy = removingMemberId === member.userId;

                  const memberInfo = (
                    <>
                      <AgentAvatar
                        sender={humanSender}
                        size="md"
                        showStatusDot={false}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-ui-md font-semibold text-ink">
                            {member.name}
                          </span>
                          {isSelf ? (
                            <span className="inline-flex shrink-0 items-center rounded-full bg-bubble-self px-2 py-0.5 text-2xs font-semibold text-brand-human">
                              你
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 text-2xs text-ink-muted tabular-nums">
                          {formatJoinedDate(member.createdAt)}
                        </div>
                      </div>
                    </>
                  );

                  return (
                    <div
                      key={member.id}
                      data-testid={`org-member-row-${member.userId}`}
                      className="group flex w-full items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-surface-tint"
                    >
                      {onSelectMember ? (
                        <button
                          type="button"
                          onClick={() => onSelectMember(humanSender)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                        >
                          {memberInfo}
                        </button>
                      ) : (
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          {memberInfo}
                        </div>
                      )}

                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-2xs font-semibold',
                            roleMeta.pillClass
                          )}
                        >
                          {roleMeta.icon === 'crown' ? (
                            <Crown className="h-3 w-3" />
                          ) : roleMeta.icon === 'shield' ? (
                            <Shield className="h-3 w-3" />
                          ) : null}
                          <span>{roleMeta.label}</span>
                        </span>

                        {canActOnMember ? (
                          isConfirming ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void handleConfirmRemoveMember(
                                    member.userId,
                                    canLeaveSelf
                                  )
                                }
                                className="cursor-pointer rounded-full border border-danger/30 bg-danger-bg px-2.5 py-1 text-2xs font-semibold text-danger transition-colors hover:bg-danger hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {isBusy
                                  ? '处理中…'
                                  : canLeaveSelf
                                    ? '确认退出'
                                    : '确认移出'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmRemoveMemberId(null)}
                                className="cursor-pointer rounded-full border border-line bg-surface px-2.5 py-1 text-2xs font-medium text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={removingMemberId !== null}
                              onClick={() => {
                                setActionError(null);
                                setConfirmRemoveMemberId(member.userId);
                              }}
                              className="cursor-pointer rounded-full border border-line bg-surface px-2.5 py-1 text-2xs font-medium text-ink-muted transition-colors hover:border-danger/30 hover:bg-danger-bg hover:text-danger disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {canLeaveSelf ? '退出组织' : '移出组织'}
                            </button>
                          )
                        ) : null}
                      </div>
                    </div>
                  );
                })
              : null}

            {showAgents
              ? filteredAgents.map((agent) => {
                  const isOwn = isOwnedByCurrentUser(agent, currentUser);
                  const isBusy = mountingAgentId === agent.id;
                  const platformLabel = resolveAgentPlatformLabel(agent);
                  const ownerLabel = isOwn
                    ? '你的 agent'
                    : agent.ownerName
                      ? `${agent.ownerName} 的 agent`
                      : null;

                  return (
                    <div
                      key={agent.id}
                      data-testid={`org-agent-row-${agent.id}`}
                      className="group flex w-full items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-surface-tint"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectAgent?.(agent)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                      >
                        <AgentAvatar
                          sender={agent}
                          size="md"
                          showStatusDot={false}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-ui-md font-semibold text-ink">
                              {agent.name}
                            </span>
                            <PlatformBadge label={platformLabel} />
                            {ownerLabel ? (
                              <span
                                className={cn(
                                  'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-2xs font-medium',
                                  isOwn
                                    ? 'bg-brand-violet-soft text-brand-violet'
                                    : 'bg-surface-muted text-ink-secondary'
                                )}
                              >
                                {ownerLabel}
                              </span>
                            ) : null}
                          </div>
                          {agent.intro ? (
                            <p className="mt-0.5 truncate text-2xs text-ink-muted">
                              {agent.intro}
                            </p>
                          ) : null}
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-2">
                        <WakeStateBadge
                          state={agent.wakeState}
                          wakeMode={agent.wakeMode}
                        />
                        {isOwn && onUnmountAgent && activeWorkspace ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            title={`将 ${agent.name} 移出当前组织（不会删除个人 Agent）`}
                            onClick={() =>
                              void handleToggleMount(agent.id, true)
                            }
                            className="cursor-pointer rounded-full border border-line bg-surface px-2.5 py-1 text-2xs font-medium text-ink-muted transition-colors hover:border-danger/30 hover:bg-danger-bg hover:text-danger disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isBusy ? '处理中…' : '移出组织'}
                          </button>
                        ) : null}
                        <ChevronRight className="h-4 w-4 text-ink-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-ink" />
                      </div>
                    </div>
                  );
                })
              : null}
              </div>
            )}

            {showAgents && filteredArchivedAgents.length > 0 ? (
              <div
                data-testid="archived-agents-section"
                className="mt-4 overflow-hidden rounded-card border border-line bg-surface/90 backdrop-blur-sm"
              >
                <button
                  type="button"
                  aria-expanded={archivedAgentsExpanded}
                  onClick={() => setArchivedAgentsExpanded((prev) => !prev)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 bg-surface-tint px-4 py-3 text-left transition-colors hover:bg-surface-hover"
                >
                  <span className="flex items-center gap-2 text-ui font-semibold text-ink-secondary">
                    <Archive
                      className="h-3.5 w-3.5 text-ink-muted"
                      aria-hidden="true"
                    />
                    <span>
                      已归档 Agent ({filteredArchivedAgents.length})
                    </span>
                  </span>
                  {archivedAgentsExpanded ? (
                    <ChevronDown
                      className="h-4 w-4 text-ink-muted"
                      aria-hidden="true"
                    />
                  ) : (
                    <ChevronRight
                      className="h-4 w-4 text-ink-muted"
                      aria-hidden="true"
                    />
                  )}
                </button>

                {archivedAgentsExpanded ? (
                  <div className="divide-y divide-line border-t border-line">
                    {filteredArchivedAgents.map((agent) => {
                      const platformLabel = resolveAgentPlatformLabel(agent);
                      const isRestoring = restoringAgentId === agent.id;
                      return (
                        <div
                          key={agent.id}
                          data-testid={`archived-agent-row-${agent.id}`}
                          className="flex w-full items-center justify-between gap-3 px-4 py-3"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <AgentAvatar
                              sender={agent}
                              size="md"
                              showStatusDot={false}
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-ui-md font-semibold text-ink">
                                  {agent.name}
                                </span>
                                <PlatformBadge label={platformLabel} />
                              </div>
                              {agent.intro ? (
                                <p className="mt-0.5 truncate text-2xs text-ink-muted">
                                  {agent.intro}
                                </p>
                              ) : null}
                            </div>
                          </div>
                          {onRestoreAgent ? (
                            <button
                              type="button"
                              disabled={restoringAgentId !== null}
                              onClick={() => void handleRestoreAgent(agent.id)}
                              className="ui-btn-secondary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <RotateCcw
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>{isRestoring ? '恢复中…' : '恢复启用'}</span>
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
          </div>
        </>
      )}
    </section>
  );
}
