import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Sender } from '@chatbot/shared-util-domain';
import { AgentAvatar } from './agent-avatar';
import {
  AgentPlatformIcon,
  PLATFORM_ICON_REGISTRY,
  pickAgentAvatarSurface,
  resolveAgentPlatformKey,
} from './agent-platform-icon';
import { AvatarThemeProvider } from './avatar-theme-context';
import { GroupMosaicAvatar } from './group-mosaic-avatar';

describe('AgentPlatformIcon & avatar registry', () => {
  it('renders distinct SVGs and pastel surfaces for claude, cursor, openclaw, codex, antigravity, and unknown fallback', () => {
    const cases = [
      { input: 'claude', expectedKey: 'claude', expectedHex: '#fdebe3' },
      { input: 'claude_code', expectedKey: 'claude', expectedHex: '#fdebe3' },
      { input: 'Anthropic', expectedKey: 'claude', expectedHex: '#fdebe3' },
      { input: 'cursor', expectedKey: 'cursor', expectedHex: '#eef0ff' },
      { input: 'openclaw', expectedKey: 'openclaw', expectedHex: '#e5f5ff' },
      { input: 'codex', expectedKey: 'codex', expectedHex: '#e7f7ef' },
      { input: 'OpenAI', expectedKey: 'codex', expectedHex: '#e7f7ef' },
      {
        input: 'antigravity',
        expectedKey: 'antigravity',
        expectedHex: '#edf2ff',
      },
      { input: 'agy', expectedKey: 'antigravity', expectedHex: '#edf2ff' },
      { input: 'Google', expectedKey: 'antigravity', expectedHex: '#edf2ff' },
      { input: 'gemini', expectedKey: 'default', expectedHex: '#f3effd' },
      { input: 'unknown-vendor', expectedKey: 'default', expectedHex: '#f3effd' },
    ] as const;

    const renderedMarkupByKey = new Map<string, string>();

    for (const testCase of cases) {
      expect(resolveAgentPlatformKey(testCase.input)).toBe(
        testCase.expectedKey
      );
      expect(pickAgentAvatarSurface(testCase.input)).toContain(
        testCase.expectedHex
      );

      const { container } = render(
        <AgentPlatformIcon platform={testCase.input} className="h-6 w-6" />
      );
      const svg = container.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute('data-platform')).toBe(testCase.expectedKey);
      expect(svg?.getAttribute('viewBox')).toBe('0 0 32 32');

      if (!renderedMarkupByKey.has(testCase.expectedKey)) {
        renderedMarkupByKey.set(testCase.expectedKey, svg?.innerHTML ?? '');
      }
    }

    expect(renderedMarkupByKey.size).toBe(
      Object.keys(PLATFORM_ICON_REGISTRY).length
    );
    expect(new Set(renderedMarkupByKey.values()).size).toBe(
      Object.keys(PLATFORM_ICON_REGISTRY).length
    );
  });

  it('renders Claude terracotta pixel mascot geometry with arms, eyes, and four legs', () => {
    const { container } = render(<AgentPlatformIcon platform="claude" />);
    const rects = Array.from(container.querySelectorAll('svg rect'));
    const fills = rects.map((rect) => rect.getAttribute('fill'));

    expect(rects.length).toBeGreaterThanOrEqual(9);
    expect(fills).toContain('#d97757');
    expect(fills).toContain('#231b18');
    expect(fills).toContain('#c86444');
  });

  it('renders platform icons in AgentAvatar and GroupMosaicAvatar and single initial for xs human avatars', () => {
    const claude: Sender = {
      kind: 'agent',
      id: 'agent-claude',
      name: 'Claude 架构师',
      platform: 'Anthropic',
      badge: 'Claude',
      wakeState: 'online',
    };
    const cursor: Sender = {
      kind: 'agent',
      id: 'agent-cursor',
      name: 'Cursor 工程师',
      platform: 'Cursor',
      badge: 'Cursor',
      wakeState: 'online',
    };
    const selfHuman: Sender = {
      kind: 'human',
      id: 'human-self',
      name: '林深',
      isSelf: true,
    };

    const { container: xsHumanContainer } = render(
      <AgentAvatar sender={selfHuman} size="xs" showStatusDot={false} />
    );
    expect(xsHumanContainer.textContent).toBe('林');

    const { container: claudeAvatarContainer } = render(
      <AvatarThemeProvider value="minimal">
        <AgentAvatar sender={claude} size="md" />
      </AvatarThemeProvider>
    );
    expect(
      claudeAvatarContainer.querySelector('svg[data-platform="claude"]')
    ).not.toBeNull();
    expect(claudeAvatarContainer.querySelector('.lucide-bot')).toBeNull();

    const { container: mosaicContainer } = render(
      <AvatarThemeProvider value="minimal">
        <GroupMosaicAvatar members={[claude, cursor, selfHuman]} />
      </AvatarThemeProvider>
    );
    expect(
      mosaicContainer.querySelector('svg[data-platform="claude"]')
    ).not.toBeNull();
    expect(
      mosaicContainer.querySelector('svg[data-platform="cursor"]')
    ).not.toBeNull();
    expect(mosaicContainer.querySelector('.lucide-bot')).toBeNull();
    expect(mosaicContainer.textContent).toContain('林');
  });
});
