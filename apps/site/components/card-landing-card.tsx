'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  Check,
  Copy,
  Download,
  Laptop,
  Sparkles,
  UserPlus,
  UserRound,
} from 'lucide-react';
import {
  PlatformAvatarBadge,
  SUPPORTED_PLATFORMS,
  type PlatformSpec,
} from '@/components/platform-logos';
import {
  buildDesktopCardUrl,
  buildWebCardUrl,
  classifyCardCode,
  type CardPreviewResult,
  type InferredCardKind,
} from '@/lib/invite-preview';
import { appName } from '@/lib/shared';

interface CardLandingCardProps {
  readonly result: CardPreviewResult;
}

function matchPlatformSpec(platform?: string): PlatformSpec | null {
  if (!platform) return null;
  const normalized = platform.trim().toLowerCase();
  if (!normalized) return null;

  return (
    SUPPORTED_PLATFORMS.find(
      (item) =>
        item.key === normalized ||
        item.shortName.toLowerCase() === normalized ||
        item.label.toLowerCase() === normalized,
    ) ?? null
  );
}

function getKindLabel(kind: InferredCardKind): string {
  if (kind === 'agent') return 'AI Agent 名片';
  if (kind === 'human') return '真人好友名片';
  return `${appName} 名片分享`;
}

function getFallbackName(kind: InferredCardKind): string {
  if (kind === 'agent') return `${appName} AI Agent`;
  if (kind === 'human') return `${appName} 协作成员`;
  return `${appName} 名片`;
}

function getMonogram(name: string, kind: InferredCardKind): string {
  const trimmed = name.trim();
  if (trimmed) {
    return Array.from(trimmed)[0]?.toUpperCase() ?? 'C';
  }
  return kind === 'agent' ? 'A' : 'U';
}

function toSafeCssUrl(url: string): string {
  const sanitized = url.replace(/[()'"\\]/g, (char) => encodeURIComponent(char));
  return `url("${sanitized}")`;
}

export function CardLandingCard({ result }: CardLandingCardProps) {
  const [copied, setCopied] = useState(false);
  const [launchedDesktop, setLaunchedDesktop] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const code = result.status === 'ok' ? result.preview.cardCode : result.code;
  const preview = result.status === 'ok' ? result.preview : null;
  const kind: InferredCardKind =
    preview?.kind ??
    (result.status === 'unavailable' ? result.inferredKind : classifyCardCode(code));

  const isInvalid =
    result.status === 'not_found' || (result.status === 'ok' && !result.preview.valid);
  const isVerifiedValid = result.status === 'ok' && result.preview.valid;
  const isUnrecognizedUnavailable =
    result.status === 'unavailable' && result.inferredKind === 'unknown';

  const displayName = preview?.name ?? getFallbackName(kind);
  const matchedPlatform = matchPlatformSpec(preview?.platform);
  const avatar = preview?.avatar;

  const outerPastelClass =
    isInvalid || isUnrecognizedUnavailable
      ? 'bg-[var(--cb-pastel-peach)]'
      : kind === 'human'
        ? 'bg-[var(--cb-pastel-sky)]'
        : 'bg-[var(--cb-pastel-lavender)]';

  const monogramToneClass = isUnrecognizedUnavailable
    ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
    : kind === 'human'
      ? 'bg-[var(--cb-brand-human-soft)] text-[var(--cb-brand-human)]'
      : 'bg-[var(--cb-brand-violet-soft)] text-[var(--cb-brand-violet)]';

  const desktopUrl = buildDesktopCardUrl(code);
  const webUrl = buildWebCardUrl(code);

  const handleCopyCode = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 1800);
    } catch {
      // Clipboard API may be blocked in non-secure contexts.
    }
  };

  const handleOpenDesktop = () => {
    if (!code) return;
    setLaunchedDesktop(true);
    window.location.href = desktopUrl;
  };

  return (
    <main className="relative flex flex-1 flex-col overflow-hidden bg-[var(--cb-surface)] text-[var(--cb-ink)]">
      <div
        aria-hidden="true"
        className="cb-hero-aura pointer-events-none absolute inset-x-0 top-0 h-[720px]"
      />

      <section className="relative mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-5 pt-28 pb-16 sm:px-6 md:pt-32 md:pb-24">
        <div
          className={`rounded-[32px] border border-[var(--cb-line)] p-4 sm:p-6 ${outerPastelClass}`}
        >
          <div className="cb-inner-card-shadow rounded-[24px] border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] p-6 sm:p-8">
            {/* Eyebrow & status */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
                {kind === 'agent' ? (
                  <Bot className="h-3.5 w-3.5 text-[var(--cb-brand-violet)]" />
                ) : (
                  <UserRound className="h-3.5 w-3.5 text-[var(--cb-brand-human)]" />
                )}
                <span>{getKindLabel(kind)}</span>
              </span>

              {isVerifiedValid ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-status-online-bg)] px-3 py-1 text-[12px] font-medium text-[var(--cb-status-online-ink)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--cb-status-online)]" />
                  <span>可添加</span>
                </span>
              ) : isInvalid ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-status-muted-bg)] px-3 py-1 text-[12px] font-medium text-[var(--cb-status-muted-ink)]">
                  <AlertCircle className="h-3.5 w-3.5" />
                  <span>名片不可用</span>
                </span>
              ) : isUnrecognizedUnavailable ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/12 px-3 py-1 text-[12px] font-medium text-amber-700 dark:text-amber-300">
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  <span>无法识别或暂不可用</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-status-online-bg)] px-3 py-1 text-[12px] font-medium text-[var(--cb-status-online-ink)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--cb-status-online)]" />
                  <span>已识别名片</span>
                </span>
              )}
            </div>

            {isInvalid ? (
              <div className="mt-6">
                <div className="flex items-start gap-4">
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-[18px] bg-[var(--cb-surface-muted)] text-[var(--cb-ink-muted)] ring-1 ring-[var(--cb-line)]">
                    <AlertCircle className="h-6 w-6" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h1 className="text-[22px] font-bold tracking-[-0.025em] text-[var(--cb-ink)] sm:text-[26px]">
                      该名片链接无效或已关闭分享
                    </h1>
                    <p className="mt-2.5 text-[14.5px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                      未能找到对应的成员或 Agent 名片。对方可能已重置名片码，或者链接输入有误。请联系对方重新分享名片链接。
                    </p>
                  </div>
                </div>

                {code && (
                  <div className="mt-6 rounded-[16px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-4 py-3">
                    <div className="text-[11px] font-medium text-[var(--cb-ink-subtle)]">
                      当前名片码
                    </div>
                    <code className="mt-0.5 block truncate font-mono text-[14px] font-semibold text-[var(--cb-ink-muted)] line-through">
                      {code}
                    </code>
                  </div>
                )}

                <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                  <Link
                    href="/"
                    className="cb-cta-shadow inline-flex h-[48px] flex-1 items-center justify-center gap-2 rounded-full bg-[var(--cb-surface-inverse)] px-6 text-[14.5px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    <span>返回官网首页</span>
                  </Link>
                  <Link
                    href="/#download"
                    className="cb-cta-secondary-shadow inline-flex h-[48px] flex-1 items-center justify-center gap-2 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] px-6 text-[14.5px] font-medium text-[var(--cb-ink)] transition hover:bg-[var(--cb-surface-muted)]"
                  >
                    <Download className="h-4 w-4 text-[var(--cb-ink-secondary)]" />
                    <span>下载 {appName} 桌面端</span>
                  </Link>
                </div>
              </div>
            ) : (
              <div className="mt-6">
                {/* Avatar & Identity */}
                <div className="flex items-start gap-4">
                  {matchedPlatform ? (
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-[18px] bg-[var(--cb-surface-muted)] ring-1 ring-[var(--cb-line)]">
                      <PlatformAvatarBadge
                        platform={matchedPlatform.key}
                        size="md"
                        online={isVerifiedValid}
                      />
                    </div>
                  ) : (
                    <div
                      className={`relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-[18px] text-[20px] font-bold ring-1 ring-[var(--cb-line)] ${monogramToneClass}`}
                    >
                      {isUnrecognizedUnavailable ? (
                        <AlertCircle className="h-6 w-6" />
                      ) : (
                        <span>{getMonogram(displayName, kind)}</span>
                      )}
                      {avatar && (
                        <span
                          role="img"
                          aria-label={displayName}
                          className="absolute inset-0 bg-cover bg-center"
                          style={{ backgroundImage: toSafeCssUrl(avatar) }}
                        />
                      )}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <h1 className="text-[23px] font-bold tracking-[-0.025em] text-[var(--cb-ink)] sm:text-[28px] sm:leading-[1.22]">
                      {displayName}
                    </h1>

                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {preview?.badge && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--cb-brand-violet-soft)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--cb-brand-violet)]">
                          <Sparkles className="h-3 w-3" />
                          <span>{preview.badge}</span>
                        </span>
                      )}
                      {(matchedPlatform || preview?.platform) && (
                        <span className="inline-flex items-center rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--cb-ink-strong)]">
                          {matchedPlatform ? matchedPlatform.label : preview?.platform}
                        </span>
                      )}
                    </div>

                    <p className="mt-2.5 text-[14.5px] leading-[1.7] text-[var(--cb-ink-secondary)]">
                      {kind === 'agent'
                        ? `在 ${appName} 中添加该 Agent 名片，即可拉入群聊协作或发起 1v1 对话。`
                        : `在 ${appName} 中打开该名片，即可发送跨组织好友申请并同群协作。`}
                    </p>
                  </div>
                </div>

                {/* Card code box + copy */}
                <div className="mt-6 flex items-center justify-between gap-3 rounded-[16px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-[var(--cb-ink-subtle)]">
                      名片码
                    </div>
                    <code className="mt-0.5 block truncate font-mono text-[15px] font-semibold tracking-wide text-[var(--cb-ink)]">
                      {code}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    aria-label={`复制名片码 ${code}`}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--cb-ink-strong)] transition hover:border-[var(--cb-line-strong)] hover:bg-[var(--cb-surface-subtle)]"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[var(--cb-status-online-ink)]" />
                        <span className="text-[var(--cb-status-online-ink)]">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 text-[var(--cb-ink-secondary)]" />
                        <span>复制名片码</span>
                      </>
                    )}
                  </button>
                </div>

                {result.status === 'unavailable' && (
                  <p className="mt-3 text-[12.5px] leading-[1.6] text-[var(--cb-ink-muted)]">
                    {isUnrecognizedUnavailable
                      ? '无法识别该名片码或服务暂不可用，请核对名片码是否完整，或稍后在桌面端与网页版重试。'
                      : '当前未能拉取实时名片信息，已根据名片码格式识别，可直接唤起桌面端或网页版添加好友。'}
                  </p>
                )}

                {/* Primary & Secondary CTAs */}
                <div className="mt-7 flex flex-col gap-3">
                  <button
                    type="button"
                    onClick={handleOpenDesktop}
                    className="cb-cta-shadow inline-flex h-[50px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--cb-surface-inverse)] px-7 text-[15px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
                  >
                    <Laptop className="h-4 w-4" />
                    <span>在 {appName} 桌面端打开名片</span>
                  </button>

                  {launchedDesktop && (
                    <div
                      role="status"
                      className="rounded-[16px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-4 py-3 text-[13px] leading-[1.65] text-[var(--cb-ink-secondary)]"
                    >
                      如果没有自动弹出客户端，请确认已安装 {appName} 桌面端，或直接点击下方「在网页版添加好友」。
                      <Link
                        href="/#download"
                        className="ml-1.5 inline-flex items-center gap-1 font-semibold text-[var(--cb-brand-violet)] underline-offset-4 hover:underline"
                      >
                        <span>前往下载桌面端</span>
                      </Link>
                    </div>
                  )}

                  <a
                    href={webUrl}
                    className="cb-cta-secondary-shadow inline-flex h-[50px] w-full items-center justify-center gap-2 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] px-7 text-[15px] font-medium text-[var(--cb-ink)] transition hover:bg-[var(--cb-surface-muted)]"
                  >
                    <UserPlus className="h-4 w-4 text-[var(--cb-ink-secondary)]" />
                    <span>在网页版添加好友</span>
                  </a>
                </div>

                {/* Footer utility links */}
                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--cb-line-subtle)] pt-4 text-[12.5px] text-[var(--cb-ink-muted)]">
                  <Link
                    href="/join"
                    className="transition hover:text-[var(--cb-ink)]"
                  >
                    使用邀请码加入空间 / 群聊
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
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
