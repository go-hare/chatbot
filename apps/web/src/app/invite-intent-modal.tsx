import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, PlatformBadge } from '@chatbot/shared-ui';
import type {
  CardPreview,
  InviteIntent,
  InvitePreview,
} from '@chatbot/shared-util-domain';
import {
  AlertCircle,
  Bot,
  Building2,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  User,
  UserPlus,
  Users,
} from 'lucide-react';

export interface InviteIntentModalProps {
  readonly intent: InviteIntent | null;
  readonly onClose: () => void;
  readonly onPreviewInvite: (code: string) => Promise<InvitePreview>;
  readonly onPreviewCard: (cardCode: string) => Promise<CardPreview>;
  readonly onConfirmJoinWorkspace: (code: string) => Promise<void>;
  readonly onConfirmJoinGroup: (code: string) => Promise<void>;
  readonly onConfirmSendFriendRequest: (
    cardCode: string
  ) => Promise<{ readonly autoAccepted?: boolean } | void>;
}

type PreviewLoadState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'invite'; readonly preview: InvitePreview }
  | { readonly status: 'card'; readonly preview: CardPreview }
  | { readonly status: 'error'; readonly message: string };

type ActionState = 'idle' | 'submitting' | 'sent' | 'accepted';

function sanitizeAvatarUrl(raw?: string): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? null : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

function formatExpiresAt(iso?: string): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `有效期至 ${yyyy}/${mm}/${dd} ${hh}:${min}`;
}

function resolveIntentCode(intent: InviteIntent): string {
  return intent.kind === 'card' ? intent.cardCode : intent.code;
}

export function InviteIntentModal({
  intent,
  onClose,
  onPreviewInvite,
  onPreviewCard,
  onConfirmJoinWorkspace,
  onConfirmJoinGroup,
  onConfirmSendFriendRequest,
}: InviteIntentModalProps) {
  const [previewState, setPreviewState] = useState<PreviewLoadState>({
    status: 'idle',
  });
  const [actionState, setActionState] = useState<ActionState>('idle');
  const [actionError, setActionError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const loadPreview = useCallback(
    async (target: InviteIntent) => {
      const seq = ++requestSeqRef.current;
      setPreviewState({ status: 'loading' });
      setActionState('idle');
      setActionError(null);

      try {
        if (target.kind === 'card') {
          const preview = await onPreviewCard(target.cardCode);
          if (requestSeqRef.current !== seq) {
            return;
          }
          setPreviewState({ status: 'card', preview });
          return;
        }
        const preview = await onPreviewInvite(target.code);
        if (requestSeqRef.current !== seq) {
          return;
        }
        setPreviewState({ status: 'invite', preview });
      } catch (err) {
        if (requestSeqRef.current !== seq) {
          return;
        }
        const fallback =
          target.kind === 'card'
            ? '无法加载名片信息，请检查链接是否有效'
            : '无法识别该邀请链接，可能已失效或不存在';
        setPreviewState({
          status: 'error',
          message: err instanceof Error && err.message ? err.message : fallback,
        });
      }
    },
    [onPreviewCard, onPreviewInvite]
  );

  useEffect(() => {
    if (!intent) {
      requestSeqRef.current += 1;
      setPreviewState({ status: 'idle' });
      setActionState('idle');
      setActionError(null);
      return;
    }
    void loadPreview(intent);
    return () => {
      requestSeqRef.current += 1;
    };
  }, [intent, loadPreview]);

  const handleConfirm = async () => {
    if (!intent || actionState === 'submitting') {
      return;
    }
    const seq = requestSeqRef.current;
    let terminalState: 'sent' | 'accepted' | null = null;
    setActionState('submitting');
    setActionError(null);
    try {
      if (previewState.status === 'invite') {
        if (previewState.preview.kind === 'workspace') {
          await onConfirmJoinWorkspace(previewState.preview.code);
        } else {
          await onConfirmJoinGroup(previewState.preview.code);
        }
        return;
      }
      if (previewState.status === 'card') {
        const result = await onConfirmSendFriendRequest(
          previewState.preview.cardCode
        );
        terminalState = result?.autoAccepted ? 'accepted' : 'sent';
      }
    } catch (err) {
      if (requestSeqRef.current !== seq) {
        return;
      }
      setActionError(
        err instanceof Error && err.message
          ? err.message
          : '操作失败，请稍后重试'
      );
    } finally {
      if (requestSeqRef.current === seq) {
        setActionState(terminalState ?? 'idle');
      }
    }
  };

  const renderContent = () => {
    if (!intent) {
      return null;
    }

    if (previewState.status === 'loading' || previewState.status === 'idle') {
      return (
        <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-subtle text-brand-violet">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          </div>
          <Modal.Heading className="mt-4 text-[18px] font-bold text-ink">
            {intent.kind === 'card' ? '正在加载名片信息…' : '正在识别邀请链接…'}
          </Modal.Heading>
          <p className="mt-1.5 font-mono text-ui-xs text-ink-muted">
            {resolveIntentCode(intent)}
          </p>
        </div>
      );
    }

    if (previewState.status === 'error') {
      return (
        <div className="p-6">
          <div className="flex flex-col items-center text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-danger-bg text-danger">
              <AlertCircle className="h-6 w-6" />
            </div>
            <Modal.Heading className="mt-3.5 text-[18px] font-bold text-ink">
              {intent.kind === 'card' ? '名片链接无效' : '邀请链接无效'}
            </Modal.Heading>
            <div
              role="alert"
              className="mt-3 w-full rounded-card border border-danger/30 bg-danger-bg px-3.5 py-2.5 text-ui-xs font-medium text-danger"
            >
              {previewState.message}
            </div>
            <p className="mt-2 font-mono text-2xs text-ink-muted">
              {resolveIntentCode(intent)}
            </p>
          </div>

          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void loadPreview(intent)}
              className="ui-btn-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-4 text-ui font-semibold"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>重试</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="ui-btn-primary inline-flex h-9 cursor-pointer items-center rounded-full px-5 text-ui font-semibold"
            >
              关闭
            </button>
          </div>
        </div>
      );
    }

    if (previewState.status === 'invite') {
      const { preview } = previewState;
      const isWorkspace = preview.kind === 'workspace';
      const isUnavailable = !preview.valid || preview.expired;
      const expiryLabel = formatExpiresAt(preview.expiresAt);
      const heading = isWorkspace ? '加入组织空间' : '加入群聊';
      const unavailableMessage = preview.expired
        ? isWorkspace
          ? '该组织邀请链接已过期，请联系组织管理员重新生成。'
          : '该群聊邀请链接已过期，请联系群成员重新生成。'
        : isWorkspace
          ? '该组织邀请链接无效或已被撤销。'
          : '该群聊邀请链接无效或已被撤销。';

      return (
        <div>
          <div className="bg-[radial-gradient(75%_90%_at_0_0,#e8e3ff_0%,transparent_70%),radial-gradient(75%_90%_at_100%_0,#dff0ff_0%,transparent_70%)] px-6 pt-8 pb-5 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-surface text-brand-violet shadow-card">
              {isWorkspace ? (
                <Building2 className="h-6 w-6" />
              ) : (
                <Users className="h-6 w-6" />
              )}
            </div>
            <Modal.Heading className="mt-3 text-[20px] font-bold tracking-[-0.015em] text-ink">
              {heading}
            </Modal.Heading>
            <p className="mt-1 text-ui-xs text-ink-secondary">
              {isWorkspace
                ? '确认后将加入并切换到该组织空间'
                : '确认后将加入该群聊并打开会话'}
            </p>
          </div>

          <div className="space-y-4 px-6 pt-4 pb-6">
            <div className="rounded-card border border-line bg-surface-muted/70 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[17px] font-bold text-ink">
                    {preview.name || (isWorkspace ? '组织空间' : '群聊')}
                  </div>
                  {preview.description ? (
                    <p className="mt-1 text-ui-xs leading-relaxed text-ink-secondary">
                      {preview.description}
                    </p>
                  ) : null}
                </div>
                <code className="shrink-0 rounded-chip border border-line bg-surface px-2 py-0.5 font-mono text-2xs font-semibold text-brand-violet">
                  {preview.code}
                </code>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2 text-2xs text-ink-muted">
                {typeof preview.memberCount === 'number' ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-1 font-medium text-ink-secondary ring-1 ring-line">
                    <Users className="h-3 w-3" />
                    <span>{preview.memberCount} 名成员</span>
                  </span>
                ) : null}
                {expiryLabel ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-1 font-medium text-ink-muted ring-1 ring-line">
                    <Clock className="h-3 w-3" />
                    <span>{expiryLabel}</span>
                  </span>
                ) : null}
              </div>
            </div>

            {isUnavailable ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-card border border-danger/30 bg-danger-bg px-3.5 py-2.5 text-ui-xs font-medium text-danger"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{unavailableMessage}</span>
              </div>
            ) : null}

            {actionError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-card border border-danger/30 bg-danger-bg px-3.5 py-2.5 text-ui-xs font-medium text-danger"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{actionError}</span>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={actionState === 'submitting'}
                onClick={onClose}
                className="ui-btn-secondary h-10 cursor-pointer rounded-full px-4 text-ui font-semibold disabled:opacity-50"
              >
                {isUnavailable ? '关闭' : '取消'}
              </button>
              {!isUnavailable ? (
                <button
                  type="button"
                  disabled={actionState === 'submitting'}
                  onClick={() => void handleConfirm()}
                  className="ui-btn-primary inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full px-5 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {actionState === 'submitting' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>正在加入…</span>
                    </>
                  ) : (
                    <span>{heading}</span>
                  )}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      );
    }

    // Card preview
    const { preview } = previewState;
    const isAgent = preview.kind === 'agent';
    const isUnavailable = !preview.valid;
    const safeAvatarUrl = sanitizeAvatarUrl(preview.avatar);
    const isCompleted = actionState === 'sent' || actionState === 'accepted';

    return (
      <div>
        <div className="bg-[radial-gradient(75%_90%_at_0_0,#fce4ef_0%,transparent_70%),radial-gradient(75%_90%_at_100%_0,#e4ecff_0%,transparent_70%)] px-6 pt-8 pb-5 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-surface text-ink shadow-card ring-2 ring-surface">
            {safeAvatarUrl ? (
              <img
                src={safeAvatarUrl}
                alt={preview.name || preview.cardCode}
                className="h-full w-full object-cover"
              />
            ) : isAgent ? (
              <Bot className="h-7 w-7 text-brand-violet" />
            ) : (
              <User className="h-7 w-7 text-brand-human" />
            )}
          </div>
          <Modal.Heading className="mt-3 text-[20px] font-bold tracking-[-0.015em] text-ink">
            {preview.name || preview.cardCode}
          </Modal.Heading>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
            {isAgent ? (
              <PlatformBadge label={preview.badge || preview.platform || 'Agent'} />
            ) : (
              <span className="inline-flex items-center rounded-full bg-brand-human px-2.5 py-[2px] text-2xs font-semibold text-white">
                真人
              </span>
            )}
            <code className="rounded-full bg-surface/90 px-2.5 py-[2px] font-mono text-2xs font-medium text-ink-secondary ring-1 ring-line">
              {preview.cardCode}
            </code>
          </div>
        </div>

        <div className="space-y-4 px-6 pt-4 pb-6">
          {isUnavailable ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-card border border-danger/30 bg-danger-bg px-3.5 py-2.5 text-ui-xs font-medium text-danger"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>该名片链接无效或已失效。</span>
            </div>
          ) : null}

          {isCompleted ? (
            <div
              role="status"
              className="flex items-center gap-2 rounded-card border border-status-online/30 bg-status-online-bg px-3.5 py-2.5 text-ui-xs font-semibold text-status-online-ink"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                {actionState === 'accepted'
                  ? '已成为好友，现在可以开始聊天。'
                  : '好友申请已发送，对方通过后即可开始聊天。'}
              </span>
            </div>
          ) : null}

          {actionError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-card border border-danger/30 bg-danger-bg px-3.5 py-2.5 text-ui-xs font-medium text-danger"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{actionError}</span>
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            {isCompleted || isUnavailable ? (
              <button
                type="button"
                onClick={onClose}
                className="ui-btn-primary h-10 cursor-pointer rounded-full px-5 text-ui font-semibold"
              >
                {isCompleted ? '完成' : '关闭'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={actionState === 'submitting'}
                  onClick={onClose}
                  className="ui-btn-secondary h-10 cursor-pointer rounded-full px-4 text-ui font-semibold disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={actionState === 'submitting'}
                  onClick={() => void handleConfirm()}
                  className="ui-btn-primary inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full px-5 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {actionState === 'submitting' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>发送中…</span>
                    </>
                  ) : (
                    <>
                      <UserPlus className="h-4 w-4" />
                      <span>发送好友申请</span>
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <Modal.Backdrop
      isOpen={intent !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(430px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-4 right-4 z-10 h-8 w-8 bg-surface/90 shadow-card backdrop-blur-xs hover:bg-surface"
          />
          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            {renderContent()}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
