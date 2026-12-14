'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { ChatbotLogo } from '@/components/chatbot-logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { appName, githubRepoUrl, macDownloadUrl, winDownloadUrl } from '@/lib/shared';

const NAV_ITEMS = [
  { label: '首页', href: '/' },
  { label: '聊天', href: '/#showcase' },
  { label: '核心特性', href: '/#features' },
  { label: '本地架构', href: '/#architecture' },
  { label: '下载', href: '/#download' },
  { label: '文档', href: '/docs' },
] as const;

export function SiteNavbar() {
  const [scrolled, setScrolled] = useState(false);
  const [downloadHref, setDownloadHref] = useState(macDownloadUrl);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)) {
      setDownloadHref(winDownloadUrl);
    }

    const onScroll = () => {
      setScrolled(window.scrollY > 16);
    };

    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={`pointer-events-none fixed inset-x-0 top-0 z-50 px-4 transition-all duration-300 ${
        scrolled ? 'pt-3' : 'pt-0'
      }`}
    >
      <div
        className={`pointer-events-auto mx-auto flex items-center justify-between transition-all duration-300 ${
          scrolled
            ? 'cb-pill-nav-shadow h-[56px] max-w-[940px] rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-glass)] px-5 backdrop-blur-xl'
            : 'h-16 max-w-6xl rounded-none border border-transparent bg-transparent px-2 shadow-none sm:px-4'
        }`}
      >
        <Link
          href="/"
          className="inline-flex items-center gap-2.5 text-[15.5px] font-bold tracking-tight text-[var(--cb-ink)]"
        >
          <ChatbotLogo size={26} />
          <span>{appName}</span>
        </Link>

        <nav
          aria-label="主导航"
          className="hidden items-center gap-6 text-[13.5px] font-medium text-[var(--cb-ink-secondary)] md:flex"
        >
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="transition hover:text-[var(--cb-ink)]"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-2.5">
          <Link
            href="/docs"
            className="inline-flex items-center rounded-full px-3 py-1.5 text-[13px] font-medium text-[var(--cb-ink-secondary)] transition hover:bg-[var(--cb-surface-muted)] hover:text-[var(--cb-ink)] md:hidden"
          >
            文档
          </Link>
          <ThemeToggle />
          <a
            href={githubRepoUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub 仓库"
            title="GitHub"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] text-[var(--cb-ink-secondary)] transition hover:border-[var(--cb-line-strong)] hover:bg-[var(--cb-surface-muted)] hover:text-[var(--cb-ink)]"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="h-4 w-4"
            >
              <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
            </svg>
          </a>
          <a
            href={downloadHref}
            download
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-surface-inverse)] px-4 py-2 text-[13px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>下载桌面端</span>
          </a>
        </div>
      </div>
    </header>
  );
}
