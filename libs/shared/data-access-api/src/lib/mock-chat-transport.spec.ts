import { describe, expect, it, vi } from 'vitest';
import type { RealtimeEvent } from '@chatbot/shared-util-domain';
import { MockChatTransport } from './mock-chat-transport';

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for mock transport condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('MockChatTransport', () => {
  it('routes @mention messages to the targeted agent and streams reasoning + text deltas', async () => {
    const transport = new MockChatTransport({
      chunkDelayMs: 2,
      thinkingDelayMs: 5,
    });
    const events: RealtimeEvent[] = [];
    const unsubscribe = transport.subscribe((event) => events.push(event));

    await transport.sendMessage({
      groupId: 'grp-arch',
      text: '@Codex 请帮我检查 HeroUI v3 样式编译',
    });

    await waitFor(() =>
      events.some((event) => event.type === 'message.completed')
    );
    unsubscribe();

    const thinkingStart = events.find(
      (event) => event.type === 'agent.thinking' && event.thinking
    );
    expect(thinkingStart?.type === 'agent.thinking' && thinkingStart.agentId).toBe(
      'agent-codex'
    );

    const hasReasoningDelta = events.some(
      (event) => event.type === 'message.delta' && Boolean(event.reasoningDelta)
    );
    const hasTextDelta = events.some(
      (event) => event.type === 'message.delta' && Boolean(event.textDelta)
    );
    expect(hasReasoningDelta).toBe(true);
    expect(hasTextDelta).toBe(true);

    const messages = await transport.listMessages('grp-arch');
    const lastMessage = messages[messages.length - 1];
    expect(lastMessage?.sender.id).toBe('agent-codex');
    expect(lastMessage?.status).toBe('sent');
    expect(lastMessage?.text.length).toBeGreaterThan(20);
  });

  it('recalls a sent message and clears its visible content', async () => {
    const transport = new MockChatTransport({
      chunkDelayMs: 5,
      thinkingDelayMs: 20,
    });
    const sent = await transport.sendMessage({
      groupId: 'grp-workbench',
      text: '一条需要撤回的消息',
    });
    await transport.cancelActiveResponse('grp-workbench');
    await transport.recallMessage('grp-workbench', sent.seq);

    const messages = await transport.listMessages('grp-workbench');
    const recalled = messages.find((m) => m.seq === sent.seq);
    expect(recalled?.status).toBe('recalled');
    expect(recalled?.text).toBe('');
  });

  it('creates new groups and personal agents (online with runtime or offline, optionally joining a group)', async () => {
    const transport = new MockChatTransport();
    const created = await transport.createGroup({
      name: '前端规范小组',
      topic: '审查组件封装',
      category: '研发架构',
      agentIds: ['agent-claude', 'agent-antigravity'],
    });

    expect(created.name).toBe('前端规范小组');
    expect(created.category).toBe('研发架构');
    expect(created.members.filter((m) => m.kind === 'agent')).toHaveLength(2);

    const onlineAgent = await transport.createAgent({
      name: 'Claude 前端评审',
      platform: 'claude',
      runtimeId: 'rt-claude-local',
      intro: '专注前端性能与组件边界',
      instructions: '优先指出回归风险',
      model: 'claude-sonnet-4-6',
      groupId: created.id,
    });
    expect(onlineAgent.wakeState).toBe('online');
    expect(onlineAgent.runtimeId).toBe('rt-claude-local');
    expect(onlineAgent.badge).toBe('Claude');
    expect(onlineAgent.intro).toBe('专注前端性能与组件边界');
    expect(onlineAgent.instructions).toBe('优先指出回归风险');
    expect(onlineAgent.model).toBe('claude-sonnet-4-6');

    const refreshedGroup = await transport.getGroup(created.id);
    expect(refreshedGroup.members.some((m) => m.id === onlineAgent.id)).toBe(
      true
    );

    const offlineAgent = await transport.createAgent({
      name: 'Codex 离线助手',
      platform: 'codex',
    });
    expect(offlineAgent.wakeState).toBe('offline');
    expect(offlineAgent.runtimeId).toBeUndefined();

    const available = await transport.listAvailableAgents('all');
    expect(available.some((a) => a.id === onlineAgent.id)).toBe(true);
    expect(available.some((a) => a.id === offlineAgent.id)).toBe(true);
  });

  it('adds members idempotently and updates agent wake modes across groups', async () => {
    const transport = new MockChatTransport();
    const agents = await transport.listAvailableAgents();
    const kimi = agents.find((agent) => agent.id === 'agent-kimi');
    expect(kimi).toBeDefined();

    const updatedGroup = await transport.addMemberToGroup('grp-arch', kimi!);
    expect(updatedGroup.members.some((m) => m.id === 'agent-kimi')).toBe(true);

    // Adding the same member again is idempotent
    const secondAdd = await transport.addMemberToGroup('grp-arch', kimi!);
    expect(
      secondAdd.members.filter((m) => m.id === 'agent-kimi')
    ).toHaveLength(1);

    const pausedClaude = await transport.updateAgentWakeMode('agent-claude', {
      kind: 'paused',
    });
    expect(pausedClaude.wakeState).toBe('offline');
    expect(pausedClaude.wakeMode).toEqual({ kind: 'paused' });

    const groups = await transport.listGroups();
    const archClaude = groups
      .find((g) => g.id === 'grp-arch')
      ?.members.find((m) => m.id === 'agent-claude');
    expect(archClaude?.kind === 'agent' && archClaude.wakeState).toBe('offline');
  });

  it('filters groups/agents by scope and mounts/unmounts personal agents to team workspaces', async () => {
    const transport = new MockChatTransport();

    const allGroups = await transport.listGroups('all');
    const designGroups = await transport.listGroups('ws-design');
    expect(allGroups.length).toBeGreaterThan(designGroups.length);
    expect(designGroups.every((g) => g.workspaceId === 'ws-design')).toBe(true);

    const allAgents = await transport.listAvailableAgents('all');
    const designAgentsBefore = await transport.listAvailableAgents('ws-design');
    expect(allAgents.some((a) => a.id === 'agent-kimi')).toBe(true);
    expect(designAgentsBefore.some((a) => a.id === 'agent-kimi')).toBe(false);

    const mounted = await transport.mountAgentToWorkspace('ws-design', 'agent-kimi');
    expect(mounted.mountedWorkspaceIds).toContain('ws-design');

    const designAgentsAfter = await transport.listAvailableAgents('ws-design');
    expect(designAgentsAfter.some((a) => a.id === 'agent-kimi')).toBe(true);

    const unmounted = await transport.unmountAgentFromWorkspace('ws-design', 'agent-kimi');
    expect(unmounted.mountedWorkspaceIds).not.toContain('ws-design');
    // Unmounting never deletes the personal agent
    expect(
      (await transport.listAvailableAgents('all')).some((a) => a.id === 'agent-kimi')
    ).toBe(true);

    await expect(
      transport.mountAgentToWorkspace('ws-personal', 'agent-kimi')
    ).rejects.toThrow('个人空间不支持挂载组织 Agent');
  });

  it('emits group.read with readerId and updates message readByIds for self reads and agent replies', async () => {
    const transport = new MockChatTransport({
      chunkDelayMs: 2,
      thinkingDelayMs: 5,
    });
    const selfUser = await transport.getCurrentUser();
    const events: RealtimeEvent[] = [];
    const unsubscribe = transport.subscribe((event) => events.push(event));

    const sent = await transport.sendMessage({
      groupId: 'grp-arch',
      text: '@Codex 请确认这条消息的已读回执',
    });

    await waitFor(() =>
      events.some((event) => event.type === 'message.completed')
    );

    const agentReadEvent = events.find(
      (event) => event.type === 'group.read' && event.readerId === 'agent-codex'
    );
    expect(agentReadEvent).toEqual({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: sent.seq,
      readerId: 'agent-codex',
    });

    const messagesAfterAgentReply = await transport.listMessages('grp-arch');
    const sentAfterReply = messagesAfterAgentReply.find(
      (m) => m.id === sent.id
    );
    expect(sentAfterReply?.readByIds).toContain('agent-codex');

    const latestSeq = messagesAfterAgentReply.at(-1)?.seq ?? sent.seq;
    await transport.markGroupRead('grp-arch', latestSeq);
    unsubscribe();

    const selfReadEvent = events.find(
      (event) => event.type === 'group.read' && event.readerId === selfUser.id
    );
    expect(selfReadEvent).toEqual({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: latestSeq,
      readerId: selfUser.id,
    });

    const messagesAfterSelfRead = await transport.listMessages('grp-arch');
    const agentMsg = messagesAfterSelfRead.at(-1);
    expect(agentMsg?.readByIds).toContain(selfUser.id);
  });

  it('supports group scheduled job CRUD, realtime events, manual run, and run history', async () => {
    const transport = new MockChatTransport();
    const events: RealtimeEvent[] = [];
    const unsubscribe = transport.subscribe((event) => events.push(event));

    expect(await transport.listGroupSchedules('grp-arch')).toEqual([]);

    const created = await transport.createGroupSchedule('grp-arch', {
      name: '架构巡检日报',
      prompt: '汇总群聊今日待办并检查遗留风险',
      agentId: 'agent-claude',
      scheduleType: 'interval',
      intervalMinutes: 30,
      timezone: 'Asia/Shanghai',
    });

    expect(created.groupId).toBe('grp-arch');
    expect(created.agentName).toBe('Claude 架构师');
    expect(created.enabled).toBe(true);
    expect(created.nextRunAt).toBeTruthy();
    expect(created.lastRunAt).toBeNull();
    expect(created.lastStatus).toBeNull();

    const listedAfterCreate = await transport.listGroupSchedules('grp-arch');
    expect(listedAfterCreate).toHaveLength(1);
    expect(listedAfterCreate[0]?.id).toBe(created.id);

    const disabled = await transport.updateGroupSchedule('grp-arch', created.id, {
      name: '架构巡检周报',
      enabled: false,
    });
    expect(disabled.name).toBe('架构巡检周报');
    expect(disabled.enabled).toBe(false);
    expect(disabled.nextRunAt).toBeNull();

    const reenabled = await transport.updateGroupSchedule(
      'grp-arch',
      created.id,
      {
        scheduleType: 'once',
        runAt: '2026-12-20T09:00:00.000Z',
        enabled: true,
      }
    );
    expect(reenabled.scheduleType).toBe('once');
    expect(reenabled.nextRunAt).toBe('2026-12-20T09:00:00.000Z');

    const run = await transport.runGroupScheduleNow('grp-arch', created.id);
    expect(run.jobId).toBe(created.id);
    expect(run.groupId).toBe('grp-arch');
    expect(run.agentId).toBe('agent-claude');
    expect(run.triggerType).toBe('manual');
    expect(run.status).toBe('succeeded');
    expect(run.finishedAt).toBeTruthy();

    const runs = await transport.listScheduledJobRuns('grp-arch', created.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.id).toBe(run.id);

    const listedAfterRun = await transport.listGroupSchedules('grp-arch');
    expect(listedAfterRun[0]?.lastStatus).toBe('succeeded');
    expect(listedAfterRun[0]?.lastRunAt).toBe(run.finishedAt);

    await transport.deleteGroupSchedule('grp-arch', created.id);
    unsubscribe();

    expect(await transport.listGroupSchedules('grp-arch')).toEqual([]);
    expect(
      await transport.listScheduledJobRuns('grp-arch', created.id)
    ).toEqual([]);

    const updatedEvents = events.filter(
      (e): e is Extract<RealtimeEvent, { readonly type: 'schedule.updated' }> =>
        e.type === 'schedule.updated'
    );
    const deletedEvents = events.filter(
      (e): e is Extract<RealtimeEvent, { readonly type: 'schedule.deleted' }> =>
        e.type === 'schedule.deleted'
    );
    expect(updatedEvents).toHaveLength(4);
    expect(updatedEvents[3]?.job.lastStatus).toBe('succeeded');
    expect(deletedEvents).toEqual([
      {
        type: 'schedule.deleted',
        groupId: 'grp-arch',
        jobId: created.id,
      },
    ]);
  });

  it('removes workspace members, unmounts their workspace agents, allows non-owner self leave, and rejects personal/owner removal', async () => {
    const transport = new MockChatTransport();

    // Reject personal workspace removal and owner removal
    await expect(
      transport.removeWorkspaceMember('ws-personal', 'human-self')
    ).rejects.toThrow('个人空间不支持移出成员');
    await expect(
      transport.removeWorkspaceMember('ws-default', 'human-self')
    ).rejects.toThrow('组织所有者不能被移出组织');

    // Create and mount an agent as 周云 (admin), then switch back to 林深 (owner) to remove 周云
    await transport.login('zhou@chatbot.local', 'password123');
    const yunAgent = await transport.createAgent({
      name: '周云的助手',
      platform: 'claude',
    });
    await transport.mountAgentToWorkspace('ws-default', yunAgent.id);
    await transport.mountAgentToWorkspace('ws-design', yunAgent.id);

    await transport.login('lin@chatbot.local', 'password123');
    const removeResult = await transport.removeWorkspaceMember(
      'ws-default',
      'human-yun'
    );
    expect(removeResult).toEqual({
      workspaceId: 'ws-default',
      removedUserId: 'human-yun',
      unmountedAgentIds: [yunAgent.id],
    });

    const defaultMembersAfter = await transport.listWorkspaceMembers('ws-default');
    expect(defaultMembersAfter.some((m) => m.userId === 'human-yun')).toBe(false);

    // Agent is unmounted from ws-default only, still mounted in ws-design
    const allAgents = await transport.listAvailableAgents('all');
    const updatedYunAgent = allAgents.find((a) => a.id === yunAgent.id);
    expect(updatedYunAgent?.mountedWorkspaceIds).toEqual(['ws-design']);

    // Non-owner 周云 can leave ws-design themselves and ws-design is removed from their workspaces
    await transport.login('zhou@chatbot.local', 'password123');
    const leaveResult = await transport.removeWorkspaceMember(
      'ws-design',
      'human-yun'
    );
    expect(leaveResult).toEqual({
      workspaceId: 'ws-design',
      removedUserId: 'human-yun',
      unmountedAgentIds: [yunAgent.id],
    });
    const remainingWorkspaces = await transport.listWorkspaces();
    expect(remainingWorkspaces.some((ws) => ws.id === 'ws-design')).toBe(false);
    const agentAfterLeave = (await transport.listAvailableAgents('all')).find(
      (a) => a.id === yunAgent.id
    );
    expect(agentAfterLeave?.mountedWorkspaceIds).toEqual([]);
  });

  it('supports stateful friend search, request sending, auto-accept, bidirectional accept, removal, and contacts.updated events', async () => {
    const transport = new MockChatTransport();
    const events: RealtimeEvent[] = [];
    const unsubscribe = transport.subscribe((event) => events.push(event));

    // Initial search includes 苏杭 as relation 'none' and 苏杭的 GLM as 'incoming_pending'
    const initialResults = await transport.searchContacts('');
    const suhang = initialResults.find((r) => r.sender.id === 'human-suhang');
    const peerGlm = initialResults.find(
      (r) => r.sender.id === 'agent-suhang-glm'
    );
    expect(suhang?.relation).toBe('none');
    expect(peerGlm?.relation).toBe('incoming_pending');
    expect(peerGlm?.pendingRequestId).toBe('fr-seed-1');

    // Sending friend request to 苏杭 creates outgoing request and emits contacts.updated
    const sent = await transport.sendFriendRequest({
      toId: 'human-suhang',
      note: '一起交流多 Agent 协作',
    });
    expect(sent.autoAccepted).toBe(false);
    expect(sent.request.to.id).toBe('human-suhang');

    const bundleAfterSend = await transport.listContacts();
    expect(
      bundleAfterSend.outgoingFriendRequests?.some(
        (req) => req.id === sent.request.id
      )
    ).toBe(true);
    expect(bundleAfterSend.friendsByMemberId?.['agent-claude']).toBeDefined();

    // Sending friend request to 苏杭的 GLM (who already sent incoming request) auto-accepts!
    const auto = await transport.sendFriendRequest({
      toId: 'agent-suhang-glm',
    });
    expect(auto.autoAccepted).toBe(true);
    const bundleAfterAuto = await transport.listContacts();
    expect(
      bundleAfterAuto.friends.some((f) => f.id === 'agent-suhang-glm')
    ).toBe(true);
    expect(bundleAfterAuto.friendRequests).toHaveLength(0);

    // Removing friend updates friendsByMemberId and emits contacts.updated
    await transport.removeFriend('agent-suhang-glm', 'human-self');
    const bundleAfterRemove = await transport.listContacts();
    expect(
      bundleAfterRemove.friends.some((f) => f.id === 'agent-suhang-glm')
    ).toBe(false);

    unsubscribe();
    const contactEvents = events.filter((e) => e.type === 'contacts.updated');
    expect(contactEvents.length).toBeGreaterThanOrEqual(3);
  });

  it('supports previewInvite, previewCard, createGroupInvite (idempotent + reset), and joinGroupByInvite', async () => {
    const transport = new MockChatTransport();

    const wsInv = await transport.createWorkspaceInvite('ws-design');
    const wsPrev = await transport.previewInvite(wsInv.code.toLowerCase());
    expect(wsPrev.kind).toBe('workspace');
    expect(wsPrev.valid).toBe(true);
    expect(wsPrev.workspaceId).toBe('ws-design');

    const grpInv1 = await transport.createGroupInvite('grp-arch');
    const grpInvSame = await transport.createGroupInvite('grp-arch', false);
    expect(grpInvSame.code).toBe(grpInv1.code);

    const grpInvReset = await transport.createGroupInvite('grp-arch', true);
    expect(grpInvReset.code).not.toBe(grpInv1.code);
    await expect(transport.previewInvite(grpInv1.code)).rejects.toThrow();

    const grpPrev = await transport.previewInvite(grpInvReset.code);
    expect(grpPrev.kind).toBe('group');
    expect(grpPrev.valid).toBe(true);
    expect(grpPrev.groupId).toBe('grp-arch');

    const alreadyJoined = await transport.joinGroupByInvite(grpInvReset.code);
    expect(alreadyJoined.alreadyMember).toBe(true);
    expect(alreadyJoined.group.id).toBe('grp-arch');

    // Switch to a different user and join via the group invite code
    await transport.register({
      username: 'newbie',
      email: 'newbie@chatbot.local',
      password: 'password123',
      displayName: '新成员',
    });
    const newlyJoined = await transport.joinGroupByInvite(grpInvReset.code);
    expect(newlyJoined.alreadyMember).toBe(false);
    expect(
      newlyJoined.group.members.some((m) => m.name === '新成员')
    ).toBe(true);

    // Card preview for existing human and agent card codes
    const cardPrev = await transport.previewCard('ag-cl9x');
    expect(cardPrev.valid).toBe(true);
    expect(cardPrev.kind).toBe('agent');
    expect(cardPrev.name).toBe('Claude 架构师');
  });

  it('rejects expired/revoked invites, DM group invites, invalid workspace invite codes, and internal IDs in previewCard', async () => {
    const transport = new MockChatTransport();

    // 1. createGroupInvite rejects direct-message groups
    const dmGroup = await transport.createGroup({
      name: '一对一私聊',
      topic: '',
      agentIds: [],
      directPeer: {
        kind: 'human',
        id: 'human-suhang',
        name: '苏杭',
        cardCode: 'sh7n2p',
      },
    });
    await expect(transport.createGroupInvite(dmGroup.id)).rejects.toThrow(
      '私聊不支持生成群邀请链接'
    );

    // 2. joinWorkspace rejects unknown codes instead of falling back to workspaces[0]
    await expect(transport.joinWorkspace('INV-UNKNOWN999')).rejects.toThrow(
      '邀请链接不存在或已失效'
    );

    // 3. previewCard rejects internal IDs and unknown codes, matches cardCode case-insensitively
    await expect(transport.previewCard('human-suhang')).rejects.toThrow(
      '名片不存在或已失效'
    );
    await expect(transport.previewCard('agent-claude')).rejects.toThrow(
      '名片不存在或已失效'
    );
    await expect(transport.previewCard('nonexistent-card')).rejects.toThrow(
      '名片不存在或已失效'
    );
    const humanCard = await transport.previewCard('SH7N2P');
    expect(humanCard.valid).toBe(true);
    expect(humanCard.cardCode).toBe('sh7n2p');
    expect(humanCard.name).toBe('苏杭');

    // 4. Revoked group invite fails both preview and join
    const oldGroupInv = await transport.createGroupInvite('grp-arch');
    await transport.createGroupInvite('grp-arch', true);
    await expect(transport.previewInvite(oldGroupInv.code)).rejects.toThrow(
      '邀请链接不存在或已失效'
    );
    await expect(transport.joinGroupByInvite(oldGroupInv.code)).rejects.toThrow(
      '邀请链接不存在或已失效'
    );

    // 5. Expired workspace and group invites report expired on preview and reject on join
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-11T00:00:00.000Z'));
      const wsInv = await transport.createWorkspaceInvite('ws-design');
      const grpInv = await transport.createGroupInvite('grp-arch', true);

      // Advance 25 hours: workspace invite (24h TTL) is expired
      vi.setSystemTime(new Date('2026-12-12T01:00:00.000Z'));
      const expiredWsPreview = await transport.previewInvite(wsInv.code);
      expect(expiredWsPreview.valid).toBe(false);
      expect(expiredWsPreview.expired).toBe(true);
      await expect(transport.joinWorkspace(wsInv.code)).rejects.toThrow(
        '邀请链接已过期'
      );

      // Advance 8 days: group invite (7d TTL) is expired
      vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'));
      const expiredGrpPreview = await transport.previewInvite(grpInv.code);
      expect(expiredGrpPreview.valid).toBe(false);
      expect(expiredGrpPreview.expired).toBe(true);
      await expect(transport.joinGroupByInvite(grpInv.code)).rejects.toThrow(
        '邀请链接已过期'
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('stores trimmed workdir on created issues and updates or clears it via updateIssue', async () => {
    const transport = new MockChatTransport();

    const created = await transport.createIssue({
      title: '支持任务级执行目录',
      assigneeIds: ['agent-claude'],
      workdir: '  /Users/dev/repos/chatbot  ',
    });
    expect(created.issue.workdir).toBe('/Users/dev/repos/chatbot');

    const blankCreated = await transport.createIssue({
      title: '默认目录任务',
      assigneeIds: ['agent-claude'],
      workdir: '   ',
    });
    expect(blankCreated.issue.workdir).toBeUndefined();
    expect('workdir' in blankCreated.issue).toBe(false);

    // Updating another field preserves existing workdir
    const statusUpdated = await transport.updateIssue(created.issue.id, {
      status: 'in_progress',
    });
    expect(statusUpdated.issue.workdir).toBe('/Users/dev/repos/chatbot');

    // Updating workdir replaces it with the trimmed value
    const workdirUpdated = await transport.updateIssue(created.issue.id, {
      workdir: ' /Users/dev/repos/api-service ',
    });
    expect(workdirUpdated.issue.workdir).toBe('/Users/dev/repos/api-service');

    // Clearing workdir with empty/whitespace removes it
    const workdirCleared = await transport.updateIssue(created.issue.id, {
      workdir: '   ',
    });
    expect(workdirCleared.issue.workdir).toBeUndefined();
    expect('workdir' in workdirCleared.issue).toBe(false);

    const listed = await transport.listIssues();
    const persisted = listed.find((item) => item.id === created.issue.id);
    expect(persisted?.workdir).toBeUndefined();
  });

  it('stores trimmed workdir on created agents and updates or clears it via updateAgentConfig', async () => {
    const transport = new MockChatTransport();

    const created = await transport.createAgent({
      name: '前端执行助手',
      platform: 'claude',
      workdir: '  /Users/dev/repos/chatbot  ',
    });
    expect(created.workdir).toBe('/Users/dev/repos/chatbot');

    const blankCreated = await transport.createAgent({
      name: '默认目录助手',
      platform: 'codex',
      workdir: '   ',
    });
    expect(blankCreated.workdir).toBeUndefined();
    expect('workdir' in blankCreated).toBe(false);

    // Updating another config field preserves existing workdir
    const modelUpdated = await transport.updateAgentConfig(created.id, {
      model: 'claude-sonnet-4-6',
    });
    expect(modelUpdated.workdir).toBe('/Users/dev/repos/chatbot');

    // Updating workdir replaces it with the trimmed value
    const workdirUpdated = await transport.updateAgentConfig(created.id, {
      workdir: ' /Users/dev/repos/api-service ',
    });
    expect(workdirUpdated.workdir).toBe('/Users/dev/repos/api-service');

    // Clearing workdir with empty/whitespace removes it
    const workdirCleared = await transport.updateAgentConfig(created.id, {
      workdir: '   ',
    });
    expect(workdirCleared.workdir).toBeUndefined();
    expect('workdir' in workdirCleared).toBe(false);

    const agents = await transport.listAvailableAgents();
    const persisted = agents.find((item) => item.id === created.id);
    expect(persisted?.workdir).toBeUndefined();
  });

  it('emits issue.deleted and removes the bound group when deleteIssue is called', async () => {
    const transport = new MockChatTransport();
    const received: Array<{ readonly type: string; readonly issueId?: string; readonly groupId?: string; readonly workspaceId?: string }> = [];
    const unsubscribe = transport.subscribe((event) => {
      if (event.type === 'issue.deleted') {
        received.push(event);
      }
    });

    const created = await transport.createIssue({
      title: '待删除任务',
      assigneeIds: ['agent-claude'],
    });
    expect(
      (await transport.listGroups('all')).some((g) => g.id === created.group.id)
    ).toBe(true);

    await transport.deleteIssue(created.issue.id);

    expect(received).toEqual([
      {
        type: 'issue.deleted',
        workspaceId: created.issue.workspaceId,
        issueId: created.issue.id,
        groupId: created.group.id,
      },
    ]);
    expect(
      (await transport.listIssues()).some((i) => i.id === created.issue.id)
    ).toBe(false);
    expect(
      (await transport.listGroups('all')).some((g) => g.id === created.group.id)
    ).toBe(false);

    unsubscribe();
  });
});
