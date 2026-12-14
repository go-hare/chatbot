import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyCardCode,
  classifyInviteCode,
  fetchCardPreview,
  fetchInvitePreview,
  normalizeCardCode,
  normalizeInviteCode,
  parseInviteInput,
  resolveInviteTarget,
  sanitizeSafeCode,
} from './invite-preview';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sanitizeSafeCode', () => {
  it('blocks path traversal, encoded traversal, unsafe chars, and overlong tokens', () => {
    const invalidInputs = [
      '',
      '   ',
      'a',
      '.',
      '..',
      '%2e%2e',
      '%252e%252e',
      '%25252e%25252e',
      '%2525252e%2525252e',
      'a/b',
      'a\\b',
      'a%2fb',
      'a%252fb',
      'abc%ZZ',
      'abc def',
      'abc\nxyz',
      'abc\u0000def',
      '<script>',
      'code"quote',
      "code'quote",
      'code?query',
      'code%23hash',
      '#only-fragment',
      'a'.repeat(65),
    ];

    for (const input of invalidInputs) {
      expect(sanitizeSafeCode(input), input).toBe('');
    }
  });

  it('strips trailing copy-paste punctuation and raw #fragment while enforcing length cap', () => {
    expect(sanitizeSafeCode('INV-8X4K2P。')).toBe('INV-8X4K2P');
    expect(sanitizeSafeCode('GRP-ABCDEF,')).toBe('GRP-ABCDEF');
    expect(sanitizeSafeCode('INV-8X4K2P」')).toBe('INV-8X4K2P');
    expect(sanitizeSafeCode('INV-8X4K2P#section')).toBe('INV-8X4K2P');
    expect(sanitizeSafeCode('ab')).toBe('ab');
    expect(sanitizeSafeCode('a'.repeat(64))).toBe('a'.repeat(64));
  });
});

describe('normalizeInviteCode / normalizeCardCode / parseInviteInput', () => {
  it('blocks path traversal across raw inputs, paths, and query params', () => {
    const traversalInputs = [
      '..',
      '.',
      '%2e%2e',
      '%252e%252e',
      '/join/%2e%2e',
      '/join/%252e%252e',
      '/join/..',
      '/c/%2e%2e',
      'x?invite=..',
      'x?code=%252e%252e',
      'https://site.example/join/../../etc/passwd',
    ];

    for (const input of traversalInputs) {
      expect(normalizeInviteCode(input), `invite:${input}`).toBe('');
      expect(normalizeCardCode(input), `card:${input}`).toBe('');
      expect(parseInviteInput(input), `parse:${input}`).toBeNull();
    }
  });

  it('blocks protocol injection and unrelated URLs', () => {
    const blockedInputs = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'javascript%3Aalert(1)',
      'file:///etc/passwd',
      'data:text/html,hi',
      'mailto:user@example.com',
      'https://evil.com/unrelated/path',
      'https://evil.com/foo/bar/baz',
      'ftp://evil.com/join/INV-8X4K2P',
    ];

    for (const input of blockedInputs) {
      expect(normalizeInviteCode(input), `invite:${input}`).toBe('');
      expect(normalizeCardCode(input), `card:${input}`).toBe('');
      expect(parseInviteInput(input), `parse:${input}`).toBeNull();
    }
  });

  it('rejects codes exceeding 64 characters', () => {
    const overlong = 'a'.repeat(65);
    expect(normalizeInviteCode(overlong)).toBe('');
    expect(normalizeCardCode(overlong)).toBe('');
    expect(parseInviteInput(overlong)).toBeNull();
    expect(normalizeInviteCode(`https://site.example/join/${overlong}`)).toBe('');
  });

  it('strips copy-paste trailing punctuation and normalizes INV/GRP codes to uppercase', () => {
    expect(normalizeInviteCode('http://localhost:3000/join/INV-8X4K2P。')).toBe(
      'INV-8X4K2P',
    );
    expect(normalizeInviteCode('http://localhost:3000/join/inv-8x4k2p。')).toBe(
      'INV-8X4K2P',
    );
    expect(normalizeInviteCode('GRP-ABCDEF,')).toBe('GRP-ABCDEF');
    expect(normalizeInviteCode('grp-ab_12-cd!')).toBe('GRP-AB_12-CD');
    expect(parseInviteInput('http://localhost:3000/join/inv-8x4k2p。')).toEqual({
      target: 'invite',
      code: 'INV-8X4K2P',
    });
    expect(parseInviteInput('grp-abcdef,')).toEqual({
      target: 'invite',
      code: 'GRP-ABCDEF',
    });
  });

  it('enforces route-first precedence and classifies card / invite inputs accurately', () => {
    expect(
      normalizeCardCode('https://site.example/c/u-ls8x2k?code=INV-123456'),
    ).toBe('u-ls8x2k');
    expect(
      normalizeInviteCode('https://site.example/c/u-ls8x2k?code=INV-123456'),
    ).toBe('');
    expect(
      parseInviteInput('/c/u-ls8x2k?code=INV-123456'),
    ).toEqual({
      target: 'card',
      code: 'u-ls8x2k',
    });

    expect(
      normalizeInviteCode('https://site.example/join/INV-123456?code=u-ls8x2k'),
    ).toBe('INV-123456');
    expect(
      normalizeCardCode('https://site.example/join/INV-123456?code=u-ls8x2k'),
    ).toBe('');
    expect(
      parseInviteInput('https://site.example/join/INV-123456?code=u-ls8x2k'),
    ).toEqual({
      target: 'invite',
      code: 'INV-123456',
    });

    expect(parseInviteInput('?code=ag-cl9x')).toEqual({
      target: 'card',
      code: 'ag-cl9x',
    });
    expect(
      parseInviteInput('https://site.example/join?invite=https://site.example/c/ag-cl9x'),
    ).toEqual({
      target: 'card',
      code: 'ag-cl9x',
    });
    expect(parseInviteInput('ls8x2k')).toEqual({
      target: 'card',
      code: 'ls8x2k',
    });
    expect(parseInviteInput('chatbot://c?code=ls8x2k')).toEqual({
      target: 'card',
      code: 'ls8x2k',
    });
    expect(parseInviteInput('chatbot://invite?code=inv-1234')).toEqual({
      target: 'invite',
      code: 'INV-1234',
    });
  });

  it('aligns invite classification regexes with shared domain format', () => {
    expect(classifyInviteCode('INV-A1_B2-C3')).toBe('workspace');
    expect(classifyInviteCode('GRP-A1_B2-C3')).toBe('group');
    expect(classifyInviteCode('INV-123')).toBe('workspace');
    expect(classifyInviteCode('GRP-123')).toBe('group');
    expect(classifyInviteCode('INV-12')).toBe('unknown');
    expect(classifyCardCode('ag-cl9x')).toBe('agent');
    expect(classifyCardCode('u-ls8x2k')).toBe('human');
    expect(resolveInviteTarget('..', undefined, undefined)).toBe('');
  });
});

describe('fetchInvitePreview and fetchCardPreview', () => {
  it('returns not_found immediately without calling fetch for invalid or traversal inputs', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    for (const bad of ['..', '%2e%2e', '%252e%252e', '/join/%2e%2e', 'x?invite=..', 'javascript:alert(1)']) {
      expect(await fetchInvitePreview(bad)).toEqual({ status: 'not_found', code: '' });
      expect(await fetchCardPreview(bad)).toEqual({ status: 'not_found', code: '' });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('handles HTTP 200, 404, 410, 500, timeout/network errors, and non-200 envelope codes for invites', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        code: 200,
        data: {
          kind: 'workspace',
          code: 'INV-8X4K2P',
          valid: true,
          expired: false,
          name: 'Core Team',
          memberCount: 12,
        },
      }),
    });
    const okResult = await fetchInvitePreview('inv-8x4k2p');
    expect(okResult).toEqual({
      status: 'ok',
      preview: {
        kind: 'workspace',
        code: 'INV-8X4K2P',
        valid: true,
        expired: false,
        expiresAt: undefined,
        workspaceId: undefined,
        groupId: undefined,
        name: 'Core Team',
        description: undefined,
        avatar: undefined,
        memberCount: 12,
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/v1\/invites\/INV-8X4K2P$/),
      expect.objectContaining({ cache: 'no-store' }),
    );

    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
    expect(await fetchInvitePreview('INV-404000')).toEqual({
      status: 'not_found',
      code: 'INV-404000',
    });

    fetchMock.mockResolvedValueOnce({ ok: false, status: 410 });
    expect(await fetchInvitePreview('GRP-410000')).toEqual({
      status: 'not_found',
      code: 'GRP-410000',
    });

    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    expect(await fetchInvitePreview('INV-500000')).toEqual({
      status: 'unavailable',
      code: 'INV-500000',
      inferredKind: 'workspace',
    });

    fetchMock.mockRejectedValueOnce(new Error('network timeout'));
    expect(await fetchInvitePreview('GRP-999999')).toEqual({
      status: 'unavailable',
      code: 'GRP-999999',
      inferredKind: 'group',
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ code: 404, message: 'Invite not found', data: null }),
    });
    expect(await fetchInvitePreview('INV-404ENV')).toEqual({
      status: 'not_found',
      code: 'INV-404ENV',
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ code: 410, message: 'Invite expired' }),
    });
    expect(await fetchInvitePreview('INV-410ENV')).toEqual({
      status: 'not_found',
      code: 'INV-410ENV',
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ code: 503, message: 'Service unavailable' }),
    });
    expect(await fetchInvitePreview('INV-503ENV')).toEqual({
      status: 'unavailable',
      code: 'INV-503ENV',
      inferredKind: 'workspace',
    });
  });

  it('handles HTTP 200, 404, 410, 500, timeout/network errors, and non-200 envelope codes for cards', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        data: {
          cardCode: 'ag-cl9x',
          valid: true,
          kind: 'agent',
          name: 'Claude Reviewer',
          platform: 'claude',
        },
      }),
    });
    expect(await fetchCardPreview('ag-cl9x')).toEqual({
      status: 'ok',
      preview: {
        cardCode: 'ag-cl9x',
        valid: true,
        kind: 'agent',
        name: 'Claude Reviewer',
        avatar: undefined,
        badge: undefined,
        platform: 'claude',
      },
    });

    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
    expect(await fetchCardPreview('u-missing')).toEqual({
      status: 'not_found',
      code: 'u-missing',
    });

    fetchMock.mockResolvedValueOnce({ ok: false, status: 410 });
    expect(await fetchCardPreview('u-gone')).toEqual({
      status: 'not_found',
      code: 'u-gone',
    });

    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    expect(await fetchCardPreview('u-err500')).toEqual({
      status: 'unavailable',
      code: 'u-err500',
      inferredKind: 'human',
    });

    fetchMock.mockRejectedValueOnce(new DOMException('Aborted', 'TimeoutError'));
    expect(await fetchCardPreview('ag-timeout')).toEqual({
      status: 'unavailable',
      code: 'ag-timeout',
      inferredKind: 'agent',
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ code: 400, message: 'Invalid card' }),
    });
    expect(await fetchCardPreview('ls8x2k')).toEqual({
      status: 'not_found',
      code: 'ls8x2k',
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ code: 500, message: 'Internal error' }),
    });
    expect(await fetchCardPreview('ls8x2k')).toEqual({
      status: 'unavailable',
      code: 'ls8x2k',
      inferredKind: 'unknown',
    });
  });
});
