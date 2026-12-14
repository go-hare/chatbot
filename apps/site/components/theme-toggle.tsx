'use client';

import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

export function ThemeToggle() {
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    const syncTheme = () => {
      setIsDark(document.documentElement.classList.contains('dark'));
    };
    syncTheme();

    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  const toggleTheme = () => {
    const nextDark = !document.documentElement.classList.contains('dark');
    const nextValue = nextDark ? 'dark' : 'light';
    document.documentElement.classList.toggle('dark', nextDark);
    document.documentElement.style.colorScheme = nextValue;
    try {
      window.localStorage.setItem('theme', nextValue);
    } catch {
      // Ignore storage access failures in restricted browsing contexts.
    }
    setIsDark(nextDark);
  };

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? '切换到浅色丝光模式' : '切换到深色夜光模式'}
      title={isDark ? '切换到浅色模式' : '切换到深色模式'}
      className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] text-[var(--cb-ink-secondary)] transition hover:border-[var(--cb-line-strong)] hover:bg-[var(--cb-surface-muted)] hover:text-[var(--cb-ink)]"
    >
      <Sun className="hidden h-4 w-4 dark:block" />
      <Moon className="block h-4 w-4 dark:hidden" />
    </button>
  );
}
