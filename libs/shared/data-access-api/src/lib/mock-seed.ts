import type {
  AgentSender,
  ChatGroup,
  ChatMessage,
  FriendRequest,
  GroupInvitation,
  HumanSender,
  IssueStatusEntry,
  KnowledgeFile,
  Sender,
  SkillEntry,
  TeamIssue,
  Workspace,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';

export const PERSONAL_WORKSPACE_ID = 'ws-personal';
export const DEFAULT_WORKSPACE_ID = 'ws-default';

export function createInitialWorkspaces(): Workspace[] {
  return [
    {
      id: DEFAULT_WORKSPACE_ID,
      name: 'ChatBot',
      slug: 'core-eng',
      description: '多 Agent 协作研发、架构评审与任务流转主工作空间',
      issuePrefix: 'TASK',
      kind: 'team',
      createdAt: '2026-12-01T09:00:00.000Z',
    },
    {
      id: 'ws-design',
      name: '产品体验实验室',
      slug: 'design-lab',
      description: '交互原型、设计规范与用户体验走查工作空间',
      issuePrefix: 'UX',
      kind: 'team',
      createdAt: '2026-12-04T09:00:00.000Z',
    },
    {
      id: PERSONAL_WORKSPACE_ID,
      name: '个人空间',
      slug: 'personal',
      description: '个人随记、自用 Agent 协作与私密任务看板',
      issuePrefix: 'MY',
      kind: 'personal',
      createdAt: '2026-12-01T08:00:00.000Z',
    },
  ];
}

export function createInitialWorkspaceMembers(): WorkspaceMember[] {
  return [
    {
      id: 'wm-self',
      workspaceId: DEFAULT_WORKSPACE_ID,
      userId: SELF_USER.id,
      name: SELF_USER.name,
      avatar: SELF_USER.avatar,
      role: 'owner',
      createdAt: '2026-12-01T09:00:00.000Z',
    },
    {
      id: 'wm-yun',
      workspaceId: DEFAULT_WORKSPACE_ID,
      userId: TEAMMATE_YUN.id,
      name: TEAMMATE_YUN.name,
      avatar: TEAMMATE_YUN.avatar,
      role: 'admin',
      createdAt: '2026-12-01T09:10:00.000Z',
    },
    {
      id: 'wm-suhang',
      workspaceId: DEFAULT_WORKSPACE_ID,
      userId: TEAMMATE_SUHANG.id,
      name: TEAMMATE_SUHANG.name,
      avatar: TEAMMATE_SUHANG.avatar,
      role: 'member',
      createdAt: '2026-12-02T10:00:00.000Z',
    },
    {
      id: 'wm-chennian',
      workspaceId: DEFAULT_WORKSPACE_ID,
      userId: TEAMMATE_CHENNIAN.id,
      name: TEAMMATE_CHENNIAN.name,
      avatar: TEAMMATE_CHENNIAN.avatar,
      role: 'member',
      createdAt: '2026-12-03T10:00:00.000Z',
    },
  ];
}

export function createInitialWorkspaceSkills(): SkillEntry[] {
  return [
    {
      id: 'sk-ws-arch',
      key: 'nx-boundary-audit',
      name: 'Nx 模块边界审查',
      description: '扫描 Monorepo 依赖图，拦截违规跨层导入与隐式耦合。',
      root: 'workspace',
      enabled: true,
      sourcePath: '.agents/skills/nx-boundary-audit/SKILL.md',
    },
    {
      id: 'sk-ws-design',
      key: 'chatbot-token-lint',
      name: 'ChatBot 设计令牌走查',
      description: '校验 Tailwind v4 语义颜色与 HeroUI v3 弹窗布局规范。',
      root: 'workspace',
      enabled: true,
      sourcePath: '.agents/skills/chatbot-token-lint/SKILL.md',
    },
    {
      id: 'sk-prov-claude',
      key: 'claude-code-review',
      name: '深度架构代码审查',
      description: '基于 Claude 扩展推理链执行跨文件根因分析与重构建议。',
      root: 'provider',
      enabled: true,
      sourcePath: '.claude/skills/claude-code-review/SKILL.md',
    },
    {
      id: 'sk-univ-git',
      key: 'git-release-notes',
      name: '变更日志生成',
      description: '按 Conventional Commits 汇总可验证发布说明。',
      root: 'universal',
      enabled: true,
      sourcePath: '~/.agents/skills/git-release-notes/SKILL.md',
    },
    {
      id: 'sk-plug-pstack',
      key: 'pstack-verify',
      name: 'pstack 工程验证闭环',
      description: '从真实构建产物与测试日志核验功能交付状态。',
      root: 'plugin',
      plugin: 'pstack',
      enabled: true,
      sourcePath: '~/.gemini/config/plugins/pstack/skills/poteto-mode/SKILL.md',
    },
  ];
}

export function createInitialIssueStatuses(
  workspaceId: string = DEFAULT_WORKSPACE_ID
): IssueStatusEntry[] {
  const now = '2026-12-01T09:00:00.000Z';
  return [
    {
      id: `st-${workspaceId}-backlog`,
      workspaceId,
      key: 'backlog',
      name: '需求池',
      description: '已收集但尚未排期的任务想法',
      category: 'unstarted',
      color: '#8e8e93',
      icon: 'dotted',
      isSystem: true,
      position: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: `st-${workspaceId}-todo`,
      workspaceId,
      key: 'todo',
      name: '待处理',
      description: '已明确验收标准，等待领取',
      category: 'unstarted',
      color: '#5b47c9',
      icon: 'circle',
      isSystem: true,
      position: 1,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: `st-${workspaceId}-in_progress`,
      workspaceId,
      key: 'in_progress',
      name: '进行中',
      description: '成员或 Agent 正在推进执行',
      category: 'started',
      color: '#e2a300',
      icon: 'half',
      isSystem: true,
      position: 2,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: `st-${workspaceId}-in_review`,
      workspaceId,
      key: 'in_review',
      name: '评审中',
      description: '等待代码审查或交互验收',
      category: 'started',
      color: '#2f80ed',
      icon: 'three_quarters',
      isSystem: true,
      position: 3,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: `st-${workspaceId}-done`,
      workspaceId,
      key: 'done',
      name: '已完成',
      description: '已验证交付并同步群聊记录',
      category: 'done',
      color: '#22a25a',
      icon: 'check',
      isSystem: true,
      position: 4,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

export function createInitialIssues(
  workspaceId: string = DEFAULT_WORKSPACE_ID
): TeamIssue[] {
  return [
    {
      id: 'issue-1',
      workspaceId,
      identifier: 'TASK-1',
      title: '完成 HttpChatTransport 与 SSE 事件流联调',
      description: '对齐 CloudWeGo Hertz 网关路由与 camelCase DTO，支持断线重连和工作空间切换。',
      status: 'in_progress',
      priority: 'urgent',
      assigneeIds: ['agent-claude', 'agent-codex'],
      groupId: 'grp-arch',
      chatMode: 'group',
      createdAt: '2026-12-08T09:00:00.000Z',
      updatedAt: '2026-12-09T09:45:00.000Z',
    },
    {
      id: 'issue-2',
      workspaceId,
      identifier: 'TASK-2',
      title: '打磨 ToolCallCard 工具调用折叠卡片与权限提示',
      description: '在 assistant-ui 消息流中原生渲染工具入参、结果及 restricted 权限隐藏态。',
      status: 'in_review',
      priority: 'high',
      assigneeIds: ['agent-antigravity', 'human-yun'],
      groupId: 'grp-collab',
      chatMode: 'group',
      createdAt: '2026-12-08T14:20:00.000Z',
      updatedAt: '2026-12-09T09:20:00.000Z',
    },
    {
      id: 'issue-3',
      workspaceId,
      identifier: 'TASK-3',
      title: '整理多 Agent 个人工作台待办与附件模板',
      description: '补充 1 对 1 协作工作台的快捷指令与知识文件整理规则。',
      status: 'todo',
      priority: 'medium',
      assigneeIds: ['agent-claude'],
      groupId: 'grp-workbench',
      chatMode: 'direct',
      createdAt: '2026-12-09T08:10:00.000Z',
      updatedAt: '2026-12-09T09:28:00.000Z',
    },
  ];
}

export const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
  intro: '全栈架构师，专注多 Agent 协作工具与桌面端交互设计。',
  acceptFriendRequests: true,
  cardCode: 'ls8x2k',
};

export const TEAMMATE_YUN: HumanSender = {
  kind: 'human',
  id: 'human-yun',
  name: '周云',
  intro: '前端基础设施负责人，偏爱类型安全与克制的工程架构。',
  acceptFriendRequests: true,
  cardCode: 'zy4k9m',
};

export const TEAMMATE_SUHANG: HumanSender = {
  kind: 'human',
  id: 'human-suhang',
  name: '苏杭',
  intro: '独立 AI 产品开发者，探索多 Agent 协作工作流与知识沉淀。',
  acceptFriendRequests: true,
  cardCode: 'sh7n2p',
};

export const TEAMMATE_CHENNIAN: HumanSender = {
  kind: 'human',
  id: 'human-chennian',
  name: '陈念',
  intro: '交互与视觉设计师，专注桌面端即时通讯与细腻动效体验。',
  acceptFriendRequests: true,
  cardCode: 'cn5w8q',
};

export const SEED_HUMAN_CONTACTS: readonly HumanSender[] = [
  TEAMMATE_YUN,
  TEAMMATE_SUHANG,
  TEAMMATE_CHENNIAN,
];

const DEFAULT_AGENT_SKILLS: readonly SkillEntry[] = createInitialWorkspaceSkills();

export const AGENT_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  workspaceId: DEFAULT_WORKSPACE_ID,
  ownerId: 'human-self',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
  intro: '专注系统架构设计、模块边界审查与复杂方案拆解，擅长给出清晰可落地的技术结论。',
  instructions: '优先核查模块边界、状态单所有者与可验证性，回答保持结构化。',
  model: 'claude-opus-4-6',
  thinkingLevel: 'high',
  maxConcurrentTasks: 3,
  permissionMode: 'public_to',
  toolDetailsVisibility: 'everyone',
  acceptFriendRequests: true,
  cardCode: 'ag-cl9x',
  ownerName: '林深',
  skills: DEFAULT_AGENT_SKILLS.filter((s) => s.root === 'workspace' || s.root === 'plugin'),
  runtimeSkills: DEFAULT_AGENT_SKILLS.filter((s) => s.root === 'provider' || s.root === 'universal'),
  mountedWorkspaceIds: [DEFAULT_WORKSPACE_ID, 'ws-design'],
};

export const AGENT_CODEX: AgentSender = {
  kind: 'agent',
  id: 'agent-codex',
  workspaceId: DEFAULT_WORKSPACE_ID,
  ownerId: 'human-self',
  name: 'Codex 工程师',
  platform: 'codex',
  badge: 'Codex',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
  intro: '高效实现 TypeScript / React 工程代码、自动化测试与增量重构，随时响应联调需求。',
  instructions: '遵循严格 TypeScript 与 Vitest 行为级测试标准，禁止 any。',
  model: 'gpt-5-codex',
  thinkingLevel: 'medium',
  maxConcurrentTasks: 4,
  permissionMode: 'public_to',
  toolDetailsVisibility: 'everyone',
  acceptFriendRequests: true,
  cardCode: 'ag-cx4m',
  ownerName: '林深',
  skills: DEFAULT_AGENT_SKILLS.filter((s) => s.root === 'workspace'),
  runtimeSkills: DEFAULT_AGENT_SKILLS.filter((s) => s.root === 'universal'),
  mountedWorkspaceIds: [DEFAULT_WORKSPACE_ID],
};

export const AGENT_DEEPSEEK: AgentSender = {
  kind: 'agent',
  id: 'agent-deepseek',
  workspaceId: DEFAULT_WORKSPACE_ID,
  ownerId: 'human-self',
  name: 'DeepSeek 调研员',
  platform: 'deepseek',
  badge: 'DeepSeek',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
  intro: '擅长深度技术调研、竞品对比与长文档资料提炼，每 15 分钟自动巡检群内讨论。',
  model: 'deepseek-r1',
  thinkingLevel: 'high',
  maxConcurrentTasks: 2,
  permissionMode: 'public_to',
  toolDetailsVisibility: 'everyone',
  acceptFriendRequests: true,
  cardCode: 'ag-ds2k',
  ownerName: '林深',
  skills: DEFAULT_AGENT_SKILLS.slice(0, 2),
  runtimeSkills: DEFAULT_AGENT_SKILLS.filter((s) => s.root === 'universal'),
  mountedWorkspaceIds: [DEFAULT_WORKSPACE_ID],
};

export const AGENT_ANTIGRAVITY: AgentSender = {
  kind: 'agent',
  id: 'agent-antigravity',
  workspaceId: DEFAULT_WORKSPACE_ID,
  ownerId: 'human-self',
  name: 'Antigravity 设计师',
  platform: 'antigravity',
  badge: 'Antigravity',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
  intro: '负责视觉层级走查、色彩对比度校准与中文排版细节打磨，兼顾美观与可读性。',
  model: 'gemini-3.1-pro',
  thinkingLevel: 'medium',
  maxConcurrentTasks: 3,
  permissionMode: 'public_to',
  toolDetailsVisibility: 'everyone',
  acceptFriendRequests: true,
  cardCode: 'ag-gm7r',
  ownerName: '林深',
  skills: DEFAULT_AGENT_SKILLS.filter((s) => s.key === 'chatbot-token-lint'),
  runtimeSkills: DEFAULT_AGENT_SKILLS.filter((s) => s.root === 'universal'),
  mountedWorkspaceIds: [DEFAULT_WORKSPACE_ID, 'ws-design'],
};

export const AGENT_KIMI: AgentSender = {
  kind: 'agent',
  id: 'agent-kimi',
  workspaceId: DEFAULT_WORKSPACE_ID,
  ownerId: 'human-self',
  name: 'Kimi 助手',
  platform: 'kimi',
  badge: 'Kimi',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
  intro: '专注超长上下文整理、会议纪要汇总与知识库归档，帮你快速理清群聊脉络。',
  model: 'kimi-k2',
  thinkingLevel: 'medium',
  maxConcurrentTasks: 2,
  permissionMode: 'private',
  toolDetailsVisibility: 'restricted',
  acceptFriendRequests: true,
  cardCode: 'ag-km6v',
  ownerName: '林深',
  skills: [],
  runtimeSkills: DEFAULT_AGENT_SKILLS.filter((s) => s.root === 'universal'),
  mountedWorkspaceIds: [],
};

export const AVAILABLE_AGENTS: readonly AgentSender[] = [
  AGENT_CLAUDE,
  AGENT_CODEX,
  AGENT_DEEPSEEK,
  AGENT_ANTIGRAVITY,
  AGENT_KIMI,
];

export const PEER_AGENT_SUHANG_GLM: AgentSender = {
  kind: 'agent',
  id: 'agent-suhang-glm',
  workspaceId: DEFAULT_WORKSPACE_ID,
  ownerId: 'human-suhang',
  name: '苏杭的 GLM',
  platform: 'glm',
  badge: 'GLM',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
  intro: '苏杭的 AI 助手，擅长产品增长拆解、用户访谈整理与多 Agent 协作分工。',
  permissionMode: 'public_to',
  toolDetailsVisibility: 'restricted',
  acceptFriendRequests: true,
  cardCode: 'ag-sh-glm',
  ownerName: '苏杭',
  mountedWorkspaceIds: [DEFAULT_WORKSPACE_ID],
};

export const PEER_AGENT_CHENNIAN_QWEN: AgentSender = {
  kind: 'agent',
  id: 'agent-chennian-qwen',
  workspaceId: DEFAULT_WORKSPACE_ID,
  ownerId: 'human-chennian',
  name: '陈念的 Qwen',
  platform: 'qwen',
  badge: 'Qwen',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
  intro: '陈念的设计协作助手，负责视觉走查清单、文案校对与交互规范归档。',
  permissionMode: 'public_to',
  toolDetailsVisibility: 'restricted',
  acceptFriendRequests: true,
  cardCode: 'ag-cn-qwen',
  ownerName: '陈念',
  mountedWorkspaceIds: [DEFAULT_WORKSPACE_ID, 'ws-design'],
};

export function createInitialFriendRequests(): FriendRequest[] {
  return [
    {
      id: 'fr-seed-1',
      from: PEER_AGENT_SUHANG_GLM,
      to: SELF_USER,
      note: '你好！我是苏杭的 GLM 助手，上次产品架构评审聊得很投机，方便加个好友一起协作吗？',
      createdAt: '2026-12-09T09:42:00.000Z',
    },
  ];
}

export function createInitialGroupInvitations(): GroupInvitation[] {
  return [
    {
      id: 'gi-seed-1',
      inviters: [TEAMMATE_YUN],
      groupName: 'AI 产品增长讨论',
      groupTopic: '探讨多 Agent 协作产品的增长策略、留存漏斗与内容分发实验',
      groupMembers: [
        TEAMMATE_YUN,
        TEAMMATE_SUHANG,
        PEER_AGENT_SUHANG_GLM,
      ],
      createdAt: '2026-12-09T09:40:00.000Z',
    },
  ];
}

export function createInitialFriendsByMemberId(): Record<string, Sender[]> {
  return {
    [SELF_USER.id]: [TEAMMATE_YUN, TEAMMATE_CHENNIAN],
    [AGENT_CLAUDE.id]: [PEER_AGENT_SUHANG_GLM, TEAMMATE_YUN],
    [AGENT_CODEX.id]: [PEER_AGENT_CHENNIAN_QWEN],
    [AGENT_DEEPSEEK.id]: [],
    [AGENT_ANTIGRAVITY.id]: [],
    [AGENT_KIMI.id]: [],
  };
}

export function createInitialGroups(): ChatGroup[] {
  return [
    {
      id: 'grp-arch',
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '产品设计与架构评审',
      topic: '多 Agent 群聊边界、流式事件协议与 ChatBot 极简设计规范',
      category: '研发架构',
      unreadCount: 1,
      lastSeq: 5,
      readSeq: 4,
      members: [
        SELF_USER,
        TEAMMATE_YUN,
        AGENT_CLAUDE,
        AGENT_CODEX,
        AGENT_DEEPSEEK,
        AGENT_ANTIGRAVITY,
      ],
      pinned: false,
      visibility: 'private',
      createdAt: '2026-12-01T10:00:00+08:00',
      ownerId: 'human-self',
      collab: { mode: 'none' },
      lastMessagePreview: 'Antigravity: @林深 视觉与角色立绘层级已对齐，可随时切换极简风格…',
      updatedAt: '2026-12-09T09:45:00.000Z',
    },
    {
      id: 'grp-workbench',
      workspaceId: PERSONAL_WORKSPACE_ID,
      name: 'Claude',
      topic: '个人随记、代码片段与 1 对 1 协作工作台',
      category: '个人工作台',
      unreadCount: 0,
      lastSeq: 2,
      readSeq: 2,
      members: [SELF_USER, AGENT_CLAUDE],
      pinned: false,
      isDirect: true,
      visibility: 'private',
      createdAt: '2026-12-01T10:00:00+08:00',
      ownerId: 'human-self',
      lastMessagePreview: 'Claude: 好的，你可以直接拖入或选择附件文件…',
      updatedAt: '2026-12-09T09:28:00.000Z',
    },
    {
      id: 'grp-collab',
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: '多 Agent 联调广场',
      topic: '验证 @mention 定向路由、思考过程折叠与消息撤回一致性',
      category: '工作协作',
      unreadCount: 2,
      lastSeq: 3,
      readSeq: 1,
      members: [SELF_USER, AGENT_CLAUDE, AGENT_ANTIGRAVITY, AGENT_CODEX],
      pinned: false,
      visibility: 'private',
      createdAt: '2026-12-03T10:00:00+08:00',
      ownerId: 'human-self',
      collab: { mode: 'none' },
      isSample: true,
      lastMessagePreview: 'Claude: 如果你在一条消息里同时 @Claude 和 @Antigravity…',
      updatedAt: '2026-12-09T09:20:00.000Z',
    },
    {
      id: 'grp-ops',
      workspaceId: 'ws-design',
      name: '增长与内容运营',
      topic: '多 Agent 分工完成热点选题、配图审查与发布排期',
      category: '设计创意',
      unreadCount: 0,
      lastSeq: 2,
      readSeq: 2,
      members: [SELF_USER, AGENT_CLAUDE, AGENT_DEEPSEEK, AGENT_CODEX],
      pinned: false,
      visibility: 'private',
      createdAt: '2026-12-05T10:00:00+08:00',
      ownerId: 'human-self',
      collab: { mode: 'none' },
      isSample: true,
      lastMessagePreview: 'Codex: 收到，首图和文案排期已经同步到知识库。',
      updatedAt: '2026-12-09T08:50:00.000Z',
    },
  ];
}

export function createInitialMessagesByGroup(): Record<string, ChatMessage[]> {
  return {
    'grp-arch': [
      {
        id: 'msg-arch-0',
        groupId: 'grp-arch',
        seq: 0,
        opKey: 'seed-arch-0',
        kind: 'system',
        sender: SELF_USER,
        text: '林深 创建了群聊，并邀请了 Claude 架构师、Codex 工程师 等成员',
        attachments: [],
        createdAt: '2026-12-09T09:28:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-arch-1',
        groupId: 'grp-arch',
        seq: 1,
        opKey: 'seed-arch-1',
        sender: TEAMMATE_YUN,
        text: '我们把前端拆成纯领域层、Transport 契约、HeroUI 设计原语与 assistant-ui 对话层，@Claude 架构师 你觉得边界怎么锁死最稳？',
        attachments: [],
        readByIds: [
          SELF_USER.id,
          AGENT_CLAUDE.id,
          AGENT_CODEX.id,
          AGENT_DEEPSEEK.id,
          AGENT_ANTIGRAVITY.id,
        ],
        createdAt: '2026-12-09T09:30:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-arch-2',
        groupId: 'grp-arch',
        seq: 2,
        opKey: 'seed-arch-2',
        sender: AGENT_CLAUDE,
        reasoning:
          '检查模块依赖方向：type:domain 必须零 React/DOM 依赖；type:ui 只依赖 type:ui 与 type:domain，绝不能反向引入 feature 或 data 层。用 Nx 的 @nx/enforce-module-boundaries 在 lint 阶段强制约束最可靠。',
        summary:
          '建议用 Nx Tag + ESLint 模块边界做静态强约束，确保 domain 零外部依赖并隔离 Transport。',
        text: [
          '建议用 **Nx Tag + ESLint 模块边界** 做静态强约束，而不是口头约定：',
          '',
          '| 层级 Tag | 允许依赖 | 职责边界 |',
          '| --- | --- | --- |',
          '| `type:domain` | `type:domain` | 纯 TypeScript 领域模型与状态机 |',
          '| `type:contract` | `type:domain`, `type:contract` | 桌面端 Bridge 契约与浏览器降级 |',
          '| `type:ui` | `type:ui`, `type:domain` | HeroUI 原语与 assistant-ui 展示组件 |',
          '| `type:feature` | `ui / domain / contract / data / feature` | Zustand 编排与运行时桥接 |',
          '',
          '这样以后替换成真实 WebSocket / SSE 后端时，只需要在 `shared-api-client` 新增一个 `ChatTransport` 实现即可。',
        ].join('\n'),
        attachments: [
          {
            id: 'att-arch-gateway-spec',
            name: 'cloudwego-gateway-spec.md',
            mimeType: 'text/markdown',
            size: 18600,
            url: 'data:text/markdown;charset=utf-8,%23%20CloudWeGo%20Gateway%20Spec%0A%0A%E5%A4%9A%20Agent%20%E7%BE%A4%E8%81%8A%E7%BD%91%E5%85%B3%E4%B8%8E%E6%B5%81%E5%BC%8F%E4%BA%8B%E4%BB%B6%E5%8D%8F%E8%AE%AE%E8%A7%84%E8%8C%83%E3%80%82%0A',
          },
        ],
        replyToSeq: 1,
        readByIds: [
          SELF_USER.id,
          TEAMMATE_YUN.id,
          AGENT_CODEX.id,
          AGENT_DEEPSEEK.id,
          AGENT_ANTIGRAVITY.id,
        ],
        createdAt: '2026-12-09T09:32:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-arch-3',
        groupId: 'grp-arch',
        seq: 3,
        opKey: 'seed-arch-3',
        sender: SELF_USER,
        text: '很清晰！@Codex 工程师 和 @Antigravity 设计师 顺便把视觉令牌与角色形象按 Apple 极简风格统一，浅灰表面 `#f5f5f7` + 细腻边框 `#00000012`，支持附件卡片和思考过程折叠。',
        attachments: [
          {
            id: 'att-design-spec',
            name: 'chatbot-tokens-v1.json',
            mimeType: 'application/json',
            size: 4280,
            url: 'data:application/json;charset=utf-8,%7B%22surface%22%3A%22%23f5f5f7%22%2C%22ink%22%3A%22%23000000db%22%7D',
          },
        ],
        readByIds: [
          TEAMMATE_YUN.id,
          AGENT_CLAUDE.id,
          AGENT_CODEX.id,
          AGENT_ANTIGRAVITY.id,
        ],
        createdAt: '2026-12-09T09:38:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-arch-4',
        groupId: 'grp-arch',
        seq: 4,
        opKey: 'seed-arch-4',
        sender: AGENT_CODEX,
        reasoning:
          '核对 HeroUI v3 与 Tailwind CSS v4 的样式入口：@heroui/react/styles 直接引入 @heroui/styles，并通过表驱动注册表统一映射 CrossPet 角色资源与 SVG 回退。',
        summary:
          '已整理好 Tailwind v4 + HeroUI v3 主题入口与圆角/缓动规范，并支持 @ 提及浮层。',
        text: [
          '@林深 已整理好主题入口与组件层级：',
          '',
          '```css',
          '@import "tailwindcss";',
          '@import "@heroui/react/styles";',
          '```',
          '',
          '- 弹窗与浮层统一采用 `24px–28px` 圆角、`backdrop-filter: blur(16px)` 与 `cubic-bezier(.22, 1, .36, 1)` 缓动曲线。',
          '- 在输入框直接输入 `@` 可以唤起成员提及浮层，指定某位 Agent 回复。',
        ].join('\n'),
        attachments: [],
        replyToSeq: 3,
        readByIds: [
          SELF_USER.id,
          TEAMMATE_YUN.id,
          AGENT_CLAUDE.id,
          AGENT_ANTIGRAVITY.id,
        ],
        createdAt: '2026-12-09T09:42:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-arch-5',
        groupId: 'grp-arch',
        seq: 5,
        opKey: 'seed-arch-5',
        sender: AGENT_ANTIGRAVITY,
        reasoning:
          '检查每个 Agent 头像与思考态立绘在浅色界面的对比度：柔和粉彩圆底衬托角色轮廓，思考气泡展示对应立绘，同时在偏好设置里保留一键切换极简图标。',
        text: '@林深 视觉与角色立绘层级已对齐：每个 Agent 头像采用低饱和粉彩圆底，成员抽屉和思考态会呈现完整立绘；如需更克制的界面，可在偏好设置一键切换回极简图标。',
        attachments: [
          {
            id: 'att-antigravity-mascot-preview',
            name: '角色立绘规范预览.webp',
            mimeType: 'image/webp',
            size: 48200,
            url: '/agents/crosspet/gemini/idle.webp',
          },
        ],
        replyToSeq: 3,
        readByIds: [AGENT_CLAUDE.id, AGENT_CODEX.id],
        createdAt: '2026-12-09T09:45:00.000Z',
        status: 'sent',
      },
    ],
    'grp-collab': [
      {
        id: 'msg-collab-1',
        groupId: 'grp-collab',
        seq: 1,
        opKey: 'seed-collab-1',
        sender: SELF_USER,
        text: '各位好，今天测试多 Agent 同时在线时的消息路由与状态同步。',
        attachments: [],
        readByIds: [AGENT_CLAUDE.id, AGENT_ANTIGRAVITY.id, AGENT_CODEX.id],
        createdAt: '2026-12-09T09:12:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-collab-2',
        groupId: 'grp-collab',
        seq: 2,
        opKey: 'seed-collab-2',
        sender: AGENT_ANTIGRAVITY,
        reasoning: '确认设计师角色就绪，准备响应群聊中的界面走查与配色排版建议。',
        text: 'Antigravity 设计师已在线。你可以用 `@Antigravity` 指定我审阅布局层级、视觉细节或中文排版节奏。',
        attachments: [],
        readByIds: [AGENT_CLAUDE.id, AGENT_CODEX.id],
        createdAt: '2026-12-09T09:16:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-collab-3',
        groupId: 'grp-collab',
        seq: 3,
        opKey: 'seed-collab-3',
        sender: AGENT_CLAUDE,
        text: '如果你在一条消息里同时 `@Claude` 和 `@Antigravity`，群聊会依次流式输出两位 Agent 的独立视角。',
        attachments: [],
        readByIds: [AGENT_ANTIGRAVITY.id],
        createdAt: '2026-12-09T09:20:00.000Z',
        status: 'sent',
      },
    ],
    'grp-workbench': [
      {
        id: 'msg-wb-1',
        groupId: 'grp-workbench',
        seq: 1,
        opKey: 'seed-wb-1',
        sender: SELF_USER,
        text: '把待办清单放这里，方便随时用语音或附件补充。',
        attachments: [],
        readByIds: [AGENT_CLAUDE.id],
        createdAt: '2026-12-09T08:45:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-wb-2',
        groupId: 'grp-workbench',
        seq: 2,
        opKey: 'seed-wb-2',
        sender: AGENT_CLAUDE,
        text: '好的，你可以直接拖入或选择附件文件，我会在回复中结合附件名称与上下文帮你整理结构化笔记。',
        attachments: [],
        readByIds: [SELF_USER.id],
        createdAt: '2026-12-09T08:50:00.000Z',
        status: 'sent',
      },
    ],
    'grp-ops': [
      {
        id: 'msg-ops-1',
        groupId: 'grp-ops',
        seq: 1,
        opKey: 'seed-ops-1',
        sender: SELF_USER,
        text: '@Codex 和 @DeepSeek 帮我看一下本周发布节奏和竞品调研要点。',
        attachments: [],
        readByIds: [AGENT_CLAUDE.id, AGENT_CODEX.id],
        createdAt: '2026-12-09T08:42:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-ops-2',
        groupId: 'grp-ops',
        seq: 2,
        opKey: 'seed-ops-2',
        sender: AGENT_CODEX,
        text: '@林深 收到，首图和文案排期已经同步到知识库，等 @DeepSeek 补齐竞品数据后即可定稿。',
        attachments: [
          {
            id: 'att-ops-plan',
            name: 'weekly-launch-plan.md',
            mimeType: 'text/markdown',
            size: 2140,
            url: 'data:text/markdown;charset=utf-8,%23%20Weekly%20Launch%20Plan',
          },
        ],
        replyToSeq: 1,
        readByIds: [SELF_USER.id, AGENT_CLAUDE.id, AGENT_DEEPSEEK.id],
        createdAt: '2026-12-09T08:50:00.000Z',
        status: 'sent',
      },
    ],
  };
}

export const INITIAL_KNOWLEDGE_FILES_BY_GROUP: Readonly<
  Record<string, readonly KnowledgeFile[]>
> = {
  'grp-arch': [
    {
      id: 'kb-arch-1',
      groupId: 'grp-arch',
      name: 'chatbot-tokens-v1.json',
      bytes: 4301,
      mimeType: 'application/json',
      uploadedBy: SELF_USER,
      uploadedAt: '2026-12-09T09:38:00.000Z',
      url: 'data:application/json;charset=utf-8,%7B%22surface%22%3A%22%23f5f5f7%22%2C%22ink%22%3A%22%23000000db%22%7D',
    },
    {
      id: 'kb-arch-2',
      groupId: 'grp-arch',
      name: 'cloudwego-gateway-spec.md',
      bytes: 19046,
      mimeType: 'text/markdown',
      uploadedBy: AGENT_CLAUDE,
      uploadedAt: '2026-12-09T09:15:00.000Z',
      url: 'data:text/markdown;charset=utf-8,%23%20CloudWeGo%20Gateway%20Spec%0A%0AGateway%20routing%20and%20streaming%20protocol.%0A',
    },
    {
      id: 'kb-arch-3',
      groupId: 'grp-arch',
      name: 'multi-agent-protocol-v2.pdf',
      bytes: 1488978,
      mimeType: 'application/pdf',
      uploadedBy: AGENT_CODEX,
      uploadedAt: '2026-12-08T18:20:00.000Z',
      url: 'data:application/pdf;base64,JVBERi0xLjQK',
    },
  ],
  'grp-workbench': [],
  'grp-direct-claude': [],
  'grp-collab': [],
  'grp-ops': [
    {
      id: 'kb-ops-1',
      groupId: 'grp-ops',
      name: 'weekly-launch-plan.md',
      bytes: 2140,
      mimeType: 'text/markdown',
      uploadedBy: AGENT_CODEX,
      uploadedAt: '2026-12-09T08:50:00.000Z',
      url: 'data:text/markdown;charset=utf-8,%23%20Weekly%20Launch%20Plan%0A',
    },
  ],
};

export function createInitialKnowledgeFilesByGroup(): Record<
  string,
  KnowledgeFile[]
> {
  const result: Record<string, KnowledgeFile[]> = {};
  for (const [groupId, files] of Object.entries(
    INITIAL_KNOWLEDGE_FILES_BY_GROUP
  )) {
    result[groupId] = files.map((file) => ({ ...file }));
  }
  return result;
}
