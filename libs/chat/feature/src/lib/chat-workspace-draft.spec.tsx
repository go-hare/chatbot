import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useMessageStore } from '@chatbot/chat-data-access';
import type {
  ChatGroup,
  HumanSender,
  UserSettings,
} from '@chatbot/shared-util-domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatWorkspace } from './chat-workspace';

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'user-self',
  name: '林深',
  isSelf: true,
};

const SETTINGS: UserSettings = {
  theme: 'light',
  density: 'comfortable',
  notificationsEnabled: true,
  soundEnabled: false,
  expandLongMessages: true,
};

function makeGroup(id: string, name: string): ChatGroup {
  return {
    id,
    workspaceId: 'ws-1',
    name,
    kind: 'group',
    members: [SELF_USER],
    lastSeq: 0,
    readSeq: 0,
    unreadCount: 0,
    updatedAt: '2026-12-16T00:00:00.000Z',
  };
}

describe('ChatWorkspace per-group composer draft isolation', () => {
  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {
          // noop for jsdom
        }
        unobserve() {
          // noop for jsdom
        }
        disconnect() {
          // noop for jsdom
        }
      } as unknown as typeof ResizeObserver;
    }
    useMessageStore.getState().resetMessageStore();
  });

  afterEach(() => {
    cleanup();
    useMessageStore.getState().resetMessageStore();
  });

  it('does not carry typed composer text across groups and restores each group draft independently', () => {
    const groupA = makeGroup('grp-a', '会话 A');
    const groupB = makeGroup('grp-b', '会话 B');

    const { rerender } = render(
      <ChatWorkspace
        activeGroup={groupA}
        currentUser={SELF_USER}
        settings={SETTINGS}
      />
    );

    const textarea = () =>
      screen.getByPlaceholderText('以你自己的身份说点什么') as HTMLTextAreaElement;

    fireEvent.change(textarea(), { target: { value: 'dada' } });
    expect(textarea().value).toBe('dada');

    // Switch to Group B -> must NOT inherit "dada"
    rerender(
      <ChatWorkspace
        activeGroup={groupB}
        currentUser={SELF_USER}
        settings={SETTINGS}
      />
    );
    expect(textarea().value).toBe('');

    // Type a separate draft in Group B
    fireEvent.change(textarea(), { target: { value: 'hello B' } });
    expect(textarea().value).toBe('hello B');

    // Switch back to Group A -> restores Group A's own draft "dada"
    rerender(
      <ChatWorkspace
        activeGroup={groupA}
        currentUser={SELF_USER}
        settings={SETTINGS}
      />
    );
    expect(textarea().value).toBe('dada');

    // Switch back to Group B -> restores Group B's own draft "hello B"
    rerender(
      <ChatWorkspace
        activeGroup={groupB}
        currentUser={SELF_USER}
        settings={SETTINGS}
      />
    );
    expect(textarea().value).toBe('hello B');
  });
});
