import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  normalizeThemePreference,
  readStoredThemePreference,
  resolveThemePreference,
} from './theme-sync';

function createMockStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function createMockMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  const mql = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn(
      (event: string, listener: (e: MediaQueryListEvent) => void) => {
        if (event === 'change') {
          listeners.add(listener);
        }
      }
    ),
    removeEventListener: vi.fn(
      (event: string, listener: (e: MediaQueryListEvent) => void) => {
        if (event === 'change') {
          listeners.delete(listener);
        }
      }
    ),
  } as unknown as MediaQueryList;

  const setMatches = (nextMatches: boolean) => {
    matches = nextMatches;
    const event = { matches: nextMatches } as MediaQueryListEvent;
    for (const listener of listeners) {
      listener(event);
    }
  };

  return { mql, setMatches, listeners };
}

function stubBrowserGlobals(initialPrefersDark = false) {
  const localStorage = createMockStorage();
  const { mql, setMatches, listeners } =
    createMockMatchMedia(initialPrefersDark);
  const dataset: Record<string, string | undefined> = {};

  vi.stubGlobal('window', {
    localStorage,
    matchMedia: vi.fn(() => mql),
  });
  vi.stubGlobal('document', {
    documentElement: { dataset },
  });

  return { localStorage, dataset, setMatches, listeners };
}

describe('theme-sync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('normalizes valid preferences and falls back to light for unknown values', () => {
    expect(normalizeThemePreference('light')).toBe('light');
    expect(normalizeThemePreference('pure-white')).toBe('pure-white');
    expect(normalizeThemePreference('system')).toBe('system');
    expect(normalizeThemePreference('dark')).toBe('dark');
    expect(normalizeThemePreference('sepia')).toBe('light');
    expect(normalizeThemePreference(null)).toBe('light');
    expect(normalizeThemePreference(undefined)).toBe('light');
  });

  it('resolves explicit preferences directly and system preference from OS scheme', () => {
    expect(resolveThemePreference('light', true)).toBe('light');
    expect(resolveThemePreference('pure-white', true)).toBe('pure-white');
    expect(resolveThemePreference('dark', false)).toBe('dark');
    expect(resolveThemePreference('system', false)).toBe('light');
    expect(resolveThemePreference('system', true)).toBe('dark');
  });

  it('safely no-ops when window or document are unavailable', () => {
    expect(readStoredThemePreference()).toBeNull();
    const cleanup = applyThemeToDocument('dark');
    expect(() => cleanup()).not.toThrow();
  });

  it('reads stored theme preference and ignores invalid values', () => {
    const { localStorage } = stubBrowserGlobals();

    expect(readStoredThemePreference()).toBeNull();

    localStorage.setItem(THEME_STORAGE_KEY, 'pure-white');
    expect(readStoredThemePreference()).toBe('pure-white');

    localStorage.setItem(THEME_STORAGE_KEY, 'invalid-mode');
    expect(readStoredThemePreference()).toBeNull();
  });

  it('applies explicit themes to documentElement and persists preference', () => {
    const { localStorage, dataset } = stubBrowserGlobals();

    const cleanupPureWhite = applyThemeToDocument('pure-white');
    expect(dataset.theme).toBe('pure-white');
    expect(dataset.themePreference).toBe('pure-white');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('pure-white');
    cleanupPureWhite();

    const cleanupDark = applyThemeToDocument('dark');
    expect(dataset.theme).toBe('dark');
    expect(dataset.themePreference).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    cleanupDark();
  });

  it('tracks live prefers-color-scheme changes in system mode and removes listener on cleanup', () => {
    const { dataset, setMatches, listeners } = stubBrowserGlobals(false);

    const cleanup = applyThemeToDocument('system');
    expect(dataset.theme).toBe('light');
    expect(dataset.themePreference).toBe('system');
    expect(listeners.size).toBe(1);

    setMatches(true);
    expect(dataset.theme).toBe('dark');
    expect(dataset.themePreference).toBe('system');

    setMatches(false);
    expect(dataset.theme).toBe('light');

    cleanup();
    expect(listeners.size).toBe(0);

    setMatches(true);
    expect(dataset.theme).toBe('light');
  });
});
