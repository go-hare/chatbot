'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { ChatbotLogo } from '@/components/chatbot-logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { appName, macDownloadUrl, winDownloadUrl } from '@/lib/shared';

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
