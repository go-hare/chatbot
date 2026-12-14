import { Modal } from '@chatbot/shared-ui';
import { AlertCircle, Check, Copy, Link2, Loader2, RefreshCw } from 'lucide-react';

export interface InviteLinkStepProps {
  readonly groupName: string;
  readonly inviteUrl: string;
  readonly inviteCode?: string | null;
  readonly copiedLink: boolean;
  readonly isLoading?: boolean;
  readonly error?: string | null;
  readonly onCopyInviteLink: () => Promise<void>;
  readonly onResetLink: () => void;
  readonly onRetry?: () => void;
}

export function InviteLinkStep({
  groupName,
  inviteUrl,
  inviteCode,
  copiedLink,
  isLoading = false,
  error = null,
  onCopyInviteLink,
  onResetLink,
  onRetry,
}: InviteLinkStepProps) {
  const canCopy = !isLoading && !error && inviteUrl.length > 0;

  return (
    <div>
      <div className="bg-[radial-gradient(70%_90%_at_0_0,#ffd5be99,transparent_70%),radial-gradient(70%_90%_at_100%_0,#c4daffa6,transparent_70%)] px-7 pt-10 pb-5 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-surface text-ink shadow-card">
          <Link2 className="h-6 w-6" />
        </div>
        <Modal.Heading className="mt-3 text-[21px] font-bold tracking-[-0.015em] text-ink">
          复制群邀请链接
        </Modal.Heading>
        <p className="mt-1 text-ui-md text-ink-secondary">
          把链接发给好友，对方打开后即可加入「{groupName || '当前群聊'}」
        </p>
      </div>

      <div className="space-y-3.5 px-6 pt-4 pb-6">
        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-card border border-danger/30 bg-danger-bg px-3.5 py-2.5 text-ui-xs text-danger"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{error}</p>
              {onRetry ? (
                <button
                  type="button"
                  onClick={onRetry}
                  className="mt-1.5 inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface px-2.5 py-1 text-2xs font-semibold text-ink shadow-card transition-colors hover:bg-surface-hover"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>重试生成</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div
          data-testid="group-invite-link"
          className="ui-card-muted border border-line px-3.5 py-3 font-mono text-ui leading-relaxed break-all text-ink-strong select-all"
        >
          {isLoading ? (
            <span className="inline-flex items-center gap-2 font-sans text-ui-xs text-ink-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>正在生成群邀请链接…</span>
            </span>
          ) : (
            inviteUrl || '暂无可用邀请链接'
          )}
        </div>

        {!isLoading && !error && inviteCode ? (
          <div className="flex items-center justify-between px-1 text-2xs text-ink-muted">
            <span>邀请码</span>
            <code className="rounded-chip border border-line bg-surface px-2 py-0.5 font-mono font-semibold text-ink-secondary">
              {inviteCode}
            </code>
          </div>
        ) : null}

        <button
          type="button"
          disabled={!canCopy}
          onClick={() => {
            void onCopyInviteLink();
          }}
          className="ui-btn-primary flex h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full text-[15.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50"
        >
          {copiedLink ? (
            <>
              <Check className="h-4 w-4 text-emerald-300" />
              <span>已复制邀请链接</span>
            </>
          ) : (
            <>
              <Copy className="h-4 w-4" />
              <span>复制邀请链接</span>
            </>
          )}
        </button>

        <div className="flex justify-center">
          <button
            type="button"
            disabled={isLoading}
            onClick={onResetLink}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-ui font-medium text-ink-secondary transition-colors hover:bg-line-subtle hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>重置链接</span>
          </button>
        </div>
      </div>
    </div>
  );
}
