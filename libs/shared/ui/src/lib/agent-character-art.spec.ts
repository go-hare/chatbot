import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentSender, Sender } from '@chatbot/shared-util-domain';
import { AgentAvatar } from './agent-avatar';
import {
  CROSSPET_CHARACTER_REGISTRY,
  getCrossPetPoseUrl,
  resolveCrossPetArt,
} from './agent-character-art';
import { AgentPoseSprite } from './agent-pose-sprite';
import { AvatarThemeProvider, useAvatarTheme } from './avatar-theme-context';
import { GroupMosaicAvatar } from './group-mosaic-avatar';

function ThemeProbe() {
  const theme = useAvatarTheme();
  return createElement('span', { 'data-testid': 'theme' }, theme);
}

const claudeAgent: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
};

const codexAgent: AgentSender = {
  kind: 'agent',
  id: 'agent-codex',
  name: 'Codex 工程师',
  platform: 'codex',
  badge: 'Codex',
  wakeState: 'thinking',
};

const cursorAgent: AgentSender = {
  kind: 'agent',
  id: 'agent-cursor',
  name: 'Cursor 工程师',
  platform: 'cursor',
  badge: 'Cursor',
  wakeState: 'online',
};

describe('CrossPet character art registry & AvatarThemeProvider', () => {
  it('resolves all supported platform aliases to their CrossPet WebP packs and returns null for unsupported platforms', () => {
    const cases: readonly (readonly [string, string, string])[] = [
      ['claude', 'claude', 'claude'],
      ['claude_code', 'claude', 'claude'],
      ['Anthropic', 'claude', 'claude'],
      ['gpt', 'gpt', 'gpt'],
      ['codex', 'gpt', 'gpt'],
      ['OpenAI', 'gpt', 'gpt'],
      ['chatgpt', 'gpt', 'gpt'],
      ['deepseek', 'deepseek', 'deepseek'],
      ['antigravity', 'antigravity', 'gemini'],
      ['agy', 'antigravity', 'gemini'],
      ['Google', 'antigravity', 'gemini'],
      ['kimi', 'kimi', 'kimi'],
      ['moonshot', 'kimi', 'kimi'],
      ['qwen', 'qwen', 'qwen'],
      ['glm', 'glm', 'glm'],
      ['zhipu', 'glm', 'glm'],
      ['grok', 'grok', 'grok'],
      ['xai', 'grok', 'grok'],
      ['doubao', 'doubao', 'doubao'],
      ['trae', 'doubao', 'doubao'],
      ['minimax', 'minimax', 'minimax'],
    ];

    for (const [input, expectedId, expectedAssetDir] of cases) {
      const art = resolveCrossPetArt(input);
      expect(art).not.toBeNull();
      expect(art?.characterId).toBe(expectedId);
      expect(art?.avatarUrl).toBe(
        `/agents/crosspet/${expectedAssetDir}/avatar.webp`
      );
      expect(art?.idleUrl).toBe(
        `/agents/crosspet/${expectedAssetDir}/idle.webp`
      );
      expect(art?.thinkingUrl).toBe(
        `/agents/crosspet/${expectedAssetDir}/thinking.webp`
      );
      expect(art?.surfaceClass).toContain('bg-[#');
    }

    expect(Object.keys(CROSSPET_CHARACTER_REGISTRY)).toHaveLength(10);
    expect(resolveCrossPetArt('gemini')).toBeNull();
    expect(resolveCrossPetArt('cursor')).toBeNull();
    expect(resolveCrossPetArt('unknown-vendor')).toBeNull();
  });

  it('selects thinking.webp when wakeState is thinking and idle.webp otherwise', () => {
    expect(getCrossPetPoseUrl('claude', 'thinking')).toBe(
      '/agents/crosspet/claude/thinking.webp'
    );
    expect(getCrossPetPoseUrl('codex', 'online')).toBe(
      '/agents/crosspet/gpt/idle.webp'
    );
    expect(getCrossPetPoseUrl('deepseek', 'fallback')).toBe(
      '/agents/crosspet/deepseek/idle.webp'
    );
    expect(getCrossPetPoseUrl('cursor', 'thinking')).toBeNull();
  });

  it('defaults AvatarThemeProvider context to crosspet and switches cleanly to minimal', () => {
    const { container: defaultContainer } = render(createElement(ThemeProbe));
    expect(defaultContainer.textContent).toBe('crosspet');

    const { container: minimalContainer } = render(
      createElement(
        AvatarThemeProvider,
        { value: 'minimal', children: createElement(ThemeProbe) }
      )
    );
    expect(minimalContainer.textContent).toBe('minimal');
  });

  it('renders CrossPet avatars in AgentAvatar & GroupMosaicAvatar and falls back to SVG on minimal mode, unsupported platform, or load error', () => {
    const { container: crosspetContainer } = render(
      createElement(AgentAvatar, { sender: claudeAgent, size: 'md' })
    );
    const img = crosspetContainer.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('/agents/crosspet/claude/avatar.webp');

    // Image load error automatically falls back to SVG platform icon
    if (img) {
      fireEvent.error(img);
    }
    expect(crosspetContainer.querySelector('img')).toBeNull();
    expect(
      crosspetContainer.querySelector('svg[data-platform="claude"]')
    ).not.toBeNull();

    // Unsupported platform (cursor) falls back to SVG even in crosspet mode
    const { container: cursorContainer } = render(
      createElement(AgentAvatar, { sender: cursorAgent, size: 'md' })
    );
    expect(cursorContainer.querySelector('img')).toBeNull();
    expect(
      cursorContainer.querySelector('svg[data-platform="cursor"]')
    ).not.toBeNull();

    // Minimal theme renders SVG for supported platforms too
    const { container: minimalContainer } = render(
      createElement(AvatarThemeProvider, {
        value: 'minimal',
        children: createElement(AgentAvatar, {
          sender: claudeAgent,
          size: 'md',
        }),
      })
    );
    expect(minimalContainer.querySelector('img')).toBeNull();
    expect(
      minimalContainer.querySelector('svg[data-platform="claude"]')
    ).not.toBeNull();

    // GroupMosaicAvatar renders CrossPet img for supported agents and SVG fallback for cursor
    const human: Sender = {
      kind: 'human',
      id: 'human-self',
      name: '林深',
      isSelf: true,
    };
    const { container: mosaicContainer } = render(
      createElement(GroupMosaicAvatar, {
        members: [claudeAgent, codexAgent, cursorAgent, human],
      })
    );
    const mosaicImgs = Array.from(mosaicContainer.querySelectorAll('img')).map(
      (node) => node.getAttribute('src')
    );
    expect(mosaicImgs).toEqual([
      '/agents/crosspet/claude/avatar.webp',
      '/agents/crosspet/gpt/avatar.webp',
    ]);
    expect(
      mosaicContainer.querySelector('svg[data-platform="cursor"]')
    ).not.toBeNull();
  });

  it('renders AgentPoseSprite thinking/idle poses and falls back to SVG in minimal mode or on error', () => {
    const { container: thinkingContainer } = render(
      createElement(AgentPoseSprite, { agent: codexAgent })
    );
    const thinkingImg = thinkingContainer.querySelector('img');
    expect(thinkingImg?.getAttribute('src')).toBe(
      '/agents/crosspet/gpt/thinking.webp'
    );
    expect(thinkingImg?.getAttribute('data-crosspet-pose')).toBe('thinking');

    const { container: idleContainer } = render(
      createElement(AgentPoseSprite, { agent: claudeAgent })
    );
    const idleImg = idleContainer.querySelector('img');
    expect(idleImg?.getAttribute('src')).toBe('/agents/crosspet/claude/idle.webp');
    expect(idleImg?.getAttribute('data-crosspet-pose')).toBe('idle');

    if (idleImg) {
      fireEvent.error(idleImg);
    }
    expect(idleContainer.querySelector('img')).toBeNull();
    expect(
      idleContainer.querySelector('svg[data-platform="claude"]')
    ).not.toBeNull();

    const { container: minimalSpriteContainer } = render(
      createElement(AvatarThemeProvider, {
        value: 'minimal',
        children: createElement(AgentPoseSprite, { agent: codexAgent }),
      })
    );
    expect(minimalSpriteContainer.querySelector('img')).toBeNull();
    expect(
      minimalSpriteContainer.querySelector('svg[data-platform="codex"]')
    ).not.toBeNull();
  });
});
