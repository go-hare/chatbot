import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildMentionDirectory,
  highlightMentionsInString,
} from './markdown-text';

describe('highlightMentionsInString', () => {
  afterEach(() => {
    cleanup();
  });

  const directory = buildMentionDirectory([
    {
      kind: 'agent',
      id: 'agent-claude',
      name: 'Claude 架构师',
      platform: 'claude',
      badge: 'Claude',
      wakeState: 'online',
    },
    {
      kind: 'agent',
      id: 'agent-antigravity',
      name: 'Antigravity',
      platform: 'antigravity',
      badge: 'Antigravity',
      wakeState: 'online',
    },
    {
      kind: 'human',
      id: 'user-zhou',
      name: '周云',
      isSelf: false,
    },
  ]);

  it('does not highlight email addresses or scoped npm package names', () => {
    const { container } = render(
      <p>
        {highlightMentionsInString(
          '请联系 alice@example.com 或 foo.bar+1@sub.example.com，并升级 @chatbot/chat-ui 与 @heroui/react。',
          directory
        )}
      </p>
    );

    expect(container.querySelectorAll('span')).toHaveLength(0);
    expect(container.textContent).toBe(
      '请联系 alice@example.com 或 foo.bar+1@sub.example.com，并升级 @chatbot/chat-ui 与 @heroui/react。'
    );
  });

  it('highlights valid agent and human mentions as borderless colored text', () => {
    const { container } = render(
      <p>
        {highlightMentionsInString(
          '@Claude 架构师 请看看（@周云）和 @Antigravity. 顺便忽略 alice@example.com 和 @chatbot/chat-ui',
          directory
        )}
      </p>
    );

    const spans = Array.from(container.querySelectorAll('span'));
    expect(spans.map((el) => el.textContent)).toEqual([
      '@Claude 架构师',
      '@周云',
      '@Antigravity',
    ]);
    expect(spans[0]?.getAttribute('data-mention-kind')).toBe('agent');
    expect(spans[0]?.getAttribute('data-mention-platform')).toBe('claude');
    expect(spans[0]?.className).toContain('font-medium');
    expect(spans[0]?.className).toContain('text-[var(--ui-mention-claude-ink)]');
    expect(spans[0]?.className).not.toMatch(/\bbg-/);
    expect(spans[0]?.className).not.toMatch(/\bring-/);

    expect(spans[1]?.getAttribute('data-mention-kind')).toBe('human');
    expect(spans[1]?.getAttribute('data-mention-platform')).toBeNull();
    expect(spans[1]?.className).toContain('font-medium');
    expect(spans[1]?.className).toContain('text-brand-human');
    expect(spans[1]?.className).not.toMatch(/\bbg-/);
    expect(spans[1]?.className).not.toMatch(/\bring-/);

    expect(spans[2]?.getAttribute('data-mention-kind')).toBe('agent');
    expect(spans[2]?.getAttribute('data-mention-platform')).toBe('antigravity');
    expect(spans[2]?.className).toContain('font-medium');
    expect(spans[2]?.className).toContain(
      'text-[var(--ui-mention-antigravity-ink)]'
    );
    expect(spans[2]?.className).not.toMatch(/\bbg-/);
    expect(spans[2]?.className).not.toMatch(/\bring-/);
  });

  it('produces consistent mention highlights across repeated calls with the same directory', () => {
    const sample = '@Claude 请同步给 @周云';
    for (let i = 0; i < 3; i += 1) {
      const { container, unmount } = render(
        <p>{highlightMentionsInString(sample, directory)}</p>
      );
      const spans = Array.from(container.querySelectorAll('span'));
      expect(spans.map((el) => el.textContent)).toEqual(['@Claude', '@周云']);
      unmount();
    }
  });
});
