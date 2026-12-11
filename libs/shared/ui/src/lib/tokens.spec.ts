import { describe, expect, it } from 'vitest';
import {
  AGENT_BUBBLE_SURFACES,
  AVATAR_TONES,
  DEFAULT_AGENT_BUBBLE_SURFACE,
  DEFAULT_PLATFORM_BADGE_TONE,
  CHATBOT_TOKENS,
  PLATFORM_BADGE_TONES,
  SELF_AVATAR_TONE,
  WAKE_STATE_META,
  pickAgentBubbleSurface,
  pickAvatarTone,
  pickGroupDotTone,
  pickPlatformBadgeTone,
  pickSenderAvatarTone,
} from './tokens';

describe('ui tokens', () => {
  it('defines surface tokens, wake states, and vivid gradient palettes', () => {
    expect(CHATBOT_TOKENS.surfaceMuted).toBe('#f4f7ff');
    expect(CHATBOT_TOKENS.inkPrimary).toBe('#000000db');
    expect(CHATBOT_TOKENS.borderSubtle).toBe('#00000012');
    expect(Object.keys(WAKE_STATE_META).sort()).toEqual([
      'fallback',
      'offline',
      'online',
      'thinking',
      'yielded',
    ]);
    expect(AVATAR_TONES).toHaveLength(6);
    for (const tone of AVATAR_TONES) {
      expect(tone).toContain('bg-gradient-to-br');
      expect(tone).not.toContain('neutral');
      expect(tone).not.toContain('black');
    }
    expect(pickAvatarTone('agent-claude')).toBe(pickAvatarTone('agent-claude'));
    expect(pickGroupDotTone('grp-arch')).toBe(pickGroupDotTone('grp-arch'));
  });

  it('maps platform badges to distinct vivid soft tones with a fuchsia fallback', () => {
    expect(pickPlatformBadgeTone('Claude')).toBe(PLATFORM_BADGE_TONES.claude);
    expect(pickPlatformBadgeTone('Cursor')).toBe(PLATFORM_BADGE_TONES.cursor);
    expect(pickPlatformBadgeTone('OpenClaw')).toBe(
      PLATFORM_BADGE_TONES.openclaw
    );
    expect(pickPlatformBadgeTone('Codex')).toBe(PLATFORM_BADGE_TONES.codex);
    expect(pickPlatformBadgeTone('OpenAI')).toBe(PLATFORM_BADGE_TONES.openai);
    expect(pickPlatformBadgeTone('Antigravity')).toBe(
      DEFAULT_PLATFORM_BADGE_TONE
    );
    expect(pickPlatformBadgeTone('')).toBe(DEFAULT_PLATFORM_BADGE_TONE);
  });

  it('maps known agent platforms to pastel surfaces and self human to rich plum avatar tone', () => {
    const claudeTone = pickSenderAvatarTone({
      kind: 'agent',
      id: 'agent-claude',
      name: 'Claude',
      platform: 'Anthropic',
      badge: 'Claude',
      wakeState: 'online',
    });
    const cursorTone = pickSenderAvatarTone({
      kind: 'agent',
      id: 'agent-cursor',
      name: 'Cursor',
      platform: 'Cursor',
      badge: 'Cursor',
      wakeState: 'online',
    });
    const openclawTone = pickSenderAvatarTone({
      kind: 'agent',
      id: 'agent-openclaw',
      name: 'OpenClaw',
      platform: 'OpenClaw',
      badge: 'OpenClaw',
      wakeState: 'fallback',
    });
    const selfTone = pickSenderAvatarTone({
      kind: 'human',
      id: 'human-self',
      name: '林深',
      isSelf: true,
    });
    const teammateTone = pickSenderAvatarTone({
      kind: 'human',
      id: 'human-yun',
      name: '周云',
    });

    expect(claudeTone).toContain('#fdebe3');
    expect(cursorTone).toContain('#eef0ff');
    expect(openclawTone).toContain('#e5f5ff');
    expect(selfTone).toBe(SELF_AVATAR_TONE);
    expect(teammateTone).not.toBe(selfTone);
    expect(new Set([claudeTone, cursorTone, openclawTone]).size).toBe(3);
  });

  it('maps agent platforms and aliases to semantic pastel bubble surfaces with bg-bubble-peer fallback', () => {
    expect(pickAgentBubbleSurface('Claude')).toBe(AGENT_BUBBLE_SURFACES.claude);
    expect(pickAgentBubbleSurface('Antigravity')).toBe(
      AGENT_BUBBLE_SURFACES.antigravity
    );
    expect(pickAgentBubbleSurface('Codex')).toBe(AGENT_BUBBLE_SURFACES.codex);
    expect(pickAgentBubbleSurface('DeepSeek')).toBe(
      AGENT_BUBBLE_SURFACES.deepseek
    );
    expect(pickAgentBubbleSurface('Kimi')).toBe(AGENT_BUBBLE_SURFACES.kimi);
    expect(pickAgentBubbleSurface('Cursor')).toBe(AGENT_BUBBLE_SURFACES.cursor);
    expect(pickAgentBubbleSurface('OpenClaw')).toBe(
      AGENT_BUBBLE_SURFACES.openclaw
    );
    expect(pickAgentBubbleSurface('Qwen')).toBe(AGENT_BUBBLE_SURFACES.qwen);
    expect(pickAgentBubbleSurface('Grok')).toBe(AGENT_BUBBLE_SURFACES.grok);
    expect(pickAgentBubbleSurface('Doubao')).toBe(AGENT_BUBBLE_SURFACES.doubao);
    expect(pickAgentBubbleSurface('MiniMax')).toBe(
      AGENT_BUBBLE_SURFACES.minimax
    );

    expect(pickAgentBubbleSurface('claude_code')).toBe(
      AGENT_BUBBLE_SURFACES.claude
    );
    expect(pickAgentBubbleSurface('Anthropic')).toBe(
      AGENT_BUBBLE_SURFACES.claude
    );
    expect(pickAgentBubbleSurface('agy')).toBe(
      AGENT_BUBBLE_SURFACES.antigravity
    );
    expect(pickAgentBubbleSurface('Google')).toBe(
      AGENT_BUBBLE_SURFACES.antigravity
    );
    expect(pickAgentBubbleSurface('OpenAI')).toBe(AGENT_BUBBLE_SURFACES.codex);
    expect(pickAgentBubbleSurface('ChatGPT')).toBe(AGENT_BUBBLE_SURFACES.codex);
    expect(pickAgentBubbleSurface('deep-seek')).toBe(
      AGENT_BUBBLE_SURFACES.deepseek
    );
    expect(pickAgentBubbleSurface('Moonshot')).toBe(AGENT_BUBBLE_SURFACES.kimi);
    expect(pickAgentBubbleSurface('open_claw')).toBe(
      AGENT_BUBBLE_SURFACES.openclaw
    );
    expect(pickAgentBubbleSurface('xAI')).toBe(AGENT_BUBBLE_SURFACES.grok);
    expect(pickAgentBubbleSurface('Trae')).toBe(AGENT_BUBBLE_SURFACES.doubao);

    expect(pickAgentBubbleSurface('Custom', 'Claude Code', 'agent-1')).toBe(
      AGENT_BUBBLE_SURFACES.claude
    );
    expect(pickAgentBubbleSurface(undefined, undefined, 'agent-codex')).toBe(
      AGENT_BUBBLE_SURFACES.codex
    );

    expect(pickAgentBubbleSurface('OpenCode')).toBe(
      DEFAULT_AGENT_BUBBLE_SURFACE
    );
    expect(pickAgentBubbleSurface('unknown-agent')).toBe(
      DEFAULT_AGENT_BUBBLE_SURFACE
    );
    expect(pickAgentBubbleSurface('')).toBe(DEFAULT_AGENT_BUBBLE_SURFACE);
    expect(pickAgentBubbleSurface()).toBe(DEFAULT_AGENT_BUBBLE_SURFACE);
  });
});
