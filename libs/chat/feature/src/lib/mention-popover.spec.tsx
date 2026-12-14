import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DEFAULT_USER_SETTINGS,
  type AgentSender,
  type ChatGroup,
  type HumanSender,
} from '@chatbot/shared-util-domain';
import { resetMessageStore, useMessageStore } from '@chatbot/chat-data-access';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChatWorkspace } from './chat-workspace';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {
        // noop
      }
      unobserve() {
        // noop
      }
      disconnect() {
        // noop
      }
    };
  }
});

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'user-self',
  name: '林深',
  isSelf: true,
};

const OTHER_HUMAN: HumanSender = {
  kind: 'human',
  id: 'user-zhou',
  name: '周云',
  intro: '前端负责人',
  isSelf: false,
};

const AGENT_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
};

const AGENT_CODEX: AgentSender = {
  kind: 'agent',
  id: 'agent-codex',
  name: 'Codex 工程师',
  platform: 'codex',
  badge: 'Codex',
  wakeState: 'online',
};

const TEST_GROUP: ChatGroup = {
  id: 'grp-mention-test',
  name: '架构讨论群',
  topic: '测试提及与输入交互',
  members: [SELF_USER, OTHER_HUMAN, AGENT_CLAUDE, AGENT_CODEX],
  pinned: false,
  unreadCount: 0,
  lastSeq: 1,
  readSeq: 1,
  updatedAt: '2026-12-10T10:00:00.000Z',
};

describe('ChatWorkspace MentionPopover & Composer interactions', () => {
  afterEach(() => {
    cleanup();
    resetMessageStore();
    vi.restoreAllMocks();
  });

  it('supports keyboard navigation, human members, click-outside/Escape dismissal, @ toggle focus, emoji picker dismissal, reply attachment fallback, and hides fake voice mic', async () => {
    useMessageStore.getState().hydrateMessages({
      messagesByGroup: { 'grp-mention-test': [] },
      selfUser: SELF_USER,
      agents: [AGENT_CLAUDE, AGENT_CODEX],
    });
    const sendSpy = vi
      .spyOn(useMessageStore.getState(), 'sendMessage')
      .mockResolvedValue(undefined);
    useMessageStore.getState().setReplyTarget('grp-mention-test', {
      id: 'msg-att-only',
      groupId: 'grp-mention-test',
      seq: 1,
      opKey: 'op-att-1',
      sender: OTHER_HUMAN,
      text: '',
      attachments: [
        {
          id: 'att-1',
          name: 'spec.pdf',
          mimeType: 'application/pdf',
          size: 100,
          url: '/api/v1/uploads/att-1/spec.pdf',
        },
      ],
      createdAt: '2026-12-10T10:00:00.000Z',
      status: 'sent',
    });

    render(
      <ChatWorkspace
        activeGroup={TEST_GROUP}
        currentUser={SELF_USER}
        settings={{ ...DEFAULT_USER_SETTINGS, voiceDictationEnabled: true }}
      />
    );

    // 1. Reply banner falls back to [附件] when replyTarget.text is empty
    expect(screen.getByText('[附件]')).toBeTruthy();

    // 2. Fake voice dictation button is hidden when SpeechRecognition API is unavailable
    expect(screen.queryByRole('button', { name: '语音输入' })).toBeNull();

    // 3. Typing @ opens MentionPopover with @所有agent + agents + other human members (excluding self)
    const input = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@' } });

    const listbox = screen.getByRole('listbox');
    expect(listbox.getAttribute('data-native-overlay')).toBe('true');
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(4);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(options[0]?.textContent).toContain('@所有agent');
    expect(options[3]?.textContent).toContain('周云');
    expect(listbox.textContent).not.toContain(SELF_USER.name);

    // 4. ArrowDown moves active selection across @所有agent + agents + humans, Enter selects without sending raw @query
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]?.getAttribute('aria-selected')).toBe(
      'true'
    );
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[2]?.getAttribute('aria-selected')).toBe(
      'true'
    );
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[3]?.getAttribute('aria-selected')).toBe(
      'true'
    );

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('@周云 ');
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    expect(sendSpy).not.toHaveBeenCalled();

    // 5. Tab also selects active mention candidate
    fireEvent.change(input, { target: { value: '@周云 @Cla' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe(`@周云 @${AGENT_CLAUDE.name} `);
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    // 6. @ button inserts @ only when opening (not when closing) and focuses input
    const mentionBtn = screen.getByRole('button', { name: '提及 Agent' });
    fireEvent.change(input, { target: { value: 'hello' } });
    fireEvent.click(mentionBtn);
    expect(input.value).toBe('hello @');
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(document.activeElement).toBe(input);

    fireEvent.click(mentionBtn);
    expect(input.value).toBe('hello @');
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    expect(document.activeElement).toBe(input);

    // 7. Click outside closes MentionPopover
    fireEvent.click(mentionBtn);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    // 8. Emoji picker opens with data-native-overlay, dismisses on Escape and click-outside
    const emojiBtn = screen.getByRole('button', { name: '插入表情' });
    fireEvent.click(emojiBtn);
    const emojiDialog = screen.getByRole('dialog', { name: '常用表情' });
    expect(emojiDialog.getAttribute('data-native-overlay')).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '常用表情' })).toBeNull();

    fireEvent.click(emojiBtn);
    expect(screen.getByRole('dialog', { name: '常用表情' })).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: '常用表情' })).toBeNull();
  });

  it('triggers and inserts @ mentions mid-sentence at the current caret without overwriting trailing text', async () => {
    const claudeCodeAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-claude-code',
      name: 'Claude Code',
      platform: 'claude',
      badge: 'Claude',
      wakeState: 'online',
    };
    const singleAgentGroup: ChatGroup = {
      ...TEST_GROUP,
      id: 'grp-mid-mention',
      members: [SELF_USER, claudeCodeAgent],
    };

    useMessageStore.getState().hydrateMessages({
      messagesByGroup: { 'grp-mid-mention': [] },
      selfUser: SELF_USER,
      agents: [claudeCodeAgent],
    });

    render(
      <ChatWorkspace
        activeGroup={singleAgentGroup}
        currentUser={SELF_USER}
        settings={DEFAULT_USER_SETTINGS}
      />
    );

    const input = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;

    // Caret right after "@" in "帮我看看 @ 再总结" (index 6)
    fireEvent.change(input, {
      target: {
        value: '帮我看看 @ 再总结',
        selectionStart: 6,
        selectionEnd: 6,
      },
    });

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toContain('Claude Code');

    const firstOption = options[0];
    expect(firstOption).toBeDefined();
    if (firstOption) {
      fireEvent.click(firstOption);
    }

    expect(input.value).toBe('帮我看看 @Claude Code  再总结');
    expect(input.selectionStart).toBe('帮我看看 @Claude Code '.length);
    expect(input.selectionEnd).toBe('帮我看看 @Claude Code '.length);
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    // Moving caret away via click closes popover; moving back onto a mid-sentence @query reopens it
    fireEvent.change(input, {
      target: {
        value: '帮我看看 @Cla 再总结',
        selectionStart: 9,
        selectionEnd: 9,
      },
    });
    expect(screen.getByRole('listbox')).toBeTruthy();

    input.setSelectionRange(input.value.length, input.value.length);
    fireEvent.click(input);
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    input.setSelectionRange(9, 9);
    fireEvent.keyUp(input, { key: 'ArrowLeft' });
    expect(screen.getByRole('listbox')).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('帮我看看 @Claude Code  再总结');
    expect(input.selectionStart).toBe('帮我看看 @Claude Code '.length);
  });

  it('shows @所有agent only when the group has >= 2 agents, supports query filtering, and inserts @所有agent ', async () => {
    useMessageStore.getState().hydrateMessages({
      messagesByGroup: { 'grp-mention-test': [] },
      selfUser: SELF_USER,
      agents: [AGENT_CLAUDE, AGENT_CODEX],
    });

    const { rerender } = render(
      <ChatWorkspace
        activeGroup={TEST_GROUP}
        currentUser={SELF_USER}
        settings={DEFAULT_USER_SETTINGS}
      />
    );

    const input = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;

    for (const query of ['@', '@所', '@all', '@agent']) {
      fireEvent.change(input, {
        target: {
          value: query,
          selectionStart: query.length,
          selectionEnd: query.length,
        },
      });
      const options = screen.getAllByRole('option');
      expect(options[0]?.textContent).toContain('@所有agent');
    }

    fireEvent.change(input, {
      target: {
        value: '请 @all 看一下这个 PR',
        selectionStart: 6,
        selectionEnd: 6,
      },
    });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('请 @所有agent  看一下这个 PR');
    expect(input.selectionStart).toBe('请 @所有agent '.length);

    // With < 2 agents, @所有agent must not appear
    const singleAgentGroup: ChatGroup = {
      ...TEST_GROUP,
      id: 'grp-single-agent',
      members: [SELF_USER, OTHER_HUMAN, AGENT_CLAUDE],
    };
    act(() => {
      useMessageStore.getState().hydrateMessages({
        messagesByGroup: { 'grp-single-agent': [] },
        selfUser: SELF_USER,
        agents: [AGENT_CLAUDE],
      });
    });

    rerender(
      <ChatWorkspace
        activeGroup={singleAgentGroup}
        currentUser={SELF_USER}
        settings={DEFAULT_USER_SETTINGS}
      />
    );

    const updatedInput = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;
    fireEvent.change(updatedInput, {
      target: { value: '@', selectionStart: 1, selectionEnd: 1 },
    });
    const singleOptions = screen.getAllByRole('option');
    expect(singleOptions).toHaveLength(2);
    expect(screen.getByRole('listbox').textContent).not.toContain('@所有agent');
  });

  it('renders agent conversationStarters in a fresh chat, sends the starter on click, and hides them once a human message exists', async () => {
    const starterAgent: AgentSender = {
      ...AGENT_CLAUDE,
      conversationStarters: [
        { label: '  架构审查  ', prompt: '  帮我审查当前模块边界  ' },
        { label: '重复项', prompt: '帮我审查当前模块边界' },
        { label: '', prompt: '总结今天最重要的改动' },
        { label: '制定计划', prompt: '帮我制定下周里程碑计划' },
        { label: '第四条被截断', prompt: '不应渲染第四条开场白' },
      ],
    };
    const starterGroup: ChatGroup = {
      ...TEST_GROUP,
      id: 'grp-starters',
      members: [SELF_USER, starterAgent],
    };

    useMessageStore.getState().hydrateMessages({
      messagesByGroup: { 'grp-starters': [] },
      selfUser: SELF_USER,
      agents: [starterAgent],
    });
    const sendSpy = vi
      .spyOn(useMessageStore.getState(), 'sendMessage')
      .mockResolvedValue(undefined);

    const { rerender } = render(
      <ChatWorkspace
        activeGroup={starterGroup}
        currentUser={SELF_USER}
        settings={DEFAULT_USER_SETTINGS}
      />
    );

    const starterRegion = screen.getByRole('group', { name: '开场白建议' });
    expect(starterRegion.textContent).toContain('你可以这样开始');
    const buttons = Array.from(starterRegion.querySelectorAll('button'));
    expect(buttons.map((b) => b.textContent)).toEqual([
      '架构审查',
      '总结今天最重要的改动',
      '制定计划',
    ]);

    const firstStarterButton = buttons[0];
    expect(firstStarterButton).toBeDefined();
    if (firstStarterButton) {
      fireEvent.click(firstStarterButton);
    }
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      'grp-starters',
      '帮我审查当前模块边界',
      { includePendingAttachments: false }
    );

    // Once a human message exists, starter chips hide
    act(() => {
      useMessageStore.getState().hydrateMessages({
        messagesByGroup: {
          'grp-starters': [
            {
              id: 'msg-human-1',
              groupId: 'grp-starters',
              seq: 1,
              opKey: 'op-human-1',
              sender: SELF_USER,
              text: '帮我审查当前模块边界',
              attachments: [],
              createdAt: '2026-12-10T10:01:00.000Z',
              status: 'sent',
            },
          ],
        },
        selfUser: SELF_USER,
        agents: [starterAgent],
      });
    });

    rerender(
      <ChatWorkspace
        activeGroup={starterGroup}
        currentUser={SELF_USER}
        settings={DEFAULT_USER_SETTINGS}
      />
    );

    await waitFor(() => {
      expect(screen.queryByRole('group', { name: '开场白建议' })).toBeNull();
    });
  });
});
