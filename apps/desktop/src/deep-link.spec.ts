import { describe, expect, it, vi } from 'vitest';
import {
  CHATBOT_PROTOCOL,
  DeepLinkCoordinator,
  MAX_DEEP_LINK_LENGTH,
  extractDeepLinkFromArgv,
  isValidChatbotDeepLink,
} from './deep-link';

describe('deep-link validation', () => {
  it('exports the chatbot protocol scheme', () => {
    expect(CHATBOT_PROTOCOL).toBe('chatbot');
  });

  it('accepts valid join, invite, and card deep links', () => {
    const validUrls = [
      'chatbot://join/abc123',
      'chatbot://join/grp-arch/',
      'chatbot://join/grp-arch?invite=tok_12345',
      'chatbot://join?code=inv-9876',
      'chatbot://join?invite=tok_12345',
      'chatbot://join/?code=inv-9876',
      'chatbot://join/?invite=tok_12345',
      'chatbot://invite/team_invite_01',
      'chatbot://invite/team-invite-01/',
      'chatbot://invite?code=INV-1234',
      'chatbot://invite?invite=INV-1234',
      'chatbot://c/ls8x2k',
      'chatbot://c/ag-cl9x',
      'chatbot://c?code=ls8x2k',
      'chatbot://c?card=ag-cl9x',
      'chatbot://card/ag-cl9x',
      'chatbot://cards/u-ls8x2k',
      'CHATBOT://JOIN/UpperCaseCode',
      '  chatbot://c/zy4k9m  ',
    ];

    for (const url of validUrls) {
      expect(isValidChatbotDeepLink(url), url).toBe(true);
    }
  });

  it('rejects empty, oversized, non-chatbot, and script/file URLs', () => {
    const oversized = `chatbot://join/${'a'.repeat(MAX_DEEP_LINK_LENGTH)}`;
    const invalidUrls = [
      '',
      '   ',
      oversized,
      'https://chatbot.local/join/abc123',
      'http://localhost:4200/join/abc123',
      'javascript:alert(1)',
      'JAVASCRIPT://join/abc',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'mailto:user@example.com',
      'other://join/abc123',
      'not a url',
      'chatbot://',
      'chatbot:///join/abc123',
      'chatbot://settings',
      'chatbot://open/something',
      'chatbot://evil/abc123',
    ];

    for (const url of invalidUrls) {
      expect(isValidChatbotDeepLink(url), url).toBe(false);
    }
  });

  it('rejects missing codes, extra path segments, traversal, credentials, ports, and unsafe characters', () => {
    const invalidUrls = [
      'chatbot://join',
      'chatbot://join/',
      'chatbot://join?code=',
      'chatbot://join?code=%20',
      'chatbot://join?invite=',
      'chatbot://join?other=abc123',
      'chatbot://join/a/b',
      'chatbot://join/../abc',
      'chatbot://join/..',
      'chatbot://join/.',
      'chatbot://join/%2e%2e',
      'chatbot://join/%252e%252e',
      'chatbot://join/grp-arch?invite=../../evil',
      'chatbot://join/grp-arch?invite=<script>',
      'chatbot://join?invite=<script>&code=INV-1234',
      'chatbot://join?invite=INV-1234&invite=../../evil',
      'chatbot://join/a',
      `chatbot://join/${'a'.repeat(65)}`,
      `chatbot://join/grp-1?invite=${'x'.repeat(65)}`,
      'chatbot://invite',
      'chatbot://invite/',
      'chatbot://invite?code=',
      'chatbot://invite/grp-1?code=../../evil',
      'chatbot://invite/a/b',
      'chatbot://c',
      'chatbot://c/',
      'chatbot://c?code=',
      'chatbot://c/ls8x2k?card=../../evil',
      'chatbot://c/a/b',
      'chatbot://user:pass@join/abc123',
      'chatbot://join:8080/abc123',
      'chatbot://join/abc%ZZ',
      'chatbot://join/<script>',
      'chatbot://join/abc\nxyz',
      'chatbot://c/a%2fb',
      'chatbot://c/a%252fb',
    ];

    for (const url of invalidUrls) {
      expect(isValidChatbotDeepLink(url), url).toBe(false);
    }
  });

  it('enforces the exact 64-char code boundary and 2048-char URL boundary', () => {
    expect(isValidChatbotDeepLink(`chatbot://join/${'a'.repeat(2)}`)).toBe(true);
    expect(isValidChatbotDeepLink(`chatbot://join/${'a'.repeat(64)}`)).toBe(true);
    expect(isValidChatbotDeepLink(`chatbot://join/${'a'.repeat(65)}`)).toBe(false);
    expect(isValidChatbotDeepLink(`chatbot://join/grp-1?invite=${'x'.repeat(64)}`)).toBe(true);
    expect(isValidChatbotDeepLink(`chatbot://join/grp-1?invite=${'x'.repeat(65)}`)).toBe(false);

    const prefix = 'chatbot://join/grp-1?ref=';
    const exactMax = prefix + 'x'.repeat(MAX_DEEP_LINK_LENGTH - prefix.length);
    const overMax = `${exactMax}y`;

    expect(exactMax.length).toBe(MAX_DEEP_LINK_LENGTH);
    expect(isValidChatbotDeepLink(exactMax)).toBe(true);
    expect(isValidChatbotDeepLink(overMax)).toBe(false);
  });
});

describe('extractDeepLinkFromArgv', () => {
  it('extracts and trims the first valid chatbot deep link from process argv', () => {
    expect(
      extractDeepLinkFromArgv([
        '/Applications/ChatBot.app/Contents/MacOS/Electron',
        '--allow-file-access-from-files',
        'chatbot://invalid/route',
        '  chatbot://join/grp-arch?invite=tok_1  ',
        'chatbot://c/ls8x2k',
      ])
    ).toBe('chatbot://join/grp-arch?invite=tok_1');
  });

  it('returns null when argv contains no valid chatbot deep links', () => {
    expect(extractDeepLinkFromArgv([])).toBeNull();
    expect(
      extractDeepLinkFromArgv([
        'electron',
        'apps/desktop/dist/main.cjs',
        '--inspect',
        'https://example.com',
        'javascript:alert(1)',
        'chatbot://evil/path',
      ])
    ).toBeNull();
  });
});

describe('DeepLinkCoordinator', () => {
  it('captures cold-start argv deep link and drains it once on consumePending', () => {
    const deliver = vi.fn();
    const coordinator = new DeepLinkCoordinator({
      initialArgv: ['electron', 'main.cjs', 'chatbot://c/ls8x2k'],
      canDeliver: () => true,
      deliver,
    });

    expect(deliver).not.toHaveBeenCalled();
    expect(coordinator.consumePending()).toBe('chatbot://c/ls8x2k');
    expect(coordinator.consumePending()).toBeNull();
  });

  it('buffers open-url links before renderer readiness and delivers immediately afterwards', () => {
    const deliver = vi.fn();
    const coordinator = new DeepLinkCoordinator({
      canDeliver: () => true,
      deliver,
    });

    const coldResult = coordinator.receive('  chatbot://invite/code-1  ');
    expect(coldResult).toEqual({
      accepted: true,
      delivered: false,
      url: 'chatbot://invite/code-1',
    });
    expect(deliver).not.toHaveBeenCalled();

    expect(coordinator.consumePending()).toBe('chatbot://invite/code-1');

    const warmResult = coordinator.receive('chatbot://join?code=code-2');
    expect(warmResult).toEqual({
      accepted: true,
      delivered: true,
      url: 'chatbot://join?code=code-2',
    });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith('chatbot://join?code=code-2');
  });

  it('re-buffers deep links after reload or destroyed renderer until consumePending is called again', () => {
    let sinkAvailable = true;
    const deliver = vi.fn();
    const coordinator = new DeepLinkCoordinator({
      canDeliver: () => sinkAvailable,
      deliver,
    });

    expect(coordinator.consumePending()).toBeNull();

    // Sink unavailable while ready -> buffer instead of dropping
    sinkAvailable = false;
    expect(coordinator.receive('chatbot://c/card-1')).toEqual({
      accepted: true,
      delivered: false,
      url: 'chatbot://c/card-1',
    });
    expect(deliver).not.toHaveBeenCalled();

    // Renderer reloads -> mark unready, then new deep link replaces pending
    sinkAvailable = true;
    coordinator.markRendererUnready();
    expect(coordinator.receive('chatbot://c/card-2')).toEqual({
      accepted: true,
      delivered: false,
      url: 'chatbot://c/card-2',
    });
    expect(deliver).not.toHaveBeenCalled();

    // Renderer finishes reload and consumes pending
    expect(coordinator.consumePending()).toBe('chatbot://c/card-2');

    // Warm delivery resumes
    expect(coordinator.receive('chatbot://join/grp-1')).toEqual({
      accepted: true,
      delivered: true,
      url: 'chatbot://join/grp-1',
    });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith('chatbot://join/grp-1');
  });

  it('ignores invalid URLs without delivering or overwriting a pending valid URL', () => {
    const deliver = vi.fn();
    const coordinator = new DeepLinkCoordinator({
      initialArgv: ['electron', 'chatbot://join/valid-1'],
      canDeliver: () => true,
      deliver,
    });

    expect(coordinator.receive('javascript:alert(1)')).toEqual({
      accepted: false,
      delivered: false,
      url: null,
    });
    expect(coordinator.receive('chatbot://evil/nope')).toEqual({
      accepted: false,
      delivered: false,
      url: null,
    });
    expect(deliver).not.toHaveBeenCalled();
    expect(coordinator.consumePending()).toBe('chatbot://join/valid-1');
  });
});
