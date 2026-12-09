import { describe, expect, it } from 'vitest';
import { getDesktopBridge } from './desktop-bridge';

describe('getDesktopBridge', () => {
  it('returns a safe browser fallback when window.chatbotDesktop is absent', async () => {
    const bridge = getDesktopBridge();
    const capabilities = bridge.getCapabilities();

    expect(capabilities.isDesktop).toBe(false);
    expect(capabilities.platform).toBe('web');
    expect(capabilities.supportsLocalAgentFallback).toBe(false);

    const consent = await bridge.requestLocalAgentConsent('agent-claude');
    expect(consent.granted).toBe(false);
    expect(consent.reason).toBeTruthy();
  });
});
