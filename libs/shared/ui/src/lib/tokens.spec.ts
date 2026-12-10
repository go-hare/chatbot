import { describe, expect, it } from 'vitest';
import {
  AVATAR_TONES,
  DEFAULT_PLATFORM_BADGE_TONE,
  PACHAT_TOKENS,
  PLATFORM_BADGE_TONES,
  SELF_AVATAR_TONE,
  WAKE_STATE_META,
  pickAvatarTone,
  pickGroupDotTone,
  pickPlatformBadgeTone,
  pickSenderAvatarTone,
} from './tokens';

describe('ui tokens', () => {
  it('defines surface tokens, wake states, and vivid gradient palettes', () => {
    expect(PACHAT_TOKENS.surfaceMuted).toBe('#f4f7ff');
    expect(PACHAT_TOKENS.inkPrimary).toBe('#000000db');
    expect(PACHAT_TOKENS.borderSubtle).toBe('#00000012');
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
});
