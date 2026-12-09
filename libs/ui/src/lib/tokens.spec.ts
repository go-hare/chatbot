import { describe, expect, it } from 'vitest';
import { PACHAT_TOKENS, WAKE_STATE_META, pickAvatarTone } from './tokens';

describe('ui tokens', () => {
  it('defines Pachat surface tokens and all agent wake states', () => {
    expect(PACHAT_TOKENS.surfaceMuted).toBe('#f5f5f7');
    expect(PACHAT_TOKENS.inkPrimary).toBe('#000000db');
    expect(PACHAT_TOKENS.borderSubtle).toBe('#00000012');
    expect(Object.keys(WAKE_STATE_META).sort()).toEqual([
      'fallback',
      'offline',
      'online',
      'thinking',
      'yielded',
    ]);
    expect(pickAvatarTone('agent-claude')).toBe(pickAvatarTone('agent-claude'));
  });
});
