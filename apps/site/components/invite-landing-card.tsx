'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Laptop,
  MessageSquareMore,
  Users,
} from 'lucide-react';
import {
  buildDesktopInviteUrl,
  buildWebInviteUrl,
  classifyInviteCode,
  formatExpiryHint,
  type InferredInviteKind,
  type InvitePreviewResult,
} from '@/lib/invite-preview';
import { appName } from '@/lib/shared';

interface InviteLandingCardProps {
  readonly result: InvitePreviewResult;
}

function getKindLabel(kind: InferredInviteKind): string {
  if (kind === 'workspace') return '组织空间邀请';
  if (kind === 'group') return '群聊邀请';
  return `${appName} 邀请链接`;
}

function getFallbackTitle(kind: InferredInviteKind): string {
  if (kind === 'workspace') return `加入 ${appName} 组织空间`;
  if (kind === 'group') return `加入 ${appName} 群聊`;
  return `加入 ${appName} 协作工作台`;
}

function getFallbackDescription(kind: InferredInviteKind): string {
  if (kind === 'workspace') {
    return '与团队真人同事和本地 AI Agent 在同一个组织空间协作，共享群聊、知识库与跨空间看板。';
  }
  if (kind === 'group') {
    return '打开桌面端或网页版即可确认加入该群聊，与真人同事及多位本地 Agent 同屏协作。';
  }
  return '选择在桌面端或网页版工作台打开此邀请链接，完成身份确认并加入协作。';
}

function toSafeCssUrl(url: string): string {
  const sanitized = url.replace(/[()'"\\]/g, (char) => encodeURIComponent(char));
  return `url("${sanitized}")`;
}

export function InviteLandingCard({ result }: InviteLandingCardProps) {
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

  const code = result.status === 'ok' ? result.preview.code : result.code;
  const kind: InferredInviteKind =
    result.status === 'ok'
      ? result.preview.kind
      : result.status === 'unavailable'
        ? result.inferredKind
        : classifyInviteCode(result.code);

  const isExpired = result.status === 'ok' && result.preview.expired;
  const isInvalid =
    result.status === 'not_found' ||
    (result.status === 'ok' && (!result.preview.valid || result.preview.expired));
  const isVerifiedValid =
    result.status === 'ok' && result.preview.valid && !result.preview.expired;
  const isUnrecognizedUnavailable =
    result.status === 'unavailable' && result.inferredKind === 'unknown';

  const preview = result.status === 'ok' ? result.preview : null;
  const title = preview?.name ?? getFallbackTitle(kind);
  const description = preview?.description ?? getFallbackDescription(kind);
  const expiryHint = formatExpiryHint(preview?.expiresAt);
  const memberCount = preview?.memberCount;
  const avatar = preview?.avatar;

  const outerPastelClass =
    isInvalid || isUnrecognizedUnavailable
      ? 'bg-[var(--cb-pastel-peach)]'
      : kind === 'group'
        ? 'bg-[var(--cb-pastel-sky)]'
        : 'bg-[var(--cb-pastel-lavender)]';

  const iconTintClass = isUnrecognizedUnavailable
    ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
    : kind === 'group'
      ? 'bg-[var(--cb-brand-human-soft)] text-[var(--cb-brand-human)]'
      : 'bg-[var(--cb-brand-violet-soft)] text-[var(--cb-brand-violet)]';

  const desktopUrl = buildDesktopInviteUrl(code);
  const webUrl = buildWebInviteUrl(code);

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
            {/* Top eyebrow & status pills */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
                {kind === 'group' ? (
                  <MessageSquareMore className="h-3.5 w-3.5 text-[var(--cb-brand-human)]" />
                ) : (
                  <Building2 className="h-3.5 w-3.5 text-[var(--cb-brand-violet)]" />
                )}
                <span>{getKindLabel(kind)}</span>
              </span>

              {isVerifiedValid ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-status-online-bg)] px-3 py-1 text-[12px] font-medium text-[var(--cb-status-online-ink)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--cb-status-online)]" />
                  <span>邀请有效</span>
                </span>
              ) : isInvalid ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-status-muted-bg)] px-3 py-1 text-[12px] font-medium text-[var(--cb-status-muted-ink)]">
                  <AlertCircle className="h-3.5 w-3.5" />
                  <span>{isExpired ? '已过期' : '邀请已失效'}</span>
                </span>
              ) : isUnrecognizedUnavailable ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/12 px-3 py-1 text-[12px] font-medium text-amber-700 dark:text-amber-300">
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  <span>无法识别或暂不可用</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cb-status-online-bg)] px-3 py-1 text-[12px] font-medium text-[var(--cb-status-online-ink)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--cb-status-online)]" />
                  <span>已识别链接</span>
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
                      该邀请链接无效、已重置或已过期
                    </h1>
                    {preview?.name && (
                      <p className="mt-1 text-[13.5px] font-medium text-[var(--cb-ink-secondary)]">
                        原目标：{preview.name}
                      </p>
                    )}
                    <p className="mt-2.5 text-[14.5px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                      邀请链接可能已被管理员重置、超过有效期，或复制时缺少部分字符。请联系空间或群聊管理员重新发送新的邀请链接。
                    </p>
                  </div>
                </div>

                {code && (
                  <div className="mt-6 flex items-center justify-between gap-3 rounded-[16px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--cb-ink-subtle)]">
                        当前邀请码
                      </div>
                      <code className="mt-0.5 block truncate font-mono text-[14px] font-semibold text-[var(--cb-ink-muted)] line-through">
                        {code}
                      </code>
                    </div>
                    {expiryHint && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--cb-status-muted-bg)] px-2.5 py-1 text-[11.5px] text-[var(--cb-status-muted-ink)]">
                        <Clock className="h-3 w-3" />
                        <span>已于 {expiryHint} 过期</span>
                      </span>
                    )}
                  </div>
                )}

                <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                  <Link
                    href="/join"
                    className="cb-cta-shadow inline-flex h-[48px] flex-1 items-center justify-center gap-2 rounded-full bg-[var(--cb-surface-inverse)] px-6 text-[14.5px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
                  >
                    <KeyRound className="h-4 w-4" />
                    <span>输入新的邀请码</span>
                  </Link>
                  <Link
                    href="/"
                    className="cb-cta-secondary-shadow inline-flex h-[48px] flex-1 items-center justify-center gap-2 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] px-6 text-[14.5px] font-medium text-[var(--cb-ink)] transition hover:bg-[var(--cb-surface-muted)]"
                  >
                    <ArrowLeft className="h-4 w-4 text-[var(--cb-ink-secondary)]" />
                    <span>返回官网首页</span>
                  </Link>
                </div>

                <div className="mt-5 flex items-center justify-center border-t border-[var(--cb-line-subtle)] pt-4 text-[13px] text-[var(--cb-ink-muted)]">
                  <Link
                    href="/#download"
                    className="inline-flex items-center gap-1.5 font-medium text-[var(--cb-ink-secondary)] transition hover:text-[var(--cb-ink)]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>尚未安装客户端？下载 {appName} 桌面端</span>
                  </Link>
                </div>
              </div>
            ) : (
              <div className="mt-6">
                {/* Identity header */}
                <div className="flex items-start gap-4">
                  <div
                    className={`relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-[18px] ring-1 ring-[var(--cb-line)] ${iconTintClass}`}
                  >
                    {isUnrecognizedUnavailable ? (
                      <AlertCircle className="h-6 w-6" />
                    ) : kind === 'group' ? (
                      <MessageSquareMore className="h-6 w-6" />
                    ) : (
                      <Building2 className="h-6 w-6" />
                    )}
                    {avatar && (
                      <span
                        role="img"
                        aria-label={title}
                        className="absolute inset-0 bg-cover bg-center"
                        style={{ backgroundImage: toSafeCssUrl(avatar) }}
                      />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <h1 className="text-[23px] font-bold tracking-[-0.025em] text-[var(--cb-ink)] sm:text-[28px] sm:leading-[1.22]">
                      {title}
                    </h1>
                    <p className="mt-2 text-[14.5px] leading-[1.7] text-[var(--cb-ink-secondary)]">
                      {description}
                    </p>
                  </div>
                </div>

                {/* Metadata pills */}
                {(memberCount !== undefined || expiryHint) && (
                  <div className="mt-5 flex flex-wrap items-center gap-2">
                    {memberCount !== undefined && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-3 py-1 text-[12.5px] font-medium text-[var(--cb-ink-strong)]">
                        <Users className="h-3.5 w-3.5 text-[var(--cb-ink-muted)]" />
                        <span>{memberCount} 位成员</span>
                      </span>
                    )}
                    {expiryHint && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-3 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
                        <Clock className="h-3.5 w-3.5 text-[var(--cb-ink-muted)]" />
                        <span>有效期至 {expiryHint}</span>
                      </span>
                    )}
                  </div>
                )}

                {/* Monospace code box + copy */}
                <div className="mt-6 flex items-center justify-between gap-3 rounded-[16px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-[var(--cb-ink-subtle)]">
                      邀请码
                    </div>
                    <code className="mt-0.5 block truncate font-mono text-[15px] font-semibold tracking-wide text-[var(--cb-ink)]">
                      {code}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    aria-label={`复制邀请码 ${code}`}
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
                        <span>复制邀请码</span>
                      </>
                    )}
                  </button>
                </div>

                {result.status === 'unavailable' && (
                  <p className="mt-3 text-[12.5px] leading-[1.6] text-[var(--cb-ink-muted)]">
                    {isUnrecognizedUnavailable
                      ? '无法识别该邀请码或服务暂不可用，请核对邀请码是否完整，或稍后在桌面端与网页版重试。'
                      : '当前未能拉取实时预览详情，已根据邀请码格式识别链接，可直接唤起桌面端或网页版完成加入。'}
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
                    <span>在 {appName} 桌面端打开</span>
                  </button>

                  {launchedDesktop && (
                    <div
                      role="status"
                      className="rounded-[16px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-4 py-3 text-[13px] leading-[1.65] text-[var(--cb-ink-secondary)]"
                    >
                      如果没有自动弹出客户端，请确认已安装 {appName} 桌面端，或直接点击下方「在网页版打开」。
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
                    <ExternalLink className="h-4 w-4 text-[var(--cb-ink-secondary)]" />
                    <span>在网页版工作台打开</span>
                  </a>
                </div>

                {/* Footer links */}
                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--cb-line-subtle)] pt-4 text-[12.5px] text-[var(--cb-ink-muted)]">
                  <Link
                    href="/join"
                    className="inline-flex items-center gap-1.5 transition hover:text-[var(--cb-ink)]"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>输入其他邀请码</span>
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
