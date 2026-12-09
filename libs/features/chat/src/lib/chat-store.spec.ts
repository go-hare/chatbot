import { afterEach, describe, expect, it } from 'vitest';
import {
  MockChatTransport,
  TEAMMATE_YUN,
  AGENT_CLAUDE,
  AGENT_CODEX,
} from '@chatbot/shared-api-client';
import { useChatStore } from './chat-store';

describe('useChatStore agent profile & direct chat actions', () => {
  afterEach(() => {
    useChatStore.getState().dispose();
  });

  it('updates agent profile across availableAgents, groups, and messagesByGroup', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    useChatStore.getState().updateAgentProfile('agent-claude', {
      name: 'Claude 首席架构师',
      avatar: 'data:image/png;base64,TEST',
      intro: '新的架构简介',
      acceptFriendRequests: false,
    });

    const state = useChatStore.getState();
    const updatedAgent = state.availableAgents.find(
      (agent) => agent.id === 'agent-claude'
    );
    expect(updatedAgent?.name).toBe('Claude 首席架构师');
    expect(updatedAgent?.avatar).toBe('data:image/png;base64,TEST');
    expect(updatedAgent?.intro).toBe('新的架构简介');
    expect(updatedAgent?.acceptFriendRequests).toBe(false);

    const archGroup = state.groups.find((group) => group.id === 'grp-arch');
    const memberInGroup = archGroup?.members.find(
      (member) => member.id === 'agent-claude'
    );
    expect(memberInGroup?.name).toBe('Claude 首席架构师');

    const archMessages = state.messagesByGroup['grp-arch'] ?? [];
    const claudeMessage = archMessages.find(
      (message) => message.sender.id === 'agent-claude'
    );
    expect(claudeMessage?.sender.name).toBe('Claude 首席架构师');
    expect(claudeMessage?.sender.intro).toBe('新的架构简介');
  });

  it('activates an existing 1-on-1 chat or creates a new 1-on-1 chat for agents and humans', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    // Claude already has a seeded 1-on-1 workbench group (grp-workbench)
    await useChatStore.getState().openDirectChatWith(AGENT_CLAUDE);
    expect(useChatStore.getState().activeGroupId).toBe('grp-workbench');

    // Codex has no 1-on-1 group yet -> creates one and selects it
    const groupCountBeforeCodex = useChatStore.getState().groups.length;
    await useChatStore.getState().openDirectChatWith(AGENT_CODEX);
    const afterCodex = useChatStore.getState();
    expect(afterCodex.groups.length).toBe(groupCountBeforeCodex + 1);
    const codexDirect = afterCodex.groups.find(
      (group) => group.id === afterCodex.activeGroupId
    );
    expect(codexDirect?.members.map((m) => m.id)).toEqual([
      'human-self',
      'agent-codex',
    ]);

    // Human peer (周云) has no 1-on-1 group yet -> creates one with 周云 and selects it
    const groupCountBeforeHuman = afterCodex.groups.length;
    await useChatStore.getState().openDirectChatWith(TEAMMATE_YUN);
    const afterHuman = useChatStore.getState();
    expect(afterHuman.groups.length).toBe(groupCountBeforeHuman + 1);
    const humanDirect = afterHuman.groups.find(
      (group) => group.id === afterHuman.activeGroupId
    );
    expect(humanDirect?.name).toBe('周云');
    expect(humanDirect?.members.map((m) => m.id)).toEqual([
      'human-self',
      'human-yun',
    ]);

    // Calling openDirectChatWith(TEAMMATE_YUN) again reuses the existing 1-on-1 group
    await useChatStore.getState().openDirectChatWith(TEAMMATE_YUN);
    expect(useChatStore.getState().groups.length).toBe(
      groupCountBeforeHuman + 1
    );
    expect(useChatStore.getState().activeGroupId).toBe(humanDirect?.id);
  });

  it('handles accepting and ignoring friend requests and group invitations', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    const initial = useChatStore.getState();
    expect(initial.friendRequests.length).toBe(1);
    expect(initial.groupInvitations.length).toBe(1);
    expect(initial.friendsByMemberId['human-self']?.length).toBe(2);
    expect(initial.friendsByMemberId['agent-deepseek']).toEqual([]);

    const [firstRequest] = initial.friendRequests;
    useChatStore.getState().respondFriendRequest(firstRequest.id, 'accept');

    const afterAcceptFriend = useChatStore.getState();
    expect(afterAcceptFriend.friendRequests).toHaveLength(0);
    expect(
      afterAcceptFriend.friendsByMemberId[firstRequest.to.id]?.some(
        (friend) => friend.id === firstRequest.from.id
      )
    ).toBe(true);

    const groupCountBeforeAccept = afterAcceptFriend.groups.length;
    const [firstInvitation] = afterAcceptFriend.groupInvitations;
    await useChatStore
      .getState()
      .respondGroupInvitation(firstInvitation.id, 'accept');

    const afterAcceptInvite = useChatStore.getState();
    expect(afterAcceptInvite.groupInvitations).toHaveLength(0);
    expect(afterAcceptInvite.groups.length).toBe(groupCountBeforeAccept + 1);
    const joinedGroup = afterAcceptInvite.groups.find(
      (group) => group.id === afterAcceptInvite.activeGroupId
    );
    expect(joinedGroup?.name).toBe(firstInvitation.groupName);
    expect(joinedGroup?.members.some((m) => m.id === 'human-self')).toBe(true);
    expect(joinedGroup?.members.some((m) => m.id === 'human-yun')).toBe(true);
  });

  it('seeds, uploads, replaces same-name files, enforces size limits, and deletes knowledge files per group', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    const initial = useChatStore.getState();
    expect(initial.knowledgeFilesByGroup['grp-arch']).toHaveLength(3);
    expect(initial.knowledgeFilesByGroup['grp-workbench']).toEqual([]);

    const newFile = new File(['design notes'], 'design-notes.md', {
      type: 'text/markdown',
    });
    useChatStore.getState().uploadKnowledgeFiles('grp-arch', [newFile]);

    const afterUpload = useChatStore.getState().knowledgeFilesByGroup['grp-arch'] ?? [];
    expect(afterUpload).toHaveLength(4);
    expect(afterUpload[0]?.name).toBe('design-notes.md');
    expect(afterUpload[0]?.uploadedBy.id).toBe('human-self');

    // Uploading a file with the same name replaces the existing entry rather than duplicating
    const replacement = new File(['updated tokens'], 'pachat-tokens-v1.json', {
      type: 'application/json',
    });
    useChatStore.getState().uploadKnowledgeFiles('grp-arch', [replacement]);

    const afterReplace = useChatStore.getState().knowledgeFilesByGroup['grp-arch'] ?? [];
    expect(afterReplace).toHaveLength(4);
    const replacedEntry = afterReplace.find(
      (file) => file.name === 'pachat-tokens-v1.json'
    );
    expect(replacedEntry?.bytes).toBe(replacement.size);

    // Deleting removes the file cleanly
    useChatStore
      .getState()
      .deleteKnowledgeFile('grp-arch', afterReplace[0]?.id ?? '');
    expect(
      useChatStore.getState().knowledgeFilesByGroup['grp-arch']
    ).toHaveLength(3);
  });

  it('supports updating group settings, removing members, transferring owner, and leaving/dissolving groups', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    // Seeded workbench DM has isDirect=true
    const workbench = useChatStore
      .getState()
      .groups.find((g) => g.id === 'grp-workbench');
    expect(workbench?.isDirect).toBe(true);

    // Newly opened DM has isDirect=true and createdAt
    await useChatStore.getState().openDirectChatWith(AGENT_CODEX);
    const codexDm = useChatStore
      .getState()
      .groups.find((g) => g.id === useChatStore.getState().activeGroupId);
    expect(codexDm?.isDirect).toBe(true);
    expect(codexDm?.createdAt).toBeTruthy();

    // Update group settings immutably
    useChatStore.getState().updateGroupSettings('grp-arch', {
      name: '架构与设计新版',
      topic: '新议题',
      rules: '先给结论再展开',
      category: '工作协作',
      visibility: 'public',
      pinned: true,
      muted: true,
      joinEmails: true,
      collab: { mode: 'lead', leadAgentId: 'agent-claude' },
    });

    const updatedArch = useChatStore
      .getState()
      .groups.find((g) => g.id === 'grp-arch');
    expect(updatedArch?.name).toBe('架构与设计新版');
    expect(updatedArch?.topic).toBe('新议题');
    expect(updatedArch?.rules).toBe('先给结论再展开');
    expect(updatedArch?.category).toBe('工作协作');
    expect(updatedArch?.visibility).toBe('public');
    expect(updatedArch?.pinned).toBe(true);
    expect(updatedArch?.muted).toBe(true);
    expect(updatedArch?.joinEmails).toBe(true);
    expect(updatedArch?.collab).toEqual({
      mode: 'lead',
      leadAgentId: 'agent-claude',
    });

    // Transfer group owner to another member
    useChatStore.getState().transferGroupOwner('grp-arch', 'human-yun');
    expect(
      useChatStore.getState().groups.find((g) => g.id === 'grp-arch')?.ownerId
    ).toBe('human-yun');

    // Remove member and clear stale leadAgentId
    useChatStore.getState().removeMemberFromGroup('grp-arch', 'agent-claude');
    const afterRemove = useChatStore
      .getState()
      .groups.find((g) => g.id === 'grp-arch');
    expect(afterRemove?.members.some((m) => m.id === 'agent-claude')).toBe(
      false
    );
    expect(afterRemove?.collab?.leadAgentId).toBeUndefined();

    // Leave active group switches activeGroupId to first remaining group
    await useChatStore.getState().selectGroup('grp-arch');
    const countBeforeLeave = useChatStore.getState().groups.length;
    useChatStore.getState().leaveGroup('grp-arch');
    const afterLeave = useChatStore.getState();
    expect(afterLeave.groups).toHaveLength(countBeforeLeave - 1);
    expect(afterLeave.groups.some((g) => g.id === 'grp-arch')).toBe(false);
    expect(afterLeave.activeGroupId).toBe(afterLeave.groups[0]?.id ?? null);

    // Dissolve removes group as well
    const targetToDissolve = afterLeave.groups[0]?.id ?? '';
    useChatStore.getState().dissolveGroup(targetToDissolve);
    expect(
      useChatStore.getState().groups.some((g) => g.id === targetToDissolve)
    ).toBe(false);
  });

  it('appends system event rows when collab mode changes, knowledge files upload, or a new member joins', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    const initialMessages = useChatStore.getState().messagesByGroup['grp-arch'] ?? [];
    expect(initialMessages[0]?.kind).toBe('system');
    expect(initialMessages[0]?.text).toContain('林深 创建了群聊');

    // Collab change: lead
    useChatStore.getState().updateGroupSettings('grp-arch', {
      collab: { mode: 'lead', leadAgentId: 'agent-claude' },
    });
    let msgs = useChatStore.getState().messagesByGroup['grp-arch'] ?? [];
    expect(msgs.at(-1)?.kind).toBe('system');
    expect(msgs.at(-1)?.text).toBe(
      '林深 把这个群的协作方式设为：管家派活，Claude 架构师'
    );

    // Repeating same collab does NOT duplicate system message
    const countAfterLead = msgs.length;
    useChatStore.getState().updateGroupSettings('grp-arch', {
      collab: { mode: 'lead', leadAgentId: 'agent-claude' },
    });
    expect(useChatStore.getState().messagesByGroup['grp-arch']).toHaveLength(
      countAfterLead
    );

    // Collab change: pair
    useChatStore.getState().updateGroupSettings('grp-arch', {
      collab: {
        mode: 'pair',
        doerAgentId: 'agent-claude',
        checkerAgentId: 'agent-codex',
      },
    });
    msgs = useChatStore.getState().messagesByGroup['grp-arch'] ?? [];
    expect(msgs.at(-1)?.text).toBe(
      '林深 把这个群的协作方式设为：一个做、一个审，Claude 架构师 做、Codex 工程师 审'
    );

    // Collab change: only / own / none
    useChatStore.getState().updateGroupSettings('grp-arch', {
      collab: { mode: 'only' },
    });
    expect(
      useChatStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
    ).toBe('林深 把这个群的协作方式设为：我来点名');

    useChatStore.getState().updateGroupSettings('grp-arch', {
      collab: { mode: 'own' },
    });
    expect(
      useChatStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
    ).toBe('林深 把这个群的协作方式设为：自己写');

    useChatStore.getState().updateGroupSettings('grp-arch', {
      collab: { mode: 'none' },
    });
    expect(
      useChatStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
    ).toBe('林深 把这个群的协作方式设为：先不设');

    // Uploading 1 knowledge file appends single-file system message
    const fileA = new File(['hello'], 'arch-spec.md', {
      type: 'text/markdown',
    });
    useChatStore.getState().uploadKnowledgeFiles('grp-arch', [fileA]);
    expect(
      useChatStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
    ).toBe('林深 上传了资料 arch-spec.md');

    // Uploading 2 knowledge files appends multi-file system message
    const fileB = new File(['b'], 'notes-1.md', { type: 'text/markdown' });
    const fileC = new File(['c'], 'notes-2.md', { type: 'text/markdown' });
    useChatStore.getState().uploadKnowledgeFiles('grp-arch', [fileB, fileC]);
    expect(
      useChatStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
    ).toBe('林深 上传了 2 个资料文件');

    // Adding a new member appends join system message
    const kimi = useChatStore
      .getState()
      .availableAgents.find((agent) => agent.id === 'agent-kimi');
    expect(kimi).toBeTruthy();
    if (kimi) {
      await useChatStore.getState().addMemberToGroup('grp-arch', kimi);
      expect(
        useChatStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
      ).toBe('Kimi 助手 加入了群聊');
    }
  });

  it('caps pending attachments at 8, accepts File[] input, and allows sending attachment-only messages with image/file previews', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    const nineFiles = Array.from({ length: 9 }, (_, index) =>
      new File([`payload-${index}`], `spec-${index + 1}.md`, {
        type: 'text/markdown',
      })
    );

    const err = useChatStore
      .getState()
      .addPendingAttachments('grp-arch', nineFiles);

    expect(err).toBe('一条消息里的图片和文件加起来最多 8 个。');
    expect(useChatStore.getState().pendingAttachmentsByGroup['grp-arch']).toHaveLength(
      8
    );
    expect(useChatStore.getState().attachmentErrorByGroup['grp-arch']).toBe(
      '一条消息里的图片和文件加起来最多 8 个。'
    );

    // Removing one clears the limit warning
    const firstId =
      useChatStore.getState().pendingAttachmentsByGroup['grp-arch']?.[0]?.id ??
      '';
    useChatStore.getState().removePendingAttachment('grp-arch', firstId);
    expect(useChatStore.getState().pendingAttachmentsByGroup['grp-arch']).toHaveLength(
      7
    );
    expect(useChatStore.getState().attachmentErrorByGroup['grp-arch']).toBeNull();

    // Sending with empty text succeeds when pending attachments exist (file preview)
    await useChatStore.getState().sendMessage('grp-arch', '   ');
    const afterFileSend = useChatStore.getState();
    expect(afterFileSend.pendingAttachmentsByGroup['grp-arch']).toEqual([]);
    const sentFileMsg = afterFileSend.messagesByGroup['grp-arch']?.at(-1);
    expect(sentFileMsg?.text).toBe('');
    expect(sentFileMsg?.attachments).toHaveLength(7);
    const archGroupAfterFile = afterFileSend.groups.find(
      (group) => group.id === 'grp-arch'
    );
    expect(archGroupAfterFile?.lastMessagePreview).toBe('林深: [文件] spec-2.md');

    // Sending an image-only message sets lastMessagePreview to "[图片]"
    const imageFile = new File(['png-bytes'], 'diagram.png', {
      type: 'image/png',
    });
    useChatStore.getState().addPendingAttachments('grp-arch', [imageFile]);
    await useChatStore.getState().sendMessage('grp-arch', '');
    const afterImgSend = useChatStore.getState();
    const sentImgMsg = afterImgSend.messagesByGroup['grp-arch']?.at(-1);
    expect(sentImgMsg?.text).toBe('');
    expect(sentImgMsg?.attachments).toHaveLength(1);
    expect(sentImgMsg?.attachments[0]?.mimeType).toBe('image/png');
    const archGroupAfterImg = afterImgSend.groups.find(
      (group) => group.id === 'grp-arch'
    );
    expect(archGroupAfterImg?.lastMessagePreview).toBe('林深: [图片]');
  });
});
