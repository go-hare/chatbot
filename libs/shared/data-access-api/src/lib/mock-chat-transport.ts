import {
  DEFAULT_USER_SETTINGS,
  applyRealtimeEventToGroups,
  applyRealtimeEventToMessages,
  extractMentionedAgentIds,
  isAgentSender,
  wakeStateForMode,
  type AddKnowledgeFileInput,
  type AgentConfigPatch,
  type AgentProfilePatch,
  type AgentSender,
  type AgentSkillsBundle,
  type AuthAccount,
  type AuthSessionPayload,
  type CardPreview,
  type ChatGroup,
  type ChatMessage,
  type ContactRelationStatus,
  type ContactSearchResult,
  type ContactsBundle,
  type CreateAgentInput,
  type CreatedPersonalAccessToken,
  type CreateGroupInput,
  type CreateIssueInput,
  type CreateIssueResponse,
  type CreateIssueStatusInput,
  type CreateScheduledJobInput,
  type CreateWorkspaceInput,
  type DaemonRuntimeStatus,
  type FriendRequest,
  type GroupInvitation,
  type GroupInvite,
  type GroupSettingsPatch,
  type HumanSender,
  type InvitePreview,
  type IssueStatusEntry,
  type JoinGroupByInviteResult,
  type JoinWorkspaceResponse,
  type KnowledgeFile,
  type PersonalAccessToken,
  type RealtimeEvent,
  type RegisterUserInput,
  type ScheduledJob,
  type ScheduledJobRun,
  type ScheduledJobType,
  type SendFriendRequestInput,
  type SendFriendRequestResult,
  type SendMessageInput,
  type Sender,
  type SkillEntry,
  type SkillRoot,
  type TeamIssue,
  type UpdateIssueInput,
  type UpdateIssueResponse,
  type UpdateIssueStatusInput,
  type UpdateScheduledJobInput,
  type UpdateWorkspaceInput,
  type UploadedFileResult,
  type UserProfilePatch,
  type UserSettings,
  type UserSettingsPatch,
  type WakeMode,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceMember,
} from '@chatbot/shared-util-domain';
import type {
  ChatMessagesPage,
  ChatTransport,
  ListMessagesPageOptions,
  RealtimeEventListener,
  RemoveWorkspaceMemberResult,
} from './chat-transport';
import {
  AVAILABLE_AGENTS,
  DEFAULT_WORKSPACE_ID,
  PEER_AGENT_CHENNIAN_QWEN,
  PEER_AGENT_SUHANG_GLM,
  PERSONAL_WORKSPACE_ID,
  SEED_HUMAN_CONTACTS,
  SELF_USER,
  createInitialFriendRequests,
  createInitialFriendsByMemberId,
  createInitialGroupInvitations,
  createInitialGroups,
  createInitialIssueStatuses,
  createInitialIssues,
  createInitialKnowledgeFilesByGroup,
  createInitialMessagesByGroup,
  createInitialWorkspaceMembers,
  createInitialWorkspaceSkills,
  createInitialWorkspaces,
} from './mock-seed';

export interface MockChatTransportOptions {
  readonly chunkDelayMs?: number;
  readonly thinkingDelayMs?: number;
  readonly workspaceId?: string;
}

interface ActiveStreamHandle {
  readonly cancel: () => void;
}

function splitIntoChunks(content: string, chunkSize: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < content.length; i += chunkSize) {
    chunks.push(content.slice(i, i + chunkSize));
  }
  return chunks;
}

function slugify(value: string, fallback: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || fallback;
}

function computeMockNextRunAt(
  scheduleType: ScheduledJobType,
  enabled: boolean,
  options: { readonly intervalMinutes?: number; readonly runAt?: string },
  nowMs: number
): string | null {
  if (!enabled) {
    return null;
  }
  switch (scheduleType) {
    case 'interval': {
      const minutes =
        typeof options.intervalMinutes === 'number' &&
        Number.isFinite(options.intervalMinutes) &&
        options.intervalMinutes > 0
          ? options.intervalMinutes
          : 60;
      return new Date(nowMs + minutes * 60_000).toISOString();
    }
    case 'once': {
      if (options.runAt) {
        const parsed = Date.parse(options.runAt);
        if (!Number.isNaN(parsed)) {
          return new Date(parsed).toISOString();
        }
      }
      return new Date(nowMs + 60 * 60_000).toISOString();
    }
    case 'cron': {
      return new Date(nowMs + 60 * 60_000).toISOString();
    }
  }
}

function applyReadReceiptToMockMessages(
  messages: readonly ChatMessage[],
  readSeq: number,
  readerId: string
): readonly ChatMessage[] {
  if (!readerId || messages.length === 0) {
    return messages;
  }
  let changed = false;
  const next = messages.map((message) => {
    if (message.seq > readSeq) {
      return message;
    }
    if (message.readByIds !== undefined) {
      if (message.readByIds.includes(readerId)) {
        return message;
      }
      changed = true;
      return {
        ...message,
        readByIds: [...message.readByIds, readerId],
      };
    }
    changed = true;
    const nextReadByIds =
      message.sender.id !== readerId
        ? [message.sender.id, readerId]
        : [readerId];
    return {
      ...message,
      readByIds: nextReadByIds,
    };
  });
  return changed ? next : messages;
}

function buildAgentResponse(
  agent: AgentSender,
  userMessage: ChatMessage
): { reasoning: string; text: string } {
  const attachmentSummary =
    userMessage.attachments.length > 0
      ? `\n\n> 已识别 ${userMessage.attachments.length} 个附件：${userMessage.attachments
          .map((item) => `\`${item.name}\``)
          .join('、')}`
      : '';

  const replyHint =
    userMessage.replyToSeq !== undefined
      ? `（针对 #${userMessage.replyToSeq} 的引用回复）`
      : '';

  switch (agent.id) {
    case 'agent-claude':
      return {
        reasoning: `分析群聊上下文与用户意图：需要给出结构清晰、边界明确的架构与落地建议。`,
        text: [
          `收到${replyHint}。从系统边界和长期可维护性角度，我建议按这三步推进：`,
          '',
          `1. **明确单一数据源**：将状态变化收敛到 \`RealtimeEvent\` 联合类型，避免组件层散落局部布尔值。`,
          `2. **隔离外部适配**：保持 \`ChatTransport\` 契约稳定，UI 层不感知 Mock 或真实 SSE 细节。`,
          `3. **小步验证闭环**：每次变更配套行为级单测，确保消息流式增量与撤回状态一致。`,
          attachmentSummary,
        ]
          .filter(Boolean)
          .join('\n'),
      };

    case 'agent-codex':
      return {
        reasoning: `检索前端实现细节：对齐 Tailwind v4、HeroUI v3 复合组件与 assistant-ui 原语槽位。`,
        text: [
          `明白${replyHint}，工程实现侧可以直接落地这套方案：`,
          '',
          '```ts',
          'const nextState = applyRealtimeEventToMessages(messages, event);',
          '```',
          '',
          '- 消息气泡通过 `metadata.custom` 区分当前用户与多 Agent 身份。',
          '- 滚动区由 `ThreadPrimitive.Viewport` 管理，自动吸附底部并按需展示回底按钮。',
          attachmentSummary,
        ]
          .filter(Boolean)
          .join('\n'),
      };

    case 'agent-deepseek':
      return {
        reasoning: `汇总跨渠道参考资料，对比多 Agent 群聊交互体验与桌面端降级策略。`,
        text: [
          `已为你整理调研要点${replyHint}：`,
          '',
          '- **视觉克制**：保留充足留白与低对比度分割线，降低多 Agent 并行发言时的阅读负担。',
          '- **桌面桥接**：通过 `window.chatbotDesktop` 可选注入，Web 端无侵入自动降级。',
          attachmentSummary,
        ]
          .filter(Boolean)
          .join('\n'),
      };

    case 'agent-antigravity':
      return {
        reasoning: `逐项核对视觉层级、色彩对比度与交互反馈的一致性。`,
        text: [
          `设计走查结论${replyHint}：`,
          '',
          '- **角色识别**：不同 Agent 采用独立粉彩底色与思考态立绘，一眼区分发言身份。',
          '- **风格切换**：支持在偏好设置中无缝切换 Q 版形象与极简图标风格。',
          attachmentSummary,
        ]
          .filter(Boolean)
          .join('\n'),
      };

    default:
      return {
        reasoning: `整理当前群聊任务上下文，生成简洁可执行的回复。`,
        text: `已收到你的消息：「${userMessage.text.slice(0, 48)}」${replyHint}。我可以继续协助拆解任务或补充代码实现。${attachmentSummary}`,
      };
  }
}

export class MockChatTransport implements ChatTransport {
  private readonly chunkDelayMs: number;
  private readonly thinkingDelayMs: number;
  private readonly listeners = new Set<RealtimeEventListener>();
  private readonly activeStreams = new Map<string, ActiveStreamHandle[]>();
  private workspaceId: string;
  private workspaces: Workspace[];
  private membersByWorkspace: Record<string, WorkspaceMember[]>;
  private currentUser: HumanSender;
  private authAccount: AuthAccount;
  private authenticated = true;
  private password = 'password123';
  private personalAccessTokens: PersonalAccessToken[] = [];
  private userSettings: UserSettings;
  private groups: ChatGroup[];
  private availableAgents: AgentSender[];
  private agentEnvById: Record<string, Record<string, string>>;
  private workspaceSkills: SkillEntry[];
  private messagesByGroup: Record<string, ChatMessage[]>;
  private statusesByWorkspace: Record<string, IssueStatusEntry[]>;
  private issuesByWorkspace: Record<string, TeamIssue[]>;
  private issueCountersByWorkspace: Record<string, number>;
  private friendRequests: FriendRequest[];
  private outgoingFriendRequests: FriendRequest[];
  private groupInvitations: GroupInvitation[];
  private friendsByMemberId: Record<string, Sender[]>;
  private knowledgeByGroup: Record<string, KnowledgeFile[]>;
  private schedulesByGroup: Record<string, ScheduledJob[]>;
  private scheduleRunsByJob: Record<string, ScheduledJobRun[]>;
  private invitesByCode: Record<string, WorkspaceInvite>;
  private groupInvitesByCode: Record<string, GroupInvite>;
  private activeGroupInviteByGroupId: Record<string, string>;
  private idCounter = 100;

  constructor(options: MockChatTransportOptions = {}) {
    this.chunkDelayMs = options.chunkDelayMs ?? 24;
    this.thinkingDelayMs = options.thinkingDelayMs ?? 260;
    this.workspaceId = options.workspaceId ?? DEFAULT_WORKSPACE_ID;
    this.workspaces = createInitialWorkspaces();
    this.membersByWorkspace = {
      [DEFAULT_WORKSPACE_ID]: createInitialWorkspaceMembers(),
      'ws-design': createInitialWorkspaceMembers().map((m) => ({
        ...m,
        id: `${m.id}-design`,
        workspaceId: 'ws-design',
      })),
      [PERSONAL_WORKSPACE_ID]: [
        {
          id: 'wm-self-personal',
          workspaceId: PERSONAL_WORKSPACE_ID,
          userId: SELF_USER.id,
          name: SELF_USER.name,
          avatar: SELF_USER.avatar,
          role: 'owner',
          createdAt: '2026-12-01T08:00:00.000Z',
        },
      ],
    };
    this.currentUser = { ...SELF_USER };
    this.authAccount = {
      userId: SELF_USER.id,
      username: 'linshen',
      email: 'lin@chatbot.local',
      user: { ...SELF_USER },
    };
    this.userSettings = { ...DEFAULT_USER_SETTINGS };
    this.groups = createInitialGroups();
    this.availableAgents = AVAILABLE_AGENTS.map((agent) => ({
      ...agent,
      skills: agent.skills ? agent.skills.map((s) => ({ ...s })) : [],
      runtimeSkills: agent.runtimeSkills
        ? agent.runtimeSkills.map((s) => ({ ...s }))
        : [],
      mountedWorkspaceIds: agent.mountedWorkspaceIds
        ? [...agent.mountedWorkspaceIds]
        : [],
    }));
    this.agentEnvById = {};
    this.workspaceSkills = createInitialWorkspaceSkills();
    this.messagesByGroup = createInitialMessagesByGroup();
    this.statusesByWorkspace = {
      [DEFAULT_WORKSPACE_ID]: createInitialIssueStatuses(DEFAULT_WORKSPACE_ID),
      'ws-design': createInitialIssueStatuses('ws-design'),
      [PERSONAL_WORKSPACE_ID]: createInitialIssueStatuses(PERSONAL_WORKSPACE_ID),
    };
    this.issuesByWorkspace = {
      [DEFAULT_WORKSPACE_ID]: createInitialIssues(DEFAULT_WORKSPACE_ID),
      'ws-design': [],
      [PERSONAL_WORKSPACE_ID]: [],
    };
    this.issueCountersByWorkspace = {
      [DEFAULT_WORKSPACE_ID]: 3,
      'ws-design': 0,
      [PERSONAL_WORKSPACE_ID]: 0,
    };
    this.friendRequests = createInitialFriendRequests();
    this.outgoingFriendRequests = [];
    this.groupInvitations = createInitialGroupInvitations();
    this.friendsByMemberId = createInitialFriendsByMemberId();
    this.knowledgeByGroup = createInitialKnowledgeFilesByGroup();
    this.schedulesByGroup = {};
    this.scheduleRunsByJob = {};
    this.invitesByCode = {};
    this.groupInvitesByCode = {};
    this.activeGroupInviteByGroupId = {};
  }

  getWorkspaceId(): string {
    return this.workspaceId;
  }

  setWorkspaceId(workspaceId: string): void {
    const trimmed = workspaceId.trim();
    if (!trimmed) {
      return;
    }
    this.workspaceId = trimmed;
    if (!this.statusesByWorkspace[trimmed]) {
      this.statusesByWorkspace[trimmed] = createInitialIssueStatuses(trimmed);
    }
    if (!this.issuesByWorkspace[trimmed]) {
      this.issuesByWorkspace[trimmed] = [];
    }
    if (!this.membersByWorkspace[trimmed]) {
      this.membersByWorkspace[trimmed] = createInitialWorkspaceMembers().map(
        (m) => ({
          ...m,
          id: `${m.id}-${trimmed}`,
          workspaceId: trimmed,
        })
      );
    }
  }

  // ============================================================================
  // Auth & Personal Access Tokens
  // ============================================================================

  async getAuthSession(): Promise<AuthSessionPayload | null> {
    if (!this.authenticated) {
      return null;
    }
    return {
      account: {
        ...this.authAccount,
        user: { ...this.currentUser },
      },
      workspaces: this.workspaces.map((ws) => ({ ...ws })),
    };
  }

  async login(
    identifier: string,
    password: string
  ): Promise<AuthSessionPayload> {
    const trimmed = identifier.trim().toLowerCase();
    if (!trimmed || !password) {
      throw new Error('请输入邮箱/用户名和密码');
    }
    if (password !== this.password && password !== 'password123') {
      throw new Error('账号或密码不正确');
    }
    if (trimmed === 'zhou@chatbot.local' || trimmed === 'zhouyun') {
      const zhouContact = SEED_HUMAN_CONTACTS.find((c) => c.name === '周云');
      this.currentUser = zhouContact
        ? { ...zhouContact, isSelf: true }
        : {
            kind: 'human',
            id: 'user-yun',
            name: '周云',
            isSelf: true,
          };
      this.authAccount = {
        userId: this.currentUser.id,
        username: 'zhouyun',
        email: 'zhou@chatbot.local',
        user: { ...this.currentUser },
      };
    } else if (trimmed === 'lin@chatbot.local' || trimmed === 'linshen') {
      this.currentUser = { ...SELF_USER };
      this.authAccount = {
        userId: SELF_USER.id,
        username: 'linshen',
        email: 'lin@chatbot.local',
        user: { ...SELF_USER },
      };
    }
    this.authenticated = true;
    return {
      token: 'mock-session-token',
      account: {
        ...this.authAccount,
        user: { ...this.currentUser },
      },
      workspaces: this.workspaces.map((ws) => ({ ...ws })),
    };
  }

  async register(input: RegisterUserInput): Promise<AuthSessionPayload> {
    const username = input.username.trim().toLowerCase();
    const email = input.email.trim().toLowerCase();
    if (!username || !email) {
      throw new Error('请填写用户名和邮箱');
    }
    if (input.password.length < 6) {
      throw new Error('密码至少需要 6 位');
    }
    const displayName = input.displayName?.trim() || username;
    const userId = `user-${++this.idCounter}`;
    this.currentUser = {
      kind: 'human',
      id: userId,
      name: displayName,
      isSelf: true,
    };
    this.authAccount = {
      userId,
      username,
      email,
      user: { ...this.currentUser },
    };
    this.password = input.password;
    this.authenticated = true;
    return {
      token: 'mock-session-token',
      account: {
        ...this.authAccount,
        user: { ...this.currentUser },
      },
      workspaces: this.workspaces.map((ws) => ({ ...ws })),
    };
  }

  async logout(): Promise<void> {
    this.authenticated = false;
  }

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    if (oldPassword !== this.password) {
      throw new Error('当前密码不正确');
    }
    if (newPassword.length < 6) {
      throw new Error('新密码至少需要 6 位');
    }
    this.password = newPassword;
  }

  async listPersonalAccessTokens(): Promise<PersonalAccessToken[]> {
    return this.personalAccessTokens.map((t) => ({ ...t }));
  }

  async createPersonalAccessToken(
    name: string,
    expiresInDays?: number
  ): Promise<CreatedPersonalAccessToken> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('令牌名称不能为空');
    }
    const now = Date.now();
    const seq = ++this.idCounter;
    const plainToken = `pat_mock_${seq}_${Math.random().toString(36).slice(2, 14)}`;
    const token: PersonalAccessToken = {
      id: `pat-${seq}`,
      userId: this.currentUser.id,
      name: trimmed,
      tokenPrefix: plainToken.slice(0, 12),
      createdAt: new Date(now).toISOString(),
      ...(expiresInDays && expiresInDays > 0
        ? {
            expiresAt: new Date(
              now + expiresInDays * 24 * 60 * 60 * 1000
            ).toISOString(),
          }
        : {}),
    };
    this.personalAccessTokens = [token, ...this.personalAccessTokens];
    return { token: { ...token }, plainToken };
  }

  async revokePersonalAccessToken(tokenId: string): Promise<void> {
    const exists = this.personalAccessTokens.some((t) => t.id === tokenId);
    if (!exists) {
      throw new Error(`Unknown token: ${tokenId}`);
    }
    const now = new Date().toISOString();
    this.personalAccessTokens = this.personalAccessTokens.map((t) =>
      t.id === tokenId ? { ...t, revokedAt: t.revokedAt ?? now } : t
    );
  }

  // ============================================================================
  // Workspaces
  // ============================================================================

  async listWorkspaces(): Promise<Workspace[]> {
    return this.workspaces.map((ws) => ({ ...ws }));
  }

  async createWorkspace(input: CreateWorkspaceInput): Promise<Workspace> {
    const id = `ws-${++this.idCounter}`;
    const now = new Date().toISOString();
    const workspace: Workspace = {
      id,
      name: input.name.trim(),
      slug: slugify(input.name, id),
      description: input.description?.trim() ?? '',
      issuePrefix: (input.issuePrefix?.trim() || 'TASK').toUpperCase(),
      kind: 'team',
      createdAt: now,
    };
    this.workspaces = [...this.workspaces, workspace];
    this.statusesByWorkspace[id] = createInitialIssueStatuses(id);
    this.issuesByWorkspace[id] = [];
    this.issueCountersByWorkspace[id] = 0;
    this.membersByWorkspace[id] = [
      {
        id: `wm-${++this.idCounter}`,
        workspaceId: id,
        userId: this.currentUser.id,
        name: this.currentUser.name,
        avatar: this.currentUser.avatar,
        role: 'owner',
        createdAt: now,
      },
    ];
    return { ...workspace };
  }

  async updateWorkspace(
    workspaceId: string,
    patch: UpdateWorkspaceInput
  ): Promise<Workspace> {
    const target = this.workspaces.find((ws) => ws.id === workspaceId);
    if (!target) {
      throw new Error(`Unknown workspace: ${workspaceId}`);
    }
    const updated: Workspace = {
      ...target,
      name: patch.name !== undefined ? patch.name.trim() || target.name : target.name,
      description:
        patch.description !== undefined
          ? patch.description.trim()
          : target.description,
      issuePrefix:
        patch.issuePrefix !== undefined
          ? patch.issuePrefix.trim().toUpperCase() || target.issuePrefix
          : target.issuePrefix,
    };
    this.workspaces = this.workspaces.map((ws) =>
      ws.id === workspaceId ? updated : ws
    );
    return { ...updated };
  }

  async listWorkspaceMembers(workspaceId?: string): Promise<WorkspaceMember[]> {
    const wsId = workspaceId ?? this.workspaceId;
    return (this.membersByWorkspace[wsId] ?? []).map((m) => ({ ...m }));
  }

  async removeWorkspaceMember(
    workspaceId: string,
    userId: string
  ): Promise<RemoveWorkspaceMemberResult> {
    const ws = this.workspaces.find((item) => item.id === workspaceId);
    if (!ws) {
      throw new Error(`Unknown workspace: ${workspaceId}`);
    }
    if (ws.kind === 'personal') {
      throw new Error('个人空间不支持移出成员');
    }
    const members = this.membersByWorkspace[workspaceId] ?? [];
    const target = members.find((m) => m.userId === userId);
    if (!target) {
      throw new Error(`Member not found in workspace: ${userId}`);
    }
    const targetRole = target.role.toLowerCase();
    if (targetRole === 'owner') {
      throw new Error('组织所有者不能被移出组织');
    }
    if (userId !== this.currentUser.id) {
      const actor = members.find((m) => m.userId === this.currentUser.id);
      const actorRole = actor?.role.toLowerCase();
      const canRemove =
        actorRole === 'owner' ||
        (actorRole === 'admin' && targetRole === 'member');
      if (!canRemove) {
        throw new Error('无权移出该组织成员');
      }
    }

    this.membersByWorkspace[workspaceId] = members.filter(
      (m) => m.userId !== userId
    );
    if (userId === this.currentUser.id) {
      this.workspaces = this.workspaces.filter((item) => item.id !== workspaceId);
    }

    const unmountedAgentIds: string[] = [];
    for (const agent of this.availableAgents) {
      if (
        agent.ownerId === userId &&
        agent.mountedWorkspaceIds?.includes(workspaceId)
      ) {
        const nextMounted = agent.mountedWorkspaceIds.filter(
          (id) => id !== workspaceId
        );
        const updated: AgentSender = {
          ...agent,
          mountedWorkspaceIds: nextMounted,
        };
        this.replaceAgent(updated);
        this.emit({ type: 'agent.updated', agent: updated });
        unmountedAgentIds.push(agent.id);
      }
    }

    return {
      workspaceId,
      removedUserId: userId,
      unmountedAgentIds,
    };
  }

  async createWorkspaceInvite(workspaceId?: string): Promise<WorkspaceInvite> {
    const wsId = workspaceId ?? this.workspaceId;
    const code = `INV-${++this.idCounter}`;
    const invite: WorkspaceInvite = {
      code,
      workspaceId: wsId,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };
    this.invitesByCode[code] = invite;
    return { ...invite };
  }

  async joinWorkspace(code: string): Promise<JoinWorkspaceResponse> {
    const normalized = code.trim().toUpperCase();
    const invite =
      this.invitesByCode[normalized] ?? this.invitesByCode[code.trim()];
    if (!invite) {
      throw new Error('邀请链接不存在或已失效');
    }
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      throw new Error('邀请链接已过期');
    }
    const ws = this.workspaces.find((w) => w.id === invite.workspaceId);
    if (!ws) {
      throw new Error('对应组织空间不存在');
    }
    const now = new Date().toISOString();
    const member: WorkspaceMember = {
      id: `wm-${++this.idCounter}`,
      workspaceId: ws.id,
      userId: this.currentUser.id,
      name: this.currentUser.name,
      avatar: this.currentUser.avatar,
      role: 'member',
      createdAt: now,
    };
    const existing = this.membersByWorkspace[ws.id] ?? [];
    if (!existing.some((m) => m.userId === member.userId)) {
      this.membersByWorkspace[ws.id] = [...existing, member];
    }
    return { workspace: { ...ws }, member };
  }

  async previewInvite(code: string): Promise<InvitePreview> {
    const normalized = code.trim().toUpperCase();
    if (!normalized) {
      throw new Error('邀请链接无效或已失效');
    }

    const wsInvite = this.invitesByCode[normalized];
    if (wsInvite) {
      const ws = this.workspaces.find((w) => w.id === wsInvite.workspaceId);
      if (!ws) {
        throw new Error('对应组织空间不存在');
      }
      const expired = Date.parse(wsInvite.expiresAt) <= Date.now();
      return {
        kind: 'workspace',
        code: wsInvite.code,
        valid: !expired,
        expired,
        expiresAt: wsInvite.expiresAt,
        workspaceId: ws.id,
        name: ws.name,
        description: ws.description,
        ...(ws.avatarUrl ? { avatar: ws.avatarUrl } : {}),
        memberCount: (this.membersByWorkspace[ws.id] ?? []).length,
      };
    }

    const grpInvite = this.groupInvitesByCode[normalized];
    if (grpInvite) {
      const group = this.groups.find((g) => g.id === grpInvite.groupId);
      if (!group) {
        throw new Error('对应群聊不存在');
      }
      const expired = Date.parse(grpInvite.expiresAt) <= Date.now();
      return {
        kind: 'group',
        code: grpInvite.code,
        valid: !expired,
        expired,
        expiresAt: grpInvite.expiresAt,
        ...(group.workspaceId ? { workspaceId: group.workspaceId } : {}),
        groupId: group.id,
        name: group.name,
        description: group.topic,
        memberCount: group.members.length,
      };
    }

    throw new Error('邀请链接不存在或已失效');
  }

  async previewCard(cardCode: string): Promise<CardPreview> {
    const trimmed = cardCode.trim();
    if (!trimmed) {
      throw new Error('名片不存在或已失效');
    }
    const lower = trimmed.toLowerCase();
    const match = this.getContactDirectory().find(
      (sender) =>
        typeof sender.cardCode === 'string' &&
        sender.cardCode.trim().toLowerCase() === lower
    );
    if (!match || !match.cardCode) {
      throw new Error('名片不存在或已失效');
    }
    return {
      cardCode: match.cardCode,
      valid: true,
      kind: match.kind,
      name: match.name,
      ...(match.avatar ? { avatar: match.avatar } : {}),
      ...(match.kind === 'agent'
        ? { badge: match.badge, platform: match.platform }
        : {}),
    };
  }

  // ============================================================================
  // User & Settings
  // ============================================================================

  async getCurrentUser(): Promise<HumanSender> {
    return { ...this.currentUser };
  }

  async updateUserProfile(patch: UserProfilePatch): Promise<HumanSender> {
    this.currentUser = {
      ...this.currentUser,
      ...(patch.name !== undefined ? { name: patch.name.trim() || this.currentUser.name } : {}),
      ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
      ...(patch.intro !== undefined ? { intro: patch.intro } : {}),
      ...(patch.acceptFriendRequests !== undefined
        ? { acceptFriendRequests: patch.acceptFriendRequests }
        : {}),
    };
    this.authAccount = {
      ...this.authAccount,
      user: { ...this.currentUser },
    };
    return { ...this.currentUser };
  }

  async getUserSettings(): Promise<UserSettings> {
    return { ...this.userSettings };
  }

  async updateUserSettings(patch: UserSettingsPatch): Promise<UserSettings> {
    this.userSettings = {
      ...this.userSettings,
      ...patch,
    };
    return { ...this.userSettings };
  }

  // ============================================================================
  // Groups
  // ============================================================================

  async listGroups(scope = 'all'): Promise<ChatGroup[]> {
    const normalized = scope.trim();
    const list =
      !normalized || normalized === 'all'
        ? this.groups
        : this.groups.filter(
            (group) => (group.workspaceId ?? DEFAULT_WORKSPACE_ID) === normalized
          );
    return list.map((group) => ({
      ...group,
      members: [...group.members],
    }));
  }

  async getGroup(groupId: string): Promise<ChatGroup> {
    const group = this.groups.find((g) => g.id === groupId);
    if (!group) {
      throw new Error(`Unknown group: ${groupId}`);
    }
    return { ...group, members: [...group.members] };
  }

  async createGroup(input: CreateGroupInput): Promise<ChatGroup> {
    const id = `grp-${++this.idCounter}`;
    const now = new Date().toISOString();

    if (input.directPeer) {
      const peer = input.directPeer;
      const isSelfPeer =
        peer.kind === 'human' &&
        (peer.id === this.currentUser.id || Boolean(peer.isSelf));
      const members: Sender[] = isSelfPeer
        ? [this.currentUser]
        : [this.currentUser, peer];
      const welcomeText =
        peer.kind === 'agent'
          ? `你好，我是 ${peer.name}。这里是我们的一对一协作窗口，直接发消息就能开始。`
          : `你好，我是 ${peer.name}，随时可以在这里直接沟通。`;
      const welcomeMessage: ChatMessage = {
        id: `msg-${id}-1`,
        groupId: id,
        seq: 1,
        opKey: `welcome-${id}`,
        sender: peer,
        text: welcomeText,
        attachments: [],
        createdAt: now,
        status: 'sent',
      };
      const previewAuthor = peer.kind === 'agent' ? peer.badge : peer.name;
      const group: ChatGroup = {
        id,
        workspaceId: this.workspaceId,
        name: input.name.trim() || peer.name,
        topic: input.topic.trim() || `与 ${peer.name} 的 1 对 1 对话`,
        category: input.category?.trim() || '私聊',
        unreadCount: 0,
        lastSeq: 1,
        readSeq: 1,
        members,
        pinned: false,
        isDirect: true,
        visibility: 'private',
        createdAt: now,
        ownerId: this.currentUser.id,
        lastMessagePreview: `${previewAuthor}: ${welcomeText}`,
        updatedAt: now,
      };
      this.groups = [group, ...this.groups];
      this.messagesByGroup[id] = [welcomeMessage];
      return { ...group, members: [...group.members] };
    }

    const extraMembers = (input.extraMembers ?? []).filter(
      (member) =>
        !(
          member.kind === 'human' &&
          (member.id === this.currentUser.id || Boolean(member.isSelf))
        )
    );
    const selectedAgents = this.availableAgents.filter((agent) =>
      input.agentIds.includes(agent.id)
    );

    const memberMap = new Map<string, Sender>([
      [this.currentUser.id, this.currentUser],
    ]);
    for (const member of extraMembers) {
      if (!memberMap.has(member.id)) {
        memberMap.set(member.id, member);
      }
    }
    for (const agent of selectedAgents) {
      if (!memberMap.has(agent.id)) {
        memberMap.set(agent.id, agent);
      }
    }

    if (memberMap.size === 1 && this.availableAgents.length > 0) {
      memberMap.set(this.availableAgents[0].id, this.availableAgents[0]);
    }

    const members = Array.from(memberMap.values());
    const agents = members.filter(isAgentSender);
    const welcomeSender =
      agents[0] ??
      members.find((member) => member.id !== this.currentUser.id) ??
      this.availableAgents[0];

    const welcomeText =
      agents.length > 0
        ? `欢迎来到「${input.name}」。群内共有 ${agents.length} 位 Agent 待命，输入 \`@\` 可指定发言人。`
        : `欢迎来到「${input.name}」。现在可以直接在群里开始讨论。`;

    const welcomeMessage: ChatMessage = {
      id: `msg-${id}-1`,
      groupId: id,
      seq: 1,
      opKey: `welcome-${id}`,
      sender: welcomeSender,
      text: welcomeText,
      attachments: [],
      createdAt: now,
      status: 'sent',
    };

    const previewAuthor =
      welcomeSender.kind === 'agent' ? welcomeSender.badge : welcomeSender.name;

    const group: ChatGroup = {
      id,
      workspaceId: this.workspaceId,
      name: input.name.trim(),
      topic: input.topic.trim() || '多 Agent 协作空间',
      category: input.category?.trim() || undefined,
      unreadCount: 0,
      lastSeq: 1,
      readSeq: 1,
      members,
      pinned: false,
      visibility: 'private',
      createdAt: now,
      ownerId: this.currentUser.id,
      collab: input.collab ?? { mode: 'none' },
      lastMessagePreview: `${previewAuthor}: ${welcomeMessage.text}`,
      updatedAt: now,
    };

    this.groups = [group, ...this.groups];
    this.messagesByGroup[id] = [welcomeMessage];
    return { ...group, members: [...group.members] };
  }

  async updateGroup(
    groupId: string,
    patch: GroupSettingsPatch
  ): Promise<ChatGroup> {
    const current = this.groups.find((g) => g.id === groupId);
    if (!current) {
      throw new Error(`Unknown group: ${groupId}`);
    }
    const updated: ChatGroup = {
      ...current,
      name: patch.name !== undefined ? patch.name.trim() || current.name : current.name,
      topic: patch.topic !== undefined ? patch.topic.trim() : current.topic,
      rules: patch.rules !== undefined ? patch.rules : current.rules,
      category: patch.category !== undefined ? patch.category : current.category,
      visibility:
        patch.visibility !== undefined ? patch.visibility : current.visibility,
      pinned: patch.pinned !== undefined ? patch.pinned : current.pinned,
      muted: patch.muted !== undefined ? patch.muted : current.muted,
      joinEmails:
        patch.joinEmails !== undefined ? patch.joinEmails : current.joinEmails,
      collab: patch.collab !== undefined ? patch.collab : current.collab,
      updatedAt: new Date().toISOString(),
    };
    this.groups = this.groups.map((g) => (g.id === groupId ? updated : g));
    this.emit({ type: 'group.updated', group: updated });
    return { ...updated, members: [...updated.members] };
  }

  async addMemberToGroup(groupId: string, member: Sender): Promise<ChatGroup> {
    const index = this.groups.findIndex((group) => group.id === groupId);
    if (index < 0) {
      throw new Error(`Unknown group: ${groupId}`);
    }

    const current = this.groups[index];
    const alreadyMember = current.members.some(
      (existing) => existing.id === member.id
    );
    const nextMembers = alreadyMember
      ? current.members
      : [...current.members, member];

    const updated: ChatGroup = {
      ...current,
      members: nextMembers,
    };

    this.groups = this.groups.map((group) =>
      group.id === groupId ? updated : group
    );

    if (
      member.kind === 'agent' &&
      !this.availableAgents.some((existing) => existing.id === member.id)
    ) {
      this.availableAgents = [...this.availableAgents, { ...member }];
    }

    return { ...updated, members: [...updated.members] };
  }

  async removeGroupMember(
    groupId: string,
    memberId: string
  ): Promise<ChatGroup> {
    const current = this.groups.find((g) => g.id === groupId);
    if (!current) {
      throw new Error(`Unknown group: ${groupId}`);
    }
    const updated: ChatGroup = {
      ...current,
      members: current.members.filter((m) => m.id !== memberId),
      updatedAt: new Date().toISOString(),
    };
    this.groups = this.groups.map((g) => (g.id === groupId ? updated : g));
    this.emit({ type: 'group.updated', group: updated });
    return { ...updated, members: [...updated.members] };
  }

  async dissolveGroup(groupId: string): Promise<void> {
    this.groups = this.groups.filter((g) => g.id !== groupId);
    delete this.messagesByGroup[groupId];
    for (const job of this.schedulesByGroup[groupId] ?? []) {
      delete this.scheduleRunsByJob[job.id];
    }
    delete this.schedulesByGroup[groupId];
  }

  async markGroupRead(groupId: string, readSeq: number): Promise<void> {
    this.emit({
      type: 'group.read',
      groupId,
      readSeq,
      readerId: this.currentUser.id,
    });
  }

  async createGroupInvite(
    groupId: string,
    reset?: boolean
  ): Promise<GroupInvite> {
    const group = this.groups.find((g) => g.id === groupId);
    if (!group) {
      throw new Error(`Unknown group: ${groupId}`);
    }
    if (group.isDirect) {
      throw new Error('私聊不支持生成群邀请链接');
    }

    const existingCode = this.activeGroupInviteByGroupId[groupId];
    if (!reset && existingCode) {
      const existing = this.groupInvitesByCode[existingCode];
      if (existing && Date.parse(existing.expiresAt) > Date.now()) {
        return { ...existing };
      }
    }

    if (existingCode) {
      delete this.groupInvitesByCode[existingCode];
    }

    const code = `GRP-${String(++this.idCounter).padStart(6, '0')}`;
    const invite: GroupInvite = {
      code,
      groupId: group.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    };
    this.groupInvitesByCode[code] = invite;
    this.activeGroupInviteByGroupId[groupId] = code;
    return { ...invite };
  }

  async joinGroupByInvite(code: string): Promise<JoinGroupByInviteResult> {
    const normalized = code.trim().toUpperCase();
    const invite = this.groupInvitesByCode[normalized];
    if (!invite) {
      throw new Error('邀请链接不存在或已失效');
    }
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      throw new Error('邀请链接已过期');
    }
    const group = this.groups.find((g) => g.id === invite.groupId);
    if (!group) {
      throw new Error('对应群聊不存在');
    }

    const alreadyMember = group.members.some(
      (member) => member.id === this.currentUser.id
    );
    if (alreadyMember) {
      return {
        group: { ...group, members: [...group.members] },
        alreadyMember: true,
      };
    }

    const updated: ChatGroup = {
      ...group,
      members: [...group.members, { ...this.currentUser }],
      updatedAt: new Date().toISOString(),
    };
    this.groups = this.groups.map((g) => (g.id === group.id ? updated : g));
    this.emit({ type: 'group.updated', group: updated });
    return {
      group: { ...updated, members: [...updated.members] },
      alreadyMember: false,
    };
  }

  // ============================================================================
  // Messages
  // ============================================================================

  async listMessages(groupId: string): Promise<ChatMessage[]> {
    return (this.messagesByGroup[groupId] ?? []).map((message) => ({
      ...message,
      attachments: [...message.attachments],
      ...(message.parts ? { parts: [...message.parts] } : {}),
      ...(message.readByIds ? { readByIds: [...message.readByIds] } : {}),
    }));
  }

  async listMessagesPage(
    groupId: string,
    options?: ListMessagesPageOptions
  ): Promise<ChatMessagesPage> {
    const limit =
      typeof options?.limit === 'number' && options.limit > 0
        ? Math.min(100, Math.floor(options.limit))
        : 50;
    const beforeSeq =
      typeof options?.beforeSeq === 'number' && options.beforeSeq > 0
        ? Math.floor(options.beforeSeq)
        : 0;
    const all = await this.listMessages(groupId);
    const filtered =
      beforeSeq > 0 ? all.filter((m) => m.seq < beforeSeq) : all;
    const hasMore = filtered.length > limit;
    const slice = hasMore ? filtered.slice(filtered.length - limit) : filtered;
    const nextBeforeSeq = hasMore && slice.length > 0 ? slice[0].seq : null;
    return {
      messages: slice,
      limit,
      hasMore,
      nextBeforeSeq,
    };
  }

  async sendMessage(input: SendMessageInput): Promise<ChatMessage> {
    const group = this.groups.find((g) => g.id === input.groupId);
    if (!group) {
      throw new Error(`Unknown group: ${input.groupId}`);
    }

    const existingMessages = this.messagesByGroup[input.groupId] ?? [];
    const opKey = input.opKey ?? `op-${++this.idCounter}`;
    const duplicate = existingMessages.find((m) => m.opKey === opKey);
    if (duplicate) {
      return duplicate;
    }

    const nextSeq = group.lastSeq + 1;
    const message: ChatMessage = {
      id: `msg-${input.groupId}-${nextSeq}-${++this.idCounter}`,
      groupId: input.groupId,
      seq: nextSeq,
      opKey,
      sender: this.currentUser,
      text: input.text,
      attachments: input.attachments ? [...input.attachments] : [],
      replyToSeq: input.replyToSeq,
      createdAt: new Date().toISOString(),
      status: 'sent',
    };

    this.emit({ type: 'message.created', message });
    this.scheduleAgentReplies(group, message);
    return message;
  }

  async resetGroupContext(groupId: string): Promise<ChatMessage> {
    const group = this.groups.find((g) => g.id === groupId);
    if (!group) {
      throw new Error(`Unknown group: ${groupId}`);
    }
    const nextSeq = group.lastSeq + 1;
    const message: ChatMessage = {
      id: `msg-${groupId}-${nextSeq}-${++this.idCounter}`,
      groupId,
      seq: nextSeq,
      opKey: `sys:context_reset:${++this.idCounter}`,
      kind: 'system',
      sender: this.currentUser,
      text: `${this.currentUser.name} 开启了新会话，以上上下文已清空`,
      createdAt: new Date().toISOString(),
      status: 'sent',
    };
    this.emit({ type: 'message.created', message });
    return message;
  }

  async recallMessage(groupId: string, seq: number): Promise<void> {
    const list = this.messagesByGroup[groupId];
    if (!list) {
      return;
    }
    const target = list.find((m) => m.seq === seq);
    if (!target || target.status === 'recalled') {
      return;
    }
    this.emit({ type: 'message.recalled', groupId, seq });
  }

  async toggleReaction(
    groupId: string,
    seq: number,
    emoji: string
  ): Promise<ChatMessage> {
    const list = this.messagesByGroup[groupId] ?? [];
    const target = list.find((m) => m.seq === seq);
    if (!target) {
      throw new Error(`Unknown message seq ${seq} in group ${groupId}`);
    }
    const currentReactions = target.reactions ?? [];
    const existing = currentReactions.find((r) => r.emoji === emoji);
    const uid = this.currentUser.id;
    let nextReactions: typeof currentReactions;
    if (existing) {
      const hasSelf = existing.memberIds.includes(uid);
      const nextMemberIds = hasSelf
        ? existing.memberIds.filter((id) => id !== uid)
        : [...existing.memberIds, uid];
      nextReactions =
        nextMemberIds.length === 0
          ? currentReactions.filter((r) => r.emoji !== emoji)
          : currentReactions.map((r) =>
              r.emoji === emoji ? { ...r, memberIds: nextMemberIds } : r
            );
    } else {
      nextReactions = [...currentReactions, { emoji, memberIds: [uid] }];
    }
    this.emit({
      type: 'message.reaction',
      groupId,
      seq,
      reactions: nextReactions,
    });
    return { ...target, reactions: nextReactions };
  }

  async cancelActiveResponse(groupId: string): Promise<void> {
    const handles = this.activeStreams.get(groupId);
    if (!handles || handles.length === 0) {
      return;
    }
    this.activeStreams.delete(groupId);
    for (const handle of handles) {
      handle.cancel();
    }
  }

  // ============================================================================
  // Team Issues & Customizable Status Catalog
  // ============================================================================

  async listIssueStatuses(
    includeArchived = false
  ): Promise<IssueStatusEntry[]> {
    const list = this.statusesByWorkspace[this.workspaceId] ?? [];
    const filtered = includeArchived
      ? list
      : list.filter((st) => !st.archivedAt);
    return filtered
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((st) => ({ ...st }));
  }

  async createIssueStatus(
    input: CreateIssueStatusInput
  ): Promise<IssueStatusEntry> {
    const current = this.statusesByWorkspace[this.workspaceId] ?? [];
    const now = new Date().toISOString();
    const id = `st-${++this.idCounter}`;
    const key =
      input.key?.trim() || slugify(input.name, `status_${this.idCounter}`);
    const maxPos = current.reduce((max, st) => Math.max(max, st.position), -1);
    const entry: IssueStatusEntry = {
      id,
      workspaceId: this.workspaceId,
      key,
      name: input.name.trim(),
      description: input.description?.trim() || undefined,
      category: input.category,
      color: input.color,
      icon: input.icon,
      isSystem: false,
      position: maxPos + 1,
      createdAt: now,
      updatedAt: now,
    };
    const next = [...current, entry];
    this.statusesByWorkspace[this.workspaceId] = next;
    this.emit({ type: 'issue.statuses.updated', statuses: next });
    return { ...entry };
  }

  async updateIssueStatus(
    statusId: string,
    patch: UpdateIssueStatusInput
  ): Promise<IssueStatusEntry> {
    const current = this.statusesByWorkspace[this.workspaceId] ?? [];
    const target = current.find((st) => st.id === statusId);
    if (!target) {
      throw new Error(`Unknown issue status: ${statusId}`);
    }
    const now = new Date().toISOString();
    const updated: IssueStatusEntry = {
      ...target,
      name:
        patch.name !== undefined
          ? patch.name.trim() || target.name
          : target.name,
      description:
        patch.description !== undefined
          ? patch.description.trim() || undefined
          : target.description,
      color: patch.color !== undefined ? patch.color : target.color,
      icon: patch.icon !== undefined ? patch.icon : target.icon,
      position: patch.position !== undefined ? patch.position : target.position,
      archivedAt:
        patch.archived === undefined
          ? target.archivedAt
          : patch.archived
            ? now
            : undefined,
      updatedAt: now,
    };
    const next = current.map((st) => (st.id === statusId ? updated : st));
    this.statusesByWorkspace[this.workspaceId] = next;
    this.emit({ type: 'issue.statuses.updated', statuses: next });
    return { ...updated };
  }

  async reorderIssueStatuses(
    statusIds: readonly string[]
  ): Promise<IssueStatusEntry[]> {
    const current = this.statusesByWorkspace[this.workspaceId] ?? [];
    const orderMap = new Map(statusIds.map((id, idx) => [id, idx]));
    const now = new Date().toISOString();
    const next = current
      .map((st) => ({
        ...st,
        position: orderMap.get(st.id) ?? st.position + statusIds.length,
        updatedAt: now,
      }))
      .sort((a, b) => a.position - b.position)
      .map((st, idx) => ({ ...st, position: idx }));
    this.statusesByWorkspace[this.workspaceId] = next;
    this.emit({ type: 'issue.statuses.updated', statuses: next });
    return next.map((st) => ({ ...st }));
  }

  async deleteIssueStatus(
    statusId: string,
    fallbackStatusKey?: string
  ): Promise<void> {
    const current = this.statusesByWorkspace[this.workspaceId] ?? [];
    const target = current.find((st) => st.id === statusId);
    if (!target) {
      return;
    }
    const remaining = current.filter((st) => st.id !== statusId);
    const fallbackKey =
      fallbackStatusKey?.trim() ||
      remaining.find((st) => !st.archivedAt)?.key ||
      'backlog';

    // Migrate issues currently in this status to fallbackStatusKey
    const issues = this.issuesByWorkspace[this.workspaceId] ?? [];
    this.issuesByWorkspace[this.workspaceId] = issues.map((issue) =>
      issue.status === target.key
        ? { ...issue, status: fallbackKey, updatedAt: new Date().toISOString() }
        : issue
    );

    const next = remaining
      .sort((a, b) => a.position - b.position)
      .map((st, idx) => ({ ...st, position: idx }));
    this.statusesByWorkspace[this.workspaceId] = next;
    this.emit({ type: 'issue.statuses.updated', statuses: next });
  }

  async listIssues(): Promise<TeamIssue[]> {
    return (this.issuesByWorkspace[this.workspaceId] ?? []).map((issue) => ({
      ...issue,
      assigneeIds: [...issue.assigneeIds],
    }));
  }

  private resolveSenderById(id: string): Sender | null {
    if (id === this.currentUser.id) {
      return this.currentUser;
    }
    const agent = this.availableAgents.find((a) => a.id === id);
    if (agent) {
      return agent;
    }
    const humanContact = SEED_HUMAN_CONTACTS.find((h) => h.id === id);
    if (humanContact) {
      return humanContact;
    }
    const wsMember = (this.membersByWorkspace[this.workspaceId] ?? []).find(
      (m) => m.userId === id || m.id === id
    );
    if (wsMember) {
      return {
        kind: 'human',
        id: wsMember.userId,
        name: wsMember.name,
        avatar: wsMember.avatar,
      };
    }
    return null;
  }

  async createIssue(input: CreateIssueInput): Promise<CreateIssueResponse> {
    const ws = this.workspaces.find((w) => w.id === this.workspaceId);
    const prefix = ws?.issuePrefix || 'TASK';
    const nextNumber = (this.issueCountersByWorkspace[this.workspaceId] ?? 0) + 1;
    this.issueCountersByWorkspace[this.workspaceId] = nextNumber;

    const now = new Date().toISOString();
    const issueId = `issue-${++this.idCounter}`;
    const identifier = `${prefix}-${nextNumber}`;
    const assigneeIds = Array.from(new Set(input.assigneeIds));
    const chatMode: 'direct' | 'group' =
      assigneeIds.length <= 1 ? 'direct' : 'group';
    const statuses = this.statusesByWorkspace[this.workspaceId] ?? [];
    const defaultStatus =
      statuses.find((s) => !s.archivedAt)?.key ?? 'todo';
    const status = input.status?.trim() || defaultStatus;
    const priority = input.priority ?? 'medium';

    const groupId = `grp-issue-${++this.idCounter}`;
    const memberMap = new Map<string, Sender>([
      [this.currentUser.id, this.currentUser],
    ]);
    for (const assigneeId of assigneeIds) {
      const resolved = this.resolveSenderById(assigneeId);
      if (resolved) {
        memberMap.set(resolved.id, resolved);
      }
    }
    const members = Array.from(memberMap.values());

    const openingText = input.description?.trim()
      ? `创建任务 ${identifier}：${input.title.trim()}\n\n${input.description.trim()}`
      : `创建任务 ${identifier}：${input.title.trim()}`;

    const openingMessage: ChatMessage = {
      id: `msg-${groupId}-1`,
      groupId,
      seq: 1,
      opKey: `issue-open-${issueId}`,
      sender: this.currentUser,
      text: openingText,
      attachments: [],
      createdAt: now,
      status: 'sent',
    };

    const group: ChatGroup = {
      id: groupId,
      workspaceId: this.workspaceId,
      name: `${identifier} ${input.title.trim()}`,
      topic: input.description?.trim() || `任务 ${identifier} 协作讨论`,
      category: '任务协作',
      unreadCount: 0,
      lastSeq: 1,
      readSeq: 1,
      members,
      pinned: false,
      isDirect: chatMode === 'direct',
      visibility: 'private',
      createdAt: now,
      ownerId: this.currentUser.id,
      collab: chatMode === 'group' ? (input.collab ?? { mode: 'none' }) : undefined,
      lastMessagePreview: `${this.currentUser.name}: ${openingText}`,
      updatedAt: now,
      issueId,
      issueIdentifier: identifier,
    };

    const trimmedWorkdir = input.workdir?.trim();
    const issue: TeamIssue = {
      id: issueId,
      workspaceId: this.workspaceId,
      identifier,
      title: input.title.trim(),
      description: input.description?.trim() ?? '',
      status,
      priority,
      assigneeIds,
      groupId,
      chatMode,
      ...(trimmedWorkdir ? { workdir: trimmedWorkdir } : {}),
      createdAt: now,
      updatedAt: now,
    };

    this.issuesByWorkspace[this.workspaceId] = [
      issue,
      ...(this.issuesByWorkspace[this.workspaceId] ?? []),
    ];
    this.groups = [group, ...this.groups];
    this.messagesByGroup[groupId] = [openingMessage];

    this.emit({ type: 'issue.created', issue, group });
    this.emit({ type: 'group.updated', group });
    this.emit({ type: 'message.created', message: openingMessage });

    return {
      issue: { ...issue, assigneeIds: [...issue.assigneeIds] },
      group: { ...group, members: [...group.members] },
      openingMessage: { ...openingMessage },
    };
  }

  async updateIssue(
    issueId: string,
    patch: UpdateIssueInput
  ): Promise<UpdateIssueResponse> {
    const list = this.issuesByWorkspace[this.workspaceId] ?? [];
    const current = list.find((item) => item.id === issueId);
    if (!current) {
      throw new Error(`Unknown issue: ${issueId}`);
    }
    const now = new Date().toISOString();
    const nextAssigneeIds =
      patch.assigneeIds !== undefined
        ? Array.from(new Set(patch.assigneeIds))
        : current.assigneeIds;
    const nextWorkdir =
      patch.workdir !== undefined
        ? patch.workdir.trim() || undefined
        : current.workdir;
    const updated: TeamIssue = {
      id: current.id,
      workspaceId: current.workspaceId,
      identifier: current.identifier,
      title:
        patch.title !== undefined
          ? patch.title.trim() || current.title
          : current.title,
      description:
        patch.description !== undefined
          ? patch.description.trim()
          : current.description,
      status: patch.status !== undefined ? patch.status : current.status,
      priority: patch.priority !== undefined ? patch.priority : current.priority,
      assigneeIds: nextAssigneeIds,
      groupId: current.groupId,
      chatMode: nextAssigneeIds.length <= 1 ? 'direct' : 'group',
      ...(nextWorkdir ? { workdir: nextWorkdir } : {}),
      createdAt: current.createdAt,
      updatedAt: now,
    };
    this.issuesByWorkspace[this.workspaceId] = list.map((item) =>
      item.id === issueId ? updated : item
    );

    let systemMessage: ChatMessage | undefined;
    if (patch.status && patch.status !== current.status) {
      const statuses = this.statusesByWorkspace[this.workspaceId] ?? [];
      const statusLabel =
        statuses.find((s) => s.key === patch.status)?.name ?? patch.status;
      const groupMsgs = this.messagesByGroup[current.groupId] ?? [];
      const nextSeq =
        groupMsgs.reduce((max, m) => Math.max(max, m.seq), 0) + 1;
      systemMessage = {
        id: `sys-issue-${++this.idCounter}`,
        groupId: current.groupId,
        seq: nextSeq,
        opKey: `sys-issue-${this.idCounter}`,
        kind: 'system',
        sender: this.currentUser,
        text: `${this.currentUser.name} 将任务 ${current.identifier} 状态更新为「${statusLabel}」`,
        attachments: [],
        createdAt: now,
        status: 'sent',
      };
      this.emit({ type: 'message.created', message: systemMessage });
    }

    this.emit({ type: 'issue.updated', issue: updated });
    return {
      issue: { ...updated, assigneeIds: [...updated.assigneeIds] },
      ...(systemMessage ? { systemMessage } : {}),
    };
  }

  async deleteIssue(issueId: string): Promise<void> {
    const list = this.issuesByWorkspace[this.workspaceId] ?? [];
    const target = list.find((item) => item.id === issueId);
    if (!target) {
      return;
    }
    this.issuesByWorkspace[this.workspaceId] = list.filter(
      (item) => item.id !== issueId
    );
    if (target.groupId) {
      delete this.messagesByGroup[target.groupId];
      delete this.knowledgeByGroup[target.groupId];
    }
    this.emit({
      type: 'issue.deleted',
      workspaceId: target.workspaceId,
      issueId: target.id,
      ...(target.groupId ? { groupId: target.groupId } : {}),
    });
  }

  // ============================================================================
  // Agents, Config, Env & Three-Root Skills
  // ============================================================================

  async listAvailableAgents(scope = 'all'): Promise<AgentSender[]> {
    const normalized = scope.trim();
    const list =
      !normalized || normalized === 'all'
        ? this.availableAgents
        : this.workspaces.find((ws) => ws.id === normalized)?.kind === 'personal'
          ? this.availableAgents.filter(
              (agent) =>
                !agent.ownerId ||
                agent.ownerId === this.currentUser.id ||
                Boolean(agent.mountedWorkspaceIds?.includes(normalized))
            )
          : this.availableAgents.filter((agent) =>
              Boolean(agent.mountedWorkspaceIds?.includes(normalized))
            );
    return list.map((agent) => ({
      ...agent,
      mountedWorkspaceIds: agent.mountedWorkspaceIds
        ? [...agent.mountedWorkspaceIds]
        : [],
    }));
  }

  async mountAgentToWorkspace(
    workspaceId: string,
    agentId: string
  ): Promise<AgentSender> {
    const ws = this.workspaces.find((item) => item.id === workspaceId);
    if (!ws) {
      throw new Error(`Unknown workspace: ${workspaceId}`);
    }
    if (ws.kind === 'personal') {
      throw new Error('个人空间不支持挂载组织 Agent');
    }
    const target = this.availableAgents.find((a) => a.id === agentId);
    if (!target) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    const currentMounted = target.mountedWorkspaceIds ?? [];
    const nextMounted = currentMounted.includes(workspaceId)
      ? [...currentMounted]
      : [...currentMounted, workspaceId];
    const updated: AgentSender = {
      ...target,
      mountedWorkspaceIds: nextMounted,
    };
    this.replaceAgent(updated);
    this.emit({ type: 'agent.updated', agent: updated });
    return {
      ...updated,
      mountedWorkspaceIds: [...nextMounted],
    };
  }

  async unmountAgentFromWorkspace(
    workspaceId: string,
    agentId: string
  ): Promise<AgentSender> {
    const target = this.availableAgents.find((a) => a.id === agentId);
    if (!target) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    const currentMounted = target.mountedWorkspaceIds ?? [];
    const nextMounted = currentMounted.filter((id) => id !== workspaceId);
    const updated: AgentSender = {
      ...target,
      mountedWorkspaceIds: nextMounted,
    };
    this.replaceAgent(updated);
    this.emit({ type: 'agent.updated', agent: updated });
    return {
      ...updated,
      mountedWorkspaceIds: [...nextMounted],
    };
  }

  async updateAgent(
    agentId: string,
    patch: AgentProfilePatch
  ): Promise<AgentSender> {
    const target = this.availableAgents.find((a) => a.id === agentId);
    if (!target) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    const updated: AgentSender = {
      ...target,
      ...(patch.name !== undefined ? { name: patch.name.trim() || target.name } : {}),
      ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
      ...(patch.intro !== undefined ? { intro: patch.intro } : {}),
      ...(patch.acceptFriendRequests !== undefined
        ? { acceptFriendRequests: patch.acceptFriendRequests }
        : {}),
    };
    this.replaceAgent(updated);
    this.emit({ type: 'agent.updated', agent: updated });
    return { ...updated };
  }

  async updateAgentConfig(
    agentId: string,
    patch: AgentConfigPatch
  ): Promise<AgentSender> {
    const target = this.availableAgents.find((a) => a.id === agentId);
    if (!target) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    const { workdir: existingWorkdir, ...restTarget } = target;
    const nextWorkdir =
      patch.workdir !== undefined
        ? patch.workdir.trim() || undefined
        : existingWorkdir;
    const updated: AgentSender = {
      ...restTarget,
      ...(nextWorkdir !== undefined ? { workdir: nextWorkdir } : {}),
      ...(patch.instructions !== undefined ? { instructions: patch.instructions } : {}),
      ...(patch.conversationStarters !== undefined
        ? { conversationStarters: [...patch.conversationStarters] }
        : {}),
      ...(patch.runtimeId !== undefined ? { runtimeId: patch.runtimeId } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.thinkingLevel !== undefined
        ? { thinkingLevel: patch.thinkingLevel }
        : {}),
      ...(patch.maxConcurrentTasks !== undefined
        ? { maxConcurrentTasks: patch.maxConcurrentTasks }
        : {}),
      ...(patch.customArgs !== undefined ? { customArgs: [...patch.customArgs] } : {}),
      ...(patch.mcpConfigJson !== undefined
        ? { mcpConfigJson: patch.mcpConfigJson }
        : {}),
      ...(patch.permissionMode !== undefined
        ? { permissionMode: patch.permissionMode }
        : {}),
      ...(patch.invocationTargets !== undefined
        ? { invocationTargets: [...patch.invocationTargets] }
        : {}),
      ...(patch.toolDetailsVisibility !== undefined
        ? { toolDetailsVisibility: patch.toolDetailsVisibility }
        : {}),
      ...(patch.archived !== undefined
        ? { archivedAt: patch.archived ? new Date().toISOString() : undefined }
        : {}),
    };
    this.replaceAgent(updated);
    this.emit({ type: 'agent.updated', agent: updated });
    return { ...updated };
  }

  async getAgentEnv(agentId: string): Promise<Record<string, string>> {
    return { ...(this.agentEnvById[agentId] ?? {}) };
  }

  async putAgentEnv(
    agentId: string,
    env: Record<string, string>
  ): Promise<Record<string, string>> {
    this.agentEnvById[agentId] = { ...env };
    const target = this.availableAgents.find((a) => a.id === agentId);
    if (target) {
      const keyCount = Object.keys(env).length;
      this.replaceAgent({
        ...target,
        hasCustomEnv: keyCount > 0,
        customEnvKeyCount: keyCount,
      });
    }
    return { ...this.agentEnvById[agentId] };
  }

  async updateAgentWakeMode(
    agentId: string,
    mode: WakeMode
  ): Promise<AgentSender> {
    const nextWakeState = wakeStateForMode(mode);
    const existingAvailable = this.availableAgents.find(
      (agent) => agent.id === agentId
    );
    const existingInGroups = this.groups
      .flatMap((group) => group.members)
      .find(
        (member): member is AgentSender =>
          member.kind === 'agent' && member.id === agentId
      );

    const baseAgent = existingAvailable ?? existingInGroups;
    if (!baseAgent) {
      throw new Error(`Unknown agent: ${agentId}`);
    }

    const updatedAgent: AgentSender = {
      ...baseAgent,
      wakeMode: mode,
      wakeState: nextWakeState,
    };

    this.replaceAgent(updatedAgent);
    return { ...updatedAgent };
  }

  async createAgent(input: CreateAgentInput): Promise<AgentSender> {
    const trimmedName = input.name.trim();
    const trimmedPlatform = input.platform.trim();
    if (!trimmedName) {
      throw new Error('Agent 名称不能为空');
    }
    if (!trimmedPlatform) {
      throw new Error('请选择 Agent 平台');
    }

    const runtimeId = input.runtimeId?.trim() || undefined;
    const intro = input.intro?.trim() || undefined;
    const instructions = input.instructions?.trim() || undefined;
    const model = input.model?.trim() || undefined;
    const workdir = input.workdir?.trim() || undefined;
    const platformBadges: Readonly<Record<string, string>> = {
      claude: 'Claude',
      codex: 'Codex',
      antigravity: 'Antigravity',
      opencode: 'OpenCode',
      cursor: 'Cursor',
      kimi: 'Kimi',
      qwen: 'Qwen',
      copilot: 'Copilot',
      grok: 'Grok',
      pi: 'Pi',
    };
    const badge =
      platformBadges[trimmedPlatform.toLowerCase()] ?? trimmedPlatform;

    const id = `agent-created-${++this.idCounter}`;
    const agent: AgentSender = {
      kind: 'agent',
      id,
      workspaceId: this.workspaceId,
      ownerId: this.currentUser.id,
      ownerName: this.currentUser.name,
      name: trimmedName,
      platform: trimmedPlatform,
      badge,
      wakeState: runtimeId ? 'online' : 'offline',
      wakeMode: { kind: 'oncall' },
      ...(runtimeId ? { runtimeId } : {}),
      ...(intro ? { intro } : {}),
      ...(instructions ? { instructions } : {}),
      ...(model ? { model } : {}),
      ...(workdir ? { workdir } : {}),
      permissionMode: 'public_to',
      toolDetailsVisibility: 'everyone',
      acceptFriendRequests: true,
      skills: [],
      runtimeSkills: [],
      mountedWorkspaceIds: [],
    };
    this.availableAgents = [...this.availableAgents, agent];
    if (input.groupId) {
      await this.addMemberToGroup(input.groupId, agent);
    }
    this.emit({ type: 'agent.updated', agent });
    return { ...agent };
  }

  async listWorkspaceSkills(): Promise<SkillEntry[]> {
    return this.workspaceSkills.map((sk) => ({ ...sk }));
  }

  async listAgentSkills(agentId: string): Promise<AgentSkillsBundle> {
    const agent = this.availableAgents.find((a) => a.id === agentId);
    if (!agent) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    return {
      skills: (agent.skills ?? []).map((s) => ({ ...s })),
      runtimeSkills: (agent.runtimeSkills ?? []).map((s) => ({ ...s })),
    };
  }

  async syncAgentSkills(agentId: string): Promise<AgentSkillsBundle> {
    return this.listAgentSkills(agentId);
  }

  async toggleAgentSkill(
    agentId: string,
    skillKey: string,
    root: SkillRoot,
    enabled: boolean
  ): Promise<AgentSkillsBundle> {
    const agent = this.availableAgents.find((a) => a.id === agentId);
    if (!agent) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    const updateList = (list: readonly SkillEntry[]) =>
      list.map((sk) =>
        sk.key === skillKey && sk.root === root ? { ...sk, enabled } : sk
      );
    const updated: AgentSender = {
      ...agent,
      skills: updateList(agent.skills ?? []),
      runtimeSkills: updateList(agent.runtimeSkills ?? []),
    };
    this.replaceAgent(updated);
    return {
      skills: (updated.skills ?? []).map((s) => ({ ...s })),
      runtimeSkills: (updated.runtimeSkills ?? []).map((s) => ({ ...s })),
    };
  }

  async importAgentSkill(
    agentId: string,
    skillKey: string,
    root: SkillRoot
  ): Promise<AgentSkillsBundle> {
    const agent = this.availableAgents.find((a) => a.id === agentId);
    if (!agent) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    const source =
      this.workspaceSkills.find((s) => s.key === skillKey) ?? {
        id: `sk-${++this.idCounter}`,
        key: skillKey,
        name: skillKey,
        description: '已导入工作空间技能',
        root,
        enabled: true,
      };
    const existingSkills = agent.skills ?? [];
    const nextSkills = existingSkills.some(
      (s) => s.key === skillKey && s.root === root
    )
      ? existingSkills
      : [...existingSkills, { ...source, root, enabled: true }];
    const updated: AgentSender = { ...agent, skills: nextSkills };
    this.replaceAgent(updated);
    return {
      skills: nextSkills.map((s) => ({ ...s })),
      runtimeSkills: (updated.runtimeSkills ?? []).map((s) => ({ ...s })),
    };
  }

  // ============================================================================
  // Contacts & Knowledge
  // ============================================================================

  private getOwnIdentityIds(): Set<string> {
    const ids = new Set<string>([this.currentUser.id]);
    for (const agent of this.availableAgents) {
      if (!agent.ownerId || agent.ownerId === this.currentUser.id) {
        ids.add(agent.id);
      }
    }
    return ids;
  }

  private getMockEmailForSender(sender: Sender): string | undefined {
    if (sender.kind !== 'human') {
      return undefined;
    }
    if (sender.id === this.currentUser.id) {
      return this.authAccount.email;
    }
    switch (sender.id) {
      case 'human-self':
        return 'lin@chatbot.local';
      case 'human-yun':
        return 'zhou@chatbot.local';
      case 'human-suhang':
        return 'suhang@chatbot.local';
      case 'human-chennian':
        return 'chennian@chatbot.local';
      default:
        return undefined;
    }
  }

  private getContactDirectory(): Sender[] {
    const map = new Map<string, Sender>();
    const add = (sender: Sender) => {
      if (!map.has(sender.id)) {
        map.set(sender.id, sender);
      }
    };
    add(this.currentUser);
    for (const human of SEED_HUMAN_CONTACTS) {
      add(human);
    }
    for (const agent of this.availableAgents) {
      add(agent);
    }
    add(PEER_AGENT_SUHANG_GLM);
    add(PEER_AGENT_CHENNIAN_QWEN);
    for (const group of this.groups) {
      for (const member of group.members) {
        add(member);
      }
    }
    return [...map.values()];
  }

  private addBidirectionalMockFriend(a: Sender, b: Sender): void {
    const listA = this.friendsByMemberId[a.id] ?? [];
    if (!listA.some((item) => item.id === b.id)) {
      this.friendsByMemberId[a.id] = [b, ...listA];
    }
    const listB = this.friendsByMemberId[b.id] ?? [];
    if (!listB.some((item) => item.id === a.id)) {
      this.friendsByMemberId[b.id] = [a, ...listB];
    }
  }

  private resolveContactRelation(
    actorId: string,
    targetId: string
  ): {
    readonly relation: ContactRelationStatus;
    readonly pendingRequestId?: string;
  } {
    const friends = this.friendsByMemberId[actorId] ?? [];
    if (friends.some((friend) => friend.id === targetId)) {
      return { relation: 'friend' };
    }
    const incoming = this.friendRequests.find(
      (req) => req.from.id === targetId && req.to.id === actorId
    );
    if (incoming) {
      return { relation: 'incoming_pending', pendingRequestId: incoming.id };
    }
    const outgoing = this.outgoingFriendRequests.find(
      (req) => req.from.id === actorId && req.to.id === targetId
    );
    if (outgoing) {
      return { relation: 'outgoing_pending', pendingRequestId: outgoing.id };
    }
    return { relation: 'none' };
  }

  async listContacts(): Promise<ContactsBundle> {
    const ownIds = this.getOwnIdentityIds();
    const friendsByMemberId: Record<string, Sender[]> = {};
    for (const memberId of ownIds) {
      friendsByMemberId[memberId] = [...(this.friendsByMemberId[memberId] ?? [])];
    }
    return {
      friends: [...(this.friendsByMemberId[this.currentUser.id] ?? [])],
      friendsByMemberId,
      friendRequests: this.friendRequests.filter((req) => ownIds.has(req.to.id)),
      outgoingFriendRequests: this.outgoingFriendRequests.filter((req) =>
        ownIds.has(req.from.id)
      ),
      groupInvitations: [...this.groupInvitations],
    };
  }

  async searchContacts(
    query: string,
    forMemberId?: string
  ): Promise<readonly ContactSearchResult[]> {
    const ownIds = this.getOwnIdentityIds();
    const actorId = forMemberId?.trim() || this.currentUser.id;
    const normalizedQuery = query.trim().toLowerCase();

    const candidates = this.getContactDirectory().filter((candidate) => {
      if (candidate.id === actorId) {
        return false;
      }
      if (ownIds.has(actorId) && ownIds.has(candidate.id)) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      const email = this.getMockEmailForSender(candidate);
      const searchableFields: Array<string | undefined> = [
        candidate.name,
        candidate.id,
        candidate.cardCode,
        candidate.intro,
        email,
        candidate.kind === 'agent' ? candidate.platform : undefined,
        candidate.kind === 'agent' ? candidate.badge : undefined,
        candidate.kind === 'agent' ? candidate.ownerName : undefined,
      ];
      return searchableFields.some(
        (field) =>
          typeof field === 'string' &&
          field.toLowerCase().includes(normalizedQuery)
      );
    });

    return candidates.map((sender) => {
      const { relation, pendingRequestId } = this.resolveContactRelation(
        actorId,
        sender.id
      );
      return {
        sender,
        relation,
        ...(pendingRequestId ? { pendingRequestId } : {}),
      };
    });
  }

  async sendFriendRequest(
    input: SendFriendRequestInput
  ): Promise<SendFriendRequestResult> {
    const fromId = input.fromId?.trim() || this.currentUser.id;
    const ownIds = this.getOwnIdentityIds();
    if (!ownIds.has(fromId)) {
      throw new Error('无权以该身份发起好友申请');
    }
    const directory = this.getContactDirectory();
    const fromSender = directory.find((item) => item.id === fromId);
    if (!fromSender) {
      throw new Error('未找到申请发起身份');
    }

    let toSender: Sender | undefined;
    if (input.toId?.trim()) {
      const targetId = input.toId.trim();
      toSender = directory.find((item) => item.id === targetId);
    } else if (input.query?.trim()) {
      const q = input.query.trim().toLowerCase();
      toSender = directory.find((item) => {
        const email = this.getMockEmailForSender(item)?.toLowerCase();
        return (
          item.id.toLowerCase() === q ||
          item.cardCode?.toLowerCase() === q ||
          email === q ||
          item.name.toLowerCase() === q
        );
      });
    }

    if (!toSender) {
      throw new Error('未找到对应的用户或 Agent');
    }
    if (toSender.id === fromSender.id || ownIds.has(toSender.id)) {
      throw new Error('不能添加自己或自己的 Agent 为好友');
    }

    const existingFriends = this.friendsByMemberId[fromSender.id] ?? [];
    if (existingFriends.some((friend) => friend.id === toSender.id)) {
      throw new Error('你们已经是好友了');
    }

    const reverseIncoming = this.friendRequests.find(
      (req) => req.from.id === toSender.id && req.to.id === fromSender.id
    );
    if (reverseIncoming) {
      this.friendRequests = this.friendRequests.filter(
        (req) => req.id !== reverseIncoming.id
      );
      this.addBidirectionalMockFriend(fromSender, toSender);
      this.emit({
        type: 'contacts.updated',
        reason: 'friend_request_accepted',
        affectedUserIds: [fromSender.id, toSender.id],
        request: reverseIncoming,
      });
      return { request: reverseIncoming, autoAccepted: true };
    }

    if (toSender.acceptFriendRequests === false) {
      throw new Error('对方暂不接收好友申请');
    }

    const existingOutgoing = this.outgoingFriendRequests.find(
      (req) => req.from.id === fromSender.id && req.to.id === toSender.id
    );
    if (existingOutgoing) {
      return { request: existingOutgoing, autoAccepted: false };
    }

    const trimmedNote = input.note?.trim();
    const request: FriendRequest = {
      id: `fr-${++this.idCounter}`,
      from: fromSender,
      to: toSender,
      ...(trimmedNote ? { note: trimmedNote } : {}),
      createdAt: new Date().toISOString(),
    };
    this.outgoingFriendRequests = [request, ...this.outgoingFriendRequests];
    this.emit({
      type: 'contacts.updated',
      reason: 'friend_request_created',
      affectedUserIds: [fromSender.id, toSender.id],
      request,
    });
    return { request, autoAccepted: false };
  }

  async respondFriendRequest(
    requestId: string,
    accept: boolean
  ): Promise<void> {
    const req = this.friendRequests.find((r) => r.id === requestId);
    this.friendRequests = this.friendRequests.filter((r) => r.id !== requestId);
    this.outgoingFriendRequests = this.outgoingFriendRequests.filter(
      (r) => r.id !== requestId
    );
    if (accept && req) {
      this.addBidirectionalMockFriend(req.to, req.from);
    }
    this.emit({
      type: 'contacts.updated',
      reason: accept ? 'friend_request_accepted' : 'friend_request_ignored',
      ...(req ? { affectedUserIds: [req.from.id, req.to.id], request: req } : {}),
    });
  }

  async removeFriend(friendId: string, ownerId?: string): Promise<void> {
    const actorId = ownerId?.trim() || this.currentUser.id;
    const actorList = this.friendsByMemberId[actorId] ?? [];
    this.friendsByMemberId[actorId] = actorList.filter(
      (friend) => friend.id !== friendId
    );
    if (this.friendsByMemberId[friendId]) {
      this.friendsByMemberId[friendId] = this.friendsByMemberId[friendId].filter(
        (friend) => friend.id !== actorId
      );
    }
    this.emit({
      type: 'contacts.updated',
      reason: 'friend_removed',
      affectedUserIds: [actorId, friendId],
    });
  }

  async respondGroupInvitation(
    invitationId: string,
    accept: boolean
  ): Promise<ChatGroup | null> {
    const inv = this.groupInvitations.find((i) => i.id === invitationId);
    this.groupInvitations = this.groupInvitations.filter(
      (i) => i.id !== invitationId
    );
    if (!accept || !inv) {
      return null;
    }
    const group = await this.createGroup({
      name: inv.groupName,
      topic: inv.groupTopic,
      agentIds: inv.groupMembers
        .filter((m) => m.kind === 'agent')
        .map((m) => m.id),
      extraMembers: inv.groupMembers.filter((m) => m.kind === 'human'),
    });
    return group;
  }

  async listKnowledgeFiles(groupId: string): Promise<KnowledgeFile[]> {
    return (this.knowledgeByGroup[groupId] ?? []).map((f) => ({ ...f }));
  }

  async addKnowledgeFile(
    groupId: string,
    input: AddKnowledgeFileInput
  ): Promise<KnowledgeFile> {
    const file: KnowledgeFile = {
      id: `kb-${++this.idCounter}`,
      groupId,
      name: input.name,
      bytes: input.bytes,
      mimeType: input.mimeType,
      uploadedBy: this.currentUser,
      uploadedAt: new Date().toISOString(),
      url: input.url,
    };
    const existingList = this.knowledgeByGroup[groupId] ?? [];
    const existingIndex = existingList.findIndex(
      (item) => item.name === input.name
    );
    if (existingIndex >= 0) {
      const nextList = [...existingList];
      nextList[existingIndex] = file;
      this.knowledgeByGroup[groupId] = nextList;
    } else {
      this.knowledgeByGroup[groupId] = [file, ...existingList];
    }
    return { ...file };
  }

  async deleteKnowledgeFile(groupId: string, fileId: string): Promise<void> {
    this.knowledgeByGroup[groupId] = (
      this.knowledgeByGroup[groupId] ?? []
    ).filter((f) => f.id !== fileId);
  }

  // ============================================================================
  // Scheduled Jobs
  // ============================================================================

  private resolveScheduleAgentName(
    groupId: string,
    agentId: string
  ): string | undefined {
    const group = this.groups.find((g) => g.id === groupId);
    const inGroup = group?.members.find((m) => m.id === agentId);
    if (inGroup) {
      return inGroup.name;
    }
    return this.availableAgents.find((a) => a.id === agentId)?.name;
  }

  async listGroupSchedules(groupId: string): Promise<readonly ScheduledJob[]> {
    return (this.schedulesByGroup[groupId] ?? []).map((job) => ({ ...job }));
  }

  async createGroupSchedule(
    groupId: string,
    input: CreateScheduledJobInput
  ): Promise<ScheduledJob> {
    const name = input.name.trim();
    const prompt = input.prompt.trim();
    const agentId = input.agentId.trim();
    if (!name) {
      throw new Error('定时任务名称不能为空');
    }
    if (!prompt) {
      throw new Error('定时任务提示词不能为空');
    }
    if (!agentId) {
      throw new Error('请选择执行 Agent');
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const group = this.groups.find((g) => g.id === groupId);
    const agentName = this.resolveScheduleAgentName(groupId, agentId);
    const enabled = input.enabled ?? true;
    const job: ScheduledJob = {
      id: `sched-${++this.idCounter}`,
      workspaceId: group?.workspaceId ?? this.workspaceId,
      groupId,
      name,
      prompt,
      agentId,
      ...(agentName ? { agentName } : {}),
      ownerId: this.currentUser.id,
      scheduleType: input.scheduleType,
      ...(input.cronExpr !== undefined ? { cronExpr: input.cronExpr } : {}),
      ...(input.intervalMinutes !== undefined
        ? { intervalMinutes: input.intervalMinutes }
        : {}),
      ...(input.runAt !== undefined ? { runAt: input.runAt } : {}),
      timezone: input.timezone?.trim() || 'Asia/Shanghai',
      enabled,
      nextRunAt: computeMockNextRunAt(
        input.scheduleType,
        enabled,
        { intervalMinutes: input.intervalMinutes, runAt: input.runAt },
        nowMs
      ),
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const existing = this.schedulesByGroup[groupId] ?? [];
    this.schedulesByGroup[groupId] = [job, ...existing];
    this.emit({ type: 'schedule.updated', groupId, job: { ...job } });
    return { ...job };
  }

  async updateGroupSchedule(
    groupId: string,
    jobId: string,
    patch: UpdateScheduledJobInput
  ): Promise<ScheduledJob> {
    const existing = this.schedulesByGroup[groupId] ?? [];
    const current = existing.find((job) => job.id === jobId);
    if (!current) {
      throw new Error(`Unknown schedule: ${jobId}`);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextAgentId =
      patch.agentId !== undefined
        ? patch.agentId.trim() || current.agentId
        : current.agentId;
    const nextAgentName =
      patch.agentId !== undefined
        ? this.resolveScheduleAgentName(groupId, nextAgentId)
        : current.agentName;
    const nextScheduleType = patch.scheduleType ?? current.scheduleType;
    const nextCronExpr =
      patch.cronExpr !== undefined ? patch.cronExpr : current.cronExpr;
    const nextIntervalMinutes =
      patch.intervalMinutes !== undefined
        ? patch.intervalMinutes
        : current.intervalMinutes;
    const nextRunAtInput =
      patch.runAt !== undefined ? patch.runAt : current.runAt;
    const nextEnabled =
      patch.enabled !== undefined ? patch.enabled : current.enabled;

    const updated: ScheduledJob = {
      ...current,
      name:
        patch.name !== undefined
          ? patch.name.trim() || current.name
          : current.name,
      prompt:
        patch.prompt !== undefined
          ? patch.prompt.trim() || current.prompt
          : current.prompt,
      agentId: nextAgentId,
      ...(nextAgentName !== undefined ? { agentName: nextAgentName } : {}),
      scheduleType: nextScheduleType,
      ...(nextCronExpr !== undefined ? { cronExpr: nextCronExpr } : {}),
      ...(nextIntervalMinutes !== undefined
        ? { intervalMinutes: nextIntervalMinutes }
        : {}),
      ...(nextRunAtInput !== undefined ? { runAt: nextRunAtInput } : {}),
      timezone:
        patch.timezone !== undefined
          ? patch.timezone.trim() || current.timezone
          : current.timezone,
      enabled: nextEnabled,
      nextRunAt: computeMockNextRunAt(
        nextScheduleType,
        nextEnabled,
        { intervalMinutes: nextIntervalMinutes, runAt: nextRunAtInput },
        nowMs
      ),
      updatedAt: nowIso,
    };

    this.schedulesByGroup[groupId] = existing.map((job) =>
      job.id === jobId ? updated : job
    );
    this.emit({ type: 'schedule.updated', groupId, job: { ...updated } });
    return { ...updated };
  }

  async deleteGroupSchedule(groupId: string, jobId: string): Promise<void> {
    const existing = this.schedulesByGroup[groupId] ?? [];
    const existed = existing.some((job) => job.id === jobId);
    if (!existed) {
      return;
    }
    this.schedulesByGroup[groupId] = existing.filter((job) => job.id !== jobId);
    delete this.scheduleRunsByJob[jobId];
    this.emit({ type: 'schedule.deleted', groupId, jobId });
  }

  async runGroupScheduleNow(
    groupId: string,
    jobId: string
  ): Promise<ScheduledJobRun> {
    const existing = this.schedulesByGroup[groupId] ?? [];
    const current = existing.find((job) => job.id === jobId);
    if (!current) {
      throw new Error(`Unknown schedule: ${jobId}`);
    }

    const startedMs = Date.now();
    const durationMs = 120;
    const startedAt = new Date(startedMs).toISOString();
    const finishedAt = new Date(startedMs + durationMs).toISOString();

    const run: ScheduledJobRun = {
      id: `sched-run-${++this.idCounter}`,
      jobId,
      groupId,
      agentId: current.agentId,
      triggerType: 'manual',
      status: 'succeeded',
      startedAt,
      finishedAt,
      durationMs,
    };

    this.scheduleRunsByJob[jobId] = [
      run,
      ...(this.scheduleRunsByJob[jobId] ?? []),
    ];

    const updatedJob: ScheduledJob = {
      ...current,
      lastRunAt: finishedAt,
      lastStatus: 'succeeded',
      lastError: null,
      nextRunAt: computeMockNextRunAt(
        current.scheduleType,
        current.enabled,
        {
          intervalMinutes: current.intervalMinutes,
          runAt: current.runAt,
        },
        startedMs + durationMs
      ),
      updatedAt: finishedAt,
    };

    this.schedulesByGroup[groupId] = existing.map((job) =>
      job.id === jobId ? updatedJob : job
    );
    this.emit({ type: 'schedule.updated', groupId, job: { ...updatedJob } });
    return { ...run };
  }

  async listScheduledJobRuns(
    groupId: string,
    jobId: string
  ): Promise<readonly ScheduledJobRun[]> {
    return (this.scheduleRunsByJob[jobId] ?? [])
      .filter((run) => run.groupId === groupId)
      .map((run) => ({ ...run }));
  }

  // ============================================================================
  // Uploads & Local Daemon
  // ============================================================================

  async uploadFile(file: File): Promise<UploadedFileResult> {
    const id = `upl-${++this.idCounter}`;
    const safeName = encodeURIComponent(file.name || 'file');
    const url =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : `mock://uploads/${id}/${safeName}`;
    return {
      id,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      url,
    };
  }

  async listDaemonStatus(): Promise<DaemonRuntimeStatus[]> {
    return [];
  }

  // ============================================================================
  // Subscriptions & Simulated Streaming
  // ============================================================================

  subscribe(listener: RealtimeEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private replaceAgent(updatedAgent: AgentSender): void {
    this.availableAgents = this.availableAgents.map((agent) =>
      agent.id === updatedAgent.id ? updatedAgent : agent
    );
    this.groups = this.groups.map((group) => ({
      ...group,
      members: group.members.map((member) =>
        member.kind === 'agent' && member.id === updatedAgent.id
          ? { ...updatedAgent }
          : member
      ),
    }));
  }

  private emit(event: RealtimeEvent): void {
    if (
      event.type === 'message.created' ||
      event.type === 'message.delta' ||
      event.type === 'message.part.delta' ||
      event.type === 'message.completed' ||
      event.type === 'message.recalled' ||
      event.type === 'message.reaction'
    ) {
      const groupId =
        event.type === 'message.created' ? event.message.groupId : event.groupId;
      const current = this.messagesByGroup[groupId] ?? [];
      this.messagesByGroup[groupId] = [
        ...applyRealtimeEventToMessages(current, event),
      ];
    } else if (event.type === 'group.read') {
      const readerId = event.readerId ?? this.currentUser.id;
      const current = this.messagesByGroup[event.groupId];
      if (current) {
        const updated = applyReadReceiptToMockMessages(
          current,
          event.readSeq,
          readerId
        );
        if (updated !== current) {
          this.messagesByGroup[event.groupId] = [...updated];
        }
      }
    }

    if (
      event.type !== 'group.read' ||
      !event.readerId ||
      event.readerId === this.currentUser.id
    ) {
      this.groups = [
        ...applyRealtimeEventToGroups(this.groups, event, null),
      ];
    }

    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private scheduleAgentReplies(group: ChatGroup, userMessage: ChatMessage): void {
    const agentsInGroup = group.members.filter(isAgentSender);
    if (agentsInGroup.length === 0) {
      return;
    }

    const mentionedIds = extractMentionedAgentIds(
      userMessage.text,
      group.members
    );
    const targetAgents =
      mentionedIds.length > 0
        ? agentsInGroup.filter((agent) => mentionedIds.includes(agent.id))
        : [
            agentsInGroup.find((a) => a.wakeState !== 'offline') ??
              agentsInGroup[0],
          ];

    let chainDelay = this.thinkingDelayMs;

    for (const agent of targetAgents) {
      const { reasoning, text } = buildAgentResponse(agent, userMessage);
      const reasoningChunks = splitIntoChunks(reasoning, 14);
      const textChunks = splitIntoChunks(text, 16);
      const timers: ReturnType<typeof setTimeout>[] = [];
      let cancelled = false;
      let createdMessageId: string | null = null;

      this.emit({
        type: 'agent.thinking',
        groupId: group.id,
        agentId: agent.id,
        thinking: true,
      });

      const handle: ActiveStreamHandle = {
        cancel: () => {
          if (cancelled) {
            return;
          }
          cancelled = true;
          for (const timer of timers) {
            clearTimeout(timer);
          }
          this.emit({
            type: 'agent.thinking',
            groupId: group.id,
            agentId: agent.id,
            thinking: false,
          });
          if (createdMessageId) {
            this.emit({
              type: 'message.completed',
              groupId: group.id,
              messageId: createdMessageId,
              status: 'cancelled',
            });
          }
        },
      };

      const existingHandles = this.activeStreams.get(group.id) ?? [];
      this.activeStreams.set(group.id, [...existingHandles, handle]);

      const startTimer = setTimeout(() => {
        if (cancelled) {
          return;
        }
        const latestGroup = this.groups.find((g) => g.id === group.id);
        const priorSeq = latestGroup?.lastSeq ?? group.lastSeq;
        if (priorSeq > 0) {
          this.emit({
            type: 'group.read',
            groupId: group.id,
            readSeq: priorSeq,
            readerId: agent.id,
          });
        }
        const seq = priorSeq + 1;
        createdMessageId = `msg-${group.id}-${seq}-${++this.idCounter}`;

        const streamingMessage: ChatMessage = {
          id: createdMessageId,
          groupId: group.id,
          seq,
          opKey: `agent-${createdMessageId}`,
          sender: agent,
          text: '',
          reasoning: '',
          attachments: [],
          replyToSeq: userMessage.seq,
          createdAt: new Date().toISOString(),
          status: 'streaming',
        };

        this.emit({ type: 'message.created', message: streamingMessage });

        const messageId = createdMessageId;
        let offset = this.chunkDelayMs;

        for (const chunk of reasoningChunks) {
          const timer = setTimeout(() => {
            if (cancelled) {
              return;
            }
            this.emit({
              type: 'message.delta',
              groupId: group.id,
              messageId,
              reasoningDelta: chunk,
            });
          }, offset);
          timers.push(timer);
          offset += this.chunkDelayMs;
        }

        for (const chunk of textChunks) {
          const timer = setTimeout(() => {
            if (cancelled) {
              return;
            }
            this.emit({
              type: 'message.delta',
              groupId: group.id,
              messageId,
              textDelta: chunk,
            });
          }, offset);
          timers.push(timer);
          offset += this.chunkDelayMs;
        }

        const completeTimer = setTimeout(() => {
          if (cancelled) {
            return;
          }
          this.emit({
            type: 'agent.thinking',
            groupId: group.id,
            agentId: agent.id,
            thinking: false,
          });
          this.emit({
            type: 'message.completed',
            groupId: group.id,
            messageId,
            status: 'sent',
          });
          const remaining = (this.activeStreams.get(group.id) ?? []).filter(
            (h) => h !== handle
          );
          if (remaining.length === 0) {
            this.activeStreams.delete(group.id);
          } else {
            this.activeStreams.set(group.id, remaining);
          }
        }, offset + this.chunkDelayMs);
        timers.push(completeTimer);
      }, chainDelay);

      timers.push(startTimer);
      chainDelay +=
        (reasoningChunks.length + textChunks.length + 3) * this.chunkDelayMs +
        80;
    }
  }
}
