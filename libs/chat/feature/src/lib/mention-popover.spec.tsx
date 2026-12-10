import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

    // 3. Typing @ opens MentionPopover with agents + other human members (excluding self)
    const input = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@' } });

    const listbox = screen.getByRole('listbox');
    expect(listbox.getAttribute('data-native-overlay')).toBe('true');
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(options[2]?.textContent).toContain('周云');
    expect(listbox.textContent).not.toContain(SELF_USER.name);

    // 4. ArrowDown moves active selection, Enter selects without sending raw @query
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]?.getAttribute('aria-selected')).toBe(
      'true'
    );
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[2]?.getAttribute('aria-selected')).toBe(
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
});
