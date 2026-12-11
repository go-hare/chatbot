import {
  DEFAULT_USER_SETTINGS,
  type ThemePreference,
} from '@chatbot/shared-util-domain';

export const THEME_STORAGE_KEY = 'chatbot:theme-preference';

export type ResolvedTheme = 'light' | 'pure-white' | 'dark';

const DARK_SCHEME_QUERY = '(prefers-color-scheme: dark)';

function isThemePreference(value: unknown): value is ThemePreference {
  return (
    value === 'light' ||
    value === 'pure-white' ||
    value === 'system' ||
    value === 'dark'
  );
}

export function normalizeThemePreference(raw: unknown): ThemePreference {
  return isThemePreference(raw) ? raw : DEFAULT_USER_SETTINGS.theme;
}

export function resolveThemePreference(
  pref: ThemePreference,
  prefersDark: boolean
): ResolvedTheme {
  if (pref === 'system') {
    return prefersDark ? 'dark' : 'light';
  }
  return pref;
}

export function readStoredThemePreference(): ThemePreference | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function applyThemeToDocument(pref: ThemePreference): () => void {
  if (typeof document === 'undefined') {
    return () => undefined;
  }

  const normalized = normalizeThemePreference(pref);

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }

  const syncDocumentTheme = (prefersDark: boolean) => {
    const resolved = resolveThemePreference(normalized, prefersDark);
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePreference = normalized;
  };

  if (normalized !== 'system') {
    syncDocumentTheme(false);
    return () => undefined;
  }

  const mql =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(DARK_SCHEME_QUERY)
      : null;

  syncDocumentTheme(Boolean(mql?.matches));

  if (!mql) {
    return () => undefined;
  }

  const handleChange = (event: MediaQueryListEvent) => {
    syncDocumentTheme(event.matches);
  };

  mql.addEventListener('change', handleChange);
  return () => {
    mql.removeEventListener('change', handleChange);
  };
}
