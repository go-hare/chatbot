import {
  applyRealtimeEventToGroups,
  applyRealtimeEventToMessages,
  extractMentionedAgentIds,
  isAgentSender,
  wakeStateForMode,
  type AgentSender,
  type ChatGroup,
  type ChatMessage,
  type CreateGroupInput,
  type HumanSender,
  type PairingCode,
  type RealtimeEvent,
  type SendMessageInput,
  type Sender,
  type WakeMode,
} from '@chatbot/shared-util-domain';
import type { ChatTransport, RealtimeEventListener } from './chat-transport';
import {
  AVAILABLE_AGENTS,
  createInitialGroups,
  createInitialMessagesByGroup,
  SELF_USER,
} from './mock-seed';

export interface MockChatTransportOptions {
  readonly chunkDelayMs?: number;
  readonly thinkingDelayMs?: number;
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

    case 'agent-gemini':
      return {
        reasoning: `逐项核对视觉层级、色彩对比度与交互反馈的一致性。`,
        text: [
          `设计走查结论${replyHint}：`,
          '',
          '- **角色识别**：不同 Agent 采用独立粉彩底色与思考态立绘，一眼区分发言身份。',
          '- **风格切换**：支持在偏好设置中无缝切换 CrossPet 立绘与极简图标风格。',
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
  private groups: ChatGroup[];
  private availableAgents: AgentSender[];
  private messagesByGroup: Record<string, ChatMessage[]>;
  private idCounter = 100;

  constructor(options: MockChatTransportOptions = {}) {
    this.chunkDelayMs = options.chunkDelayMs ?? 24;
    this.thinkingDelayMs = options.thinkingDelayMs ?? 260;
    this.groups = createInitialGroups();
    this.availableAgents = AVAILABLE_AGENTS.map((agent) => ({ ...agent }));
    this.messagesByGroup = createInitialMessagesByGroup();
  }

  async getCurrentUser(): Promise<HumanSender> {
    return { ...SELF_USER };
  }

  async listGroups(): Promise<ChatGroup[]> {
    return this.groups.map((group) => ({
      ...group,
      members: [...group.members],
    }));
  }

  async listAvailableAgents(): Promise<AgentSender[]> {
    return this.availableAgents.map((agent) => ({ ...agent }));
  }

  async listMessages(groupId: string): Promise<ChatMessage[]> {
    return (this.messagesByGroup[groupId] ?? []).map((message) => ({
      ...message,
      attachments: [...message.attachments],
    }));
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
      sender: SELF_USER,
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

  async markGroupRead(groupId: string, readSeq: number): Promise<void> {
    this.emit({ type: 'group.read', groupId, readSeq });
  }

  async createGroup(input: CreateGroupInput): Promise<ChatGroup> {
    const id = `grp-${++this.idCounter}`;
    const now = new Date().toISOString();

    if (input.directPeer) {
      const peer = input.directPeer;
      const isSelfPeer = peer.kind === 'human' && (peer.id === SELF_USER.id || Boolean(peer.isSelf));
      const members: Sender[] = isSelfPeer ? [SELF_USER] : [SELF_USER, peer];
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
        ownerId: SELF_USER.id,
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
          (member.id === SELF_USER.id || Boolean(member.isSelf))
        )
    );
    const selectedAgents = this.availableAgents.filter((agent) =>
      input.agentIds.includes(agent.id)
    );

    const memberMap = new Map<string, Sender>([[SELF_USER.id, SELF_USER]]);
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
      members.find((member) => member.id !== SELF_USER.id) ??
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
      ownerId: SELF_USER.id,
      collab: { mode: 'none' },
      lastMessagePreview: `${previewAuthor}: ${welcomeMessage.text}`,
      updatedAt: now,
    };

    this.groups = [group, ...this.groups];
    this.messagesByGroup[id] = [welcomeMessage];
    return { ...group, members: [...group.members] };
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

    this.availableAgents = this.availableAgents.map((agent) =>
      agent.id === agentId ? updatedAgent : agent
    );

    this.groups = this.groups.map((group) => ({
      ...group,
      members: group.members.map((member) =>
        member.kind === 'agent' && member.id === agentId
          ? { ...member, wakeMode: mode, wakeState: nextWakeState }
          : member
      ),
    }));

    return { ...updatedAgent };
  }

  async createPairingCode(groupId: string): Promise<PairingCode> {
    const numeric = String(100000 + ((this.idCounter++ * 7919) % 900000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    return {
      code: `${numeric.slice(0, 3)}-${numeric.slice(3)}`,
      expiresAt,
      commandHint: `chatbot-agent join --group ${groupId} --code ${numeric.slice(0, 3)}-${numeric.slice(3)}`,
    };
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

  subscribe(listener: RealtimeEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: RealtimeEvent): void {
    if (
      event.type === 'message.created' ||
      event.type === 'message.delta' ||
      event.type === 'message.completed' ||
      event.type === 'message.recalled'
    ) {
      const groupId =
        event.type === 'message.created' ? event.message.groupId : event.groupId;
      const current = this.messagesByGroup[groupId] ?? [];
      this.messagesByGroup[groupId] = [
        ...applyRealtimeEventToMessages(current, event),
      ];
    }

    this.groups = [
      ...applyRealtimeEventToGroups(this.groups, event, null),
    ];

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
        const seq = (latestGroup?.lastSeq ?? group.lastSeq) + 1;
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
