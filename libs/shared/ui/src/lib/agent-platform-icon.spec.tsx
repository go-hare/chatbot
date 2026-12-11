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
  it('renders distinct official SVGs and pastel surfaces for all 11 platform keys and aliases', () => {
    const cases = [
      { input: 'claude', expectedKey: 'claude', expectedHex: '#fdebe3' },
      { input: 'claude_code', expectedKey: 'claude', expectedHex: '#fdebe3' },
      { input: 'Anthropic', expectedKey: 'claude', expectedHex: '#fdebe3' },
      { input: 'cursor', expectedKey: 'cursor', expectedHex: '#eef0ff' },
      { input: 'openclaw', expectedKey: 'openclaw', expectedHex: '#e5f5ff' },
      { input: 'open-claw', expectedKey: 'openclaw', expectedHex: '#e5f5ff' },
      { input: 'codex', expectedKey: 'codex', expectedHex: '#e7f7ef' },
      { input: 'OpenAI', expectedKey: 'codex', expectedHex: '#e7f7ef' },
      {
        input: 'antigravity',
        expectedKey: 'antigravity',
        expectedHex: '#edf2ff',
      },
      { input: 'agy', expectedKey: 'antigravity', expectedHex: '#edf2ff' },
      { input: 'Google', expectedKey: 'antigravity', expectedHex: '#edf2ff' },
      { input: 'opencode', expectedKey: 'opencode', expectedHex: '#f1f1f2' },
      { input: 'open_code', expectedKey: 'opencode', expectedHex: '#f1f1f2' },
      { input: 'open-code', expectedKey: 'opencode', expectedHex: '#f1f1f2' },
      { input: 'deepseek', expectedKey: 'deepseek', expectedHex: '#edf2ff' },
      { input: 'deep_seek', expectedKey: 'deepseek', expectedHex: '#edf2ff' },
      { input: 'deep-seek', expectedKey: 'deepseek', expectedHex: '#edf2ff' },
      { input: 'kimi', expectedKey: 'kimi', expectedHex: '#eef2ff' },
      { input: 'Moonshot', expectedKey: 'kimi', expectedHex: '#eef2ff' },
      { input: 'qwen', expectedKey: 'qwen', expectedHex: '#f2edff' },
      { input: 'tongyi', expectedKey: 'qwen', expectedHex: '#f2edff' },
      { input: 'glm', expectedKey: 'glm', expectedHex: '#eef2ff' },
      { input: 'Zhipu', expectedKey: 'glm', expectedHex: '#eef2ff' },
      { input: 'chatglm', expectedKey: 'glm', expectedHex: '#eef2ff' },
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
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      expect(svg?.getAttribute('viewBox')).toBe('0 0 32 32');

      if (!renderedMarkupByKey.has(testCase.expectedKey)) {
        renderedMarkupByKey.set(testCase.expectedKey, svg?.innerHTML ?? '');
      }
    }

    expect(Object.keys(PLATFORM_ICON_REGISTRY)).toHaveLength(11);
    expect(renderedMarkupByKey.size).toBe(
      Object.keys(PLATFORM_ICON_REGISTRY).length
    );
    expect(new Set(renderedMarkupByKey.values()).size).toBe(
      Object.keys(PLATFORM_ICON_REGISTRY).length
    );
  });

  it('renders official brand geometry and colors for Claude, Antigravity, OpenCode, and DeepSeek', () => {
    const { container: claudeContainer } = render(
      <AgentPlatformIcon platform="claude" />
    );
    const claudePath = claudeContainer.querySelector('svg path');
    expect(claudePath?.getAttribute('fill')).toBe('#D97757');
    expect(claudePath?.getAttribute('d')).toContain('M4.709 15.955');

    const { container: antigravityContainer } = render(
      <AgentPlatformIcon platform="antigravity" />
    );
    const antigravityPaths = Array.from(
      antigravityContainer.querySelectorAll('svg path')
    );
    expect(antigravityPaths.length).toBeGreaterThanOrEqual(4);
    expect(antigravityPaths[0]?.getAttribute('d')).toContain('M21.751 22.607');
    expect(antigravityPaths[0]?.getAttribute('fill')).toBe('#3186FF');
    const antigravityStopColors = Array.from(
      antigravityContainer.querySelectorAll('svg stop')
    ).map((stop) => stop.getAttribute('stop-color'));
    expect(antigravityStopColors).toContain('#00B95C');
    expect(antigravityStopColors).toContain('#FBBC04');
    expect(antigravityStopColors).toContain('#FC413D');

    const { container: opencodeContainer } = render(
      <AgentPlatformIcon platform="opencode" />
    );
    const opencodePaths = Array.from(
      opencodeContainer.querySelectorAll('svg path')
    );
    expect(opencodePaths.map((path) => path.getAttribute('fill'))).toEqual([
      '#a8a6a3',
      '#211e1e',
    ]);
    expect(opencodePaths[1]?.getAttribute('d')).toBe(
      'M16 6H8v12h8V6zm4 16H4V2h16v20z'
    );
    expect(opencodePaths[1]?.getAttribute('fill-rule')).toBe('evenodd');

    const { container: deepseekContainer } = render(
      <AgentPlatformIcon platform="deepseek" />
    );
    const deepseekPath = deepseekContainer.querySelector('svg path');
    expect(deepseekPath?.getAttribute('fill')).toBe('#4D6BFE');
    expect(deepseekPath?.getAttribute('d')).toContain('M23.748 4.482');
  });

  it('scopes SVG gradient IDs uniquely across multiple instances of the same platform', () => {
    const { container } = render(
      <div>
        <AgentPlatformIcon platform="antigravity" />
        <AgentPlatformIcon platform="antigravity" />
        <AgentPlatformIcon platform="openclaw" />
        <AgentPlatformIcon platform="openclaw" />
      </div>
    );

    const gradientIds = Array.from(
      container.querySelectorAll('defs [id]')
    ).map((el) => el.getAttribute('id'));

    expect(gradientIds.length).toBe(12);
    expect(new Set(gradientIds).size).toBe(gradientIds.length);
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
