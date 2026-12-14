'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Building2,
  Download,
  KeyRound,
  Link2,
  MessageSquareMore,
  UserRound,
} from 'lucide-react';
import {
  classifyCardCode,
  classifyInviteCode,
  parseInviteInput,
} from '@/lib/invite-preview';
import { appName } from '@/lib/shared';

function describeParsedInput(raw: string): {
  readonly label: string;
  readonly tone: 'violet' | 'human' | 'neutral';
  readonly code: string;
} | null {
  const parsed = parseInviteInput(raw);
  if (!parsed) return null;

  if (parsed.target === 'card') {
    const kind = classifyCardCode(parsed.code);
    return {
      label: kind === 'agent' ? '已识别为 AI Agent 名片' : '已识别为名片链接',
      tone: kind === 'agent' ? 'violet' : 'human',
      code: parsed.code,
    };
  }

  const inviteKind = classifyInviteCode(parsed.code);
  if (inviteKind === 'workspace') {
    return {
      label: '已识别为组织空间邀请',
      tone: 'violet',
      code: parsed.code,
    };
  }
  if (inviteKind === 'group') {
    return {
      label: '已识别为群聊邀请',
      tone: 'human',
      code: parsed.code,
    };
  }
  return {
    label: '将作为邀请码打开',
    tone: 'neutral',
    code: parsed.code,
  };
}

export function InviteCodeEntry() {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const recognized = describeParsedInput(value);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parseInviteInput(value);
    if (!parsed) {
      setError('请输入邀请码，或粘贴完整的 ChatBot 邀请 / 名片链接。');
      return;
    }

    setError(null);
    const destination =
      parsed.target === 'card'
        ? `/c/${encodeURIComponent(parsed.code)}`
        : `/join/${encodeURIComponent(parsed.code)}`;
    router.push(destination);
  };

  return (
    <main className="relative flex flex-1 flex-col overflow-hidden bg-[var(--cb-surface)] text-[var(--cb-ink)]">
      <div
        aria-hidden="true"
        className="cb-hero-aura pointer-events-none absolute inset-x-0 top-0 h-[720px]"
      />

      <section className="relative mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-5 pt-28 pb-16 sm:px-6 md:pt-32 md:pb-24">
        <div className="rounded-[32px] border border-[var(--cb-line)] bg-[var(--cb-pastel-lavender)] p-4 sm:p-6">
          <div className="cb-inner-card-shadow rounded-[24px] border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
                <Link2 className="h-3.5 w-3.5 text-[var(--cb-brand-violet)]" />
                <span>链接识别入口</span>
              </span>
              <span className="text-[12px] text-[var(--cb-ink-muted)]">
                支持 INV / GRP 邀请码与名片链接
              </span>
            </div>

            <div className="mt-6">
              <h1 className="text-[24px] font-bold tracking-[-0.025em] text-[var(--cb-ink)] sm:text-[30px] sm:leading-[1.2]">
                输入邀请码或粘贴邀请链接
              </h1>
              <p className="mt-2.5 text-[14.5px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                粘贴同事或管理员发来的 {appName} 组织空间邀请、群聊邀请或好友名片链接，我们将自动识别并为你准备桌面端与网页版直达入口。
              </p>
            </div>

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="invite-code-input"
                  className="mb-2 block text-[12.5px] font-medium text-[var(--cb-ink-strong)]"
                >
                  邀请码 / 分享链接
                </label>
                <div className="relative">
                  <KeyRound
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-[var(--cb-ink-subtle)]"
                  />
                  <input
                    id="invite-code-input"
                    type="text"
                    value={value}
                    onChange={(event) => {
                      setValue(event.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="例如 INV-8X4K2P、GRP-9M3Q1A 或粘贴完整链接"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-[52px] w-full rounded-[16px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] pr-4 pl-11 font-mono text-[14px] text-[var(--cb-ink)] placeholder:font-sans placeholder:text-[var(--cb-ink-subtle)] transition focus:border-[var(--cb-brand-violet)] focus:bg-[var(--cb-surface-elevated)] focus:outline-none"
                  />
                </div>

                {error && (
                  <p role="alert" className="mt-2 text-[12.5px] font-medium text-[var(--cb-brand-claude)]">
                    {error}
                  </p>
                )}

                {recognized && !error && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[12.5px]">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium ${
                        recognized.tone === 'violet'
                          ? 'bg-[var(--cb-brand-violet-soft)] text-[var(--cb-brand-violet)]'
                          : recognized.tone === 'human'
                            ? 'bg-[var(--cb-brand-human-soft)] text-[var(--cb-brand-human)]'
                            : 'bg-[var(--cb-surface-muted)] text-[var(--cb-ink-secondary)]'
                      }`}
                    >
                      <span>{recognized.label}</span>
                    </span>
                    <code className="font-mono text-[12px] text-[var(--cb-ink-muted)]">
                      {recognized.code}
                    </code>
                  </div>
                )}
              </div>

              <button
                type="submit"
                className="cb-cta-shadow inline-flex h-[50px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--cb-surface-inverse)] px-7 text-[15px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
              >
                <span>识别并继续</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>

            {/* Supported format pills */}
            <div className="mt-7 grid gap-2.5 border-t border-[var(--cb-line-subtle)] pt-5 sm:grid-cols-3">
              <div className="rounded-[14px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-3.5 py-2.5">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--cb-ink)]">
                  <Building2 className="h-3.5 w-3.5 text-[var(--cb-brand-violet)]" />
                  <span>组织空间邀请</span>
                </div>
                <div className="mt-1 font-mono text-[11.5px] text-[var(--cb-ink-muted)]">
                  INV-XXXXXX
                </div>
              </div>
              <div className="rounded-[14px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-3.5 py-2.5">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--cb-ink)]">
                  <MessageSquareMore className="h-3.5 w-3.5 text-[var(--cb-brand-human)]" />
                  <span>群聊邀请</span>
                </div>
                <div className="mt-1 font-mono text-[11.5px] text-[var(--cb-ink-muted)]">
                  GRP-XXXXXX
                </div>
              </div>
              <div className="rounded-[14px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-3.5 py-2.5">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--cb-ink)]">
                  <UserRound className="h-3.5 w-3.5 text-[var(--cb-ink-secondary)]" />
                  <span>好友 / Agent 名片</span>
                </div>
                <div className="mt-1 font-mono text-[11.5px] text-[var(--cb-ink-muted)]">
                  /c/u-xxx · /c/ag-xxx
                </div>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-between text-[12.5px] text-[var(--cb-ink-muted)]">
              <Link href="/" className="transition hover:text-[var(--cb-ink)]">
                返回官网首页
              </Link>
              <Link
                href="/#download"
                className="inline-flex items-center gap-1.5 transition hover:text-[var(--cb-ink)]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>下载 {appName} 桌面端</span>
              </Link>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
