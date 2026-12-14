import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCardShareUrl,
  buildGroupInviteUrl,
  buildWorkspaceInviteUrl,
  extractInviteCode,
  formatShareUrlDisplay,
  getChatBotSiteOrigin,
  parseInviteLink,
} from './invite-link';

describe('invite-link domain helpers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('origin & URL builders', () => {
    it('defaults site origin to http://localhost:3000 and strips trailing slashes', () => {
      vi.stubEnv('VITE_CHATBOT_SITE_URL', '');
      expect(getChatBotSiteOrigin()).toBe('http://localhost:3000');

      vi.stubEnv('VITE_CHATBOT_SITE_URL', 'https://chatbot.example.com///');
      expect(getChatBotSiteOrigin()).toBe('https://chatbot.example.com');
    });

    it('builds canonical workspace, group, and card URLs', () => {
      vi.stubEnv('VITE_CHATBOT_SITE_URL', 'https://app.chatbot.dev/');
      expect(buildWorkspaceInviteUrl(' inv-ab12cd ')).toBe(
        'https://app.chatbot.dev/join/INV-AB12CD'
      );
      expect(buildGroupInviteUrl(' grp-99ff00 ')).toBe(
        'https://app.chatbot.dev/join/GRP-99FF00'
      );
      expect(buildCardShareUrl(' u-ls8x2k ')).toBe(
        'https://app.chatbot.dev/c/u-ls8x2k'
      );
      expect(formatShareUrlDisplay('https://app.chatbot.dev/c/u-ls8x2k')).toBe(
        'app.chatbot.dev/c/u-ls8x2k'
      );
      expect(formatShareUrlDisplay('http://localhost:3000/c/ag-cl9x')).toBe(
        'localhost:3000/c/ag-cl9x'
      );
    });
  });

  describe('parseInviteLink', () => {
    it('parses deep links for workspace invites, group invites, and cards', () => {
      expect(parseInviteLink('chatbot://join/inv-ab12cd')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-AB12CD',
      });
      expect(parseInviteLink('chatbot://invite/GRP-77AA88')).toEqual({
        kind: 'group-invite',
        code: 'GRP-77AA88',
      });
      expect(parseInviteLink('chatbot://join?code=inv-102938')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-102938',
      });
      expect(parseInviteLink('chatbot://join?invite=grp-55aa11')).toEqual({
        kind: 'group-invite',
        code: 'GRP-55AA11',
      });
      expect(parseInviteLink('chatbot://c/u-ls8x2k')).toEqual({
        kind: 'card',
        cardCode: 'u-ls8x2k',
      });
      expect(parseInviteLink('chatbot://c/ag-cl9x')).toEqual({
        kind: 'card',
        cardCode: 'ag-cl9x',
      });
    });

    it('parses HTTP/HTTPS URLs, host+path strings, relative paths, and query params', () => {
      expect(
        parseInviteLink('https://chatbot.dev/join/inv-112233')
      ).toEqual({
        kind: 'workspace-invite',
        code: 'INV-112233',
      });
      expect(
        parseInviteLink('http://localhost:3000/join/grp-ab12cd')
      ).toEqual({
        kind: 'group-invite',
        code: 'GRP-AB12CD',
      });
      expect(parseInviteLink('localhost:3000/join/INV-909090')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-909090',
      });
      expect(parseInviteLink('/join/INV-445566')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-445566',
      });
      expect(parseInviteLink('/invite/grp-667788')).toEqual({
        kind: 'group-invite',
        code: 'GRP-667788',
      });
      expect(parseInviteLink('/join/grp-1?invite=grp-ab12cd')).toEqual({
        kind: 'group-invite',
        code: 'GRP-AB12CD',
      });
      expect(
        parseInviteLink('https://chatbot.local/join/grp-arch?invite=GRP-XY98Z1')
      ).toEqual({
        kind: 'group-invite',
        code: 'GRP-XY98Z1',
      });
      expect(parseInviteLink('?invite=inv-123456')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-123456',
      });
      expect(parseInviteLink('?code=grp-654321')).toEqual({
        kind: 'group-invite',
        code: 'GRP-654321',
      });
      expect(
        parseInviteLink('http://localhost:3000/c/ls8x2k')
      ).toEqual({
        kind: 'card',
        cardCode: 'ls8x2k',
      });
      expect(parseInviteLink('/c/ag-cl9x')).toEqual({
        kind: 'card',
        cardCode: 'ag-cl9x',
      });
      expect(parseInviteLink('localhost:3000/c/u-zhouyun')).toEqual({
        kind: 'card',
        cardCode: 'u-zhouyun',
      });
    });

    it('parses /app-prefixed HTTP/HTTPS and relative URLs identically to root routes', () => {
      expect(
        parseInviteLink('https://bot.550max.com/app/join/INV-AB12CD')
      ).toEqual({
        kind: 'workspace-invite',
        code: 'INV-AB12CD',
      });
      expect(
        parseInviteLink('https://bot.550max.com/app/invite/grp-77aa88')
      ).toEqual({
        kind: 'group-invite',
        code: 'GRP-77AA88',
      });
      expect(
        parseInviteLink('https://bot.550max.com/app/c/u-ls8x2k')
      ).toEqual({
        kind: 'card',
        cardCode: 'u-ls8x2k',
      });
      expect(parseInviteLink('/app/join/inv-445566')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-445566',
      });
      expect(parseInviteLink('/app/invite/GRP-667788')).toEqual({
        kind: 'group-invite',
        code: 'GRP-667788',
      });
      expect(parseInviteLink('/app/c/ag-cl9x')).toEqual({
        kind: 'card',
        cardCode: 'ag-cl9x',
      });
      expect(
        parseInviteLink('https://bot.550max.com/app/app/join/INV-AB12CD')
      ).toBeNull();
      expect(parseInviteLink('chatbot://app/join/INV-AB12CD')).toBeNull();
    });

    it('parses raw invite and card codes with proper casing rules', () => {
      expect(parseInviteLink('  inv-ab12cd  ')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-AB12CD',
      });
      expect(parseInviteLink('grp-334455')).toEqual({
        kind: 'group-invite',
        code: 'GRP-334455',
      });
      expect(parseInviteLink('  u-LinShen01  ')).toEqual({
        kind: 'card',
        cardCode: 'u-LinShen01',
      });
      expect(parseInviteLink('ag-Cl9X')).toEqual({
        kind: 'card',
        cardCode: 'ag-Cl9X',
      });
    });

    it('returns null for normal paths, invalid schemes, empty inputs, and random text', () => {
      expect(parseInviteLink('')).toBeNull();
      expect(parseInviteLink('   ')).toBeNull();
      expect(parseInviteLink('/')).toBeNull();
      expect(parseInviteLink('http://localhost:5173/')).toBeNull();
      expect(parseInviteLink('https://example.com/settings')).toBeNull();
      expect(parseInviteLink('https://example.com/?code=oauth_random')).toBeNull();
      expect(parseInviteLink('chatbot://unknown/INV-123456')).toBeNull();
      expect(parseInviteLink('chatbot://c/')).toBeNull();
      expect(parseInviteLink('javascript:alert(1)')).toBeNull();
      expect(parseInviteLink('hello world')).toBeNull();
      expect(parseInviteLink('not-an-invite')).toBeNull();
    });

    it('strips trailing copy-paste punctuation and raw-code #fragments', () => {
      expect(parseInviteLink('https://chatbot.dev/join/INV-AB12CD。')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-AB12CD',
      });
      expect(parseInviteLink('https://chatbot.dev/join/GRP-99AA88,')).toEqual({
        kind: 'group-invite',
        code: 'GRP-99AA88',
      });
      expect(parseInviteLink('https://chatbot.dev/c/ls8x2k)')).toEqual({
        kind: 'card',
        cardCode: 'ls8x2k',
      });
      expect(parseInviteLink('chatbot://c/sh7n2p」')).toEqual({
        kind: 'card',
        cardCode: 'sh7n2p',
      });
      expect(parseInviteLink('INV-123456#section')).toEqual({
        kind: 'workspace-invite',
        code: 'INV-123456',
      });
      expect(parseInviteLink('u-ls8x2k#profile。')).toEqual({
        kind: 'card',
        cardCode: 'u-ls8x2k',
      });
    });

    it('enforces route-first precedence on card routes against conflicting invite query params', () => {
      expect(
        parseInviteLink('https://chatbot.dev/c/u-ls8x2k?code=INV-123456')
      ).toEqual({
        kind: 'card',
        cardCode: 'u-ls8x2k',
      });
      expect(
        parseInviteLink('/card/ls8x2k?invite=GRP-654321')
      ).toEqual({
        kind: 'card',
        cardCode: 'ls8x2k',
      });
      expect(
        parseInviteLink('chatbot://c/sh7n2p?code=INV-123456')
      ).toEqual({
        kind: 'card',
        cardCode: 'sh7n2p',
      });
      // Invalid card segment on /c/ must not fall through to ?code=INV-...
      expect(
        parseInviteLink('https://chatbot.dev/c/..?code=INV-123456')
      ).toBeNull();
    });

    it('rejects path traversal, double/triple-encoded payloads, file:// URLs, control chars, and tokens over 64 chars', () => {
      expect(parseInviteLink('https://chatbot.dev/c/..')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/c/.')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/c/%2e%2e')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/c/%252e%252e')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/c/%25252e%25252e')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/c/%2525252e%2525252e')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/c/u-ls8x2k/..')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/c/a%2Fb')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/c/a%5Cb')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/join/INV-AB%00CD')).toBeNull();
      expect(parseInviteLink('https://chatbot.dev/join/INV-AB%20CD')).toBeNull();
      expect(parseInviteLink('file:///join/INV-123456')).toBeNull();
      expect(parseInviteLink('file:///Users/me/c/ls8x2k')).toBeNull();

      const tooLongInvite = `INV-${'A'.repeat(61)}`; // 65 chars
      const maxInvite = `INV-${'A'.repeat(60)}`; // 64 chars
      expect(parseInviteLink(tooLongInvite)).toBeNull();
      expect(parseInviteLink(`https://chatbot.dev/join/${tooLongInvite}`)).toBeNull();
      expect(parseInviteLink(maxInvite)).toEqual({
        kind: 'workspace-invite',
        code: maxInvite,
      });

      const tooLongCard = `u-${'a'.repeat(63)}`; // 65 chars
      expect(parseInviteLink(tooLongCard)).toBeNull();
      expect(parseInviteLink(`https://chatbot.dev/c/${tooLongCard}`)).toBeNull();
    });
  });

  describe('extractInviteCode', () => {
    it('extracts normalized invite code from URLs and deep links', () => {
      expect(
        extractInviteCode('http://localhost:3000/join/inv-ab12cd')
      ).toBe('INV-AB12CD');
      expect(
        extractInviteCode('chatbot://join?invite=grp-12ab34')
      ).toBe('GRP-12AB34');
      expect(extractInviteCode('  inv-101  ')).toBe('INV-101');
    });

    it('falls back to trimmed input for non-invite strings', () => {
      expect(extractInviteCode('  custom-raw-token  ')).toBe('custom-raw-token');
      expect(extractInviteCode('  https://localhost:3000/c/u-123  ')).toBe(
        'https://localhost:3000/c/u-123'
      );
    });
  });

  describe('getChatBotSiteOrigin', () => {
    it('prefers desktop bridge backendOrigin when VITE_CHATBOT_SITE_URL is unset', () => {
      const originalWindow = (globalThis as { window?: unknown }).window;
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          location: { origin: 'http://127.0.0.1:54321' },
          chatbotDesktop: {
            getCapabilities: () => ({
              isDesktop: true,
              backendOrigin: 'https://bot.550max.com/',
            }),
          },
        },
      });
      try {
        expect(buildCardShareUrl('u-910854df')).toBe(
          'https://bot.550max.com/c/u-910854df'
        );
      } finally {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          writable: true,
          value: originalWindow,
        });
      }
    });

    it('uses non-loopback browser location.origin in production web', () => {
      const originalWindow = (globalThis as { window?: unknown }).window;
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          location: { origin: 'https://bot.550max.com' },
        },
      });
      try {
        expect(buildCardShareUrl('u-910854df')).toBe(
          'https://bot.550max.com/c/u-910854df'
        );
      } finally {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          writable: true,
          value: originalWindow,
        });
      }
    });
  });
});
