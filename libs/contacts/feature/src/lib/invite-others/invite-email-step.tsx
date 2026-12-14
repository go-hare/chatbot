import type { FormEvent } from 'react';
import type { Sender } from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal } from '@chatbot/shared-ui';
import { Check, Link2, Loader2 } from 'lucide-react';

export interface EmailMatchState {
  readonly query: string;
  readonly user: Sender;
  readonly sent: boolean;
}

export interface InviteEmailStepProps {
  readonly emailInput: string;
  readonly emailError: string | null;
  readonly emailMatch: EmailMatchState | null;
  readonly emailNotFound?: boolean;
  readonly isSearching?: boolean;
  readonly isSending?: boolean;
  readonly onEmailInputChange: (value: string) => void;
  readonly onSubmitLookup: (event: FormEvent) => void;
  readonly onSendEmailInvite: () => Promise<void>;
  readonly onOpenInviteLink?: () => void;
}

export function InviteEmailStep({
  emailInput,
  emailError,
  emailMatch,
  emailNotFound = false,
  isSearching = false,
  isSending = false,
  onEmailInputChange,
  onSubmitLookup,
  onSendEmailInvite,
  onOpenInviteLink,
}: InviteEmailStepProps) {
  return (
    <div className="px-[28px] py-[26px]">
      <div className="px-9 text-center">
        <Modal.Heading className="text-[20px] font-semibold tracking-[-0.015em] text-ink">
          通过邮箱或名片查找邀请
        </Modal.Heading>
        <p className="mt-1 text-ui-md text-ink-secondary">
          输入对方注册邮箱、昵称或名片码，查找到账号后添加到群聊。
        </p>
      </div>

      <form onSubmit={onSubmitLookup} className="mt-5 flex gap-2">
        <input
          type="text"
          aria-label="邮箱地址"
          value={emailInput}
          onChange={(event) => onEmailInputChange(event.target.value)}
          placeholder="name@example.com 或名片码 u-xxxx"
          className="ui-input min-w-0 flex-1 px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle focus:ring-2 focus:ring-line-ink/15"
        />
        <button
          type="submit"
          disabled={isSearching}
          className="ui-btn-primary inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-control px-4 py-2.5 text-ui-base font-semibold disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSearching ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : null}
          <span>{isSearching ? '查找中' : '查找'}</span>
        </button>
      </form>

      {emailError ? (
        <p role="alert" className="mt-2 text-ui-sm text-danger">
          {emailError}
        </p>
      ) : null}

      {emailNotFound && !emailMatch && !isSearching ? (
        <div
          role="status"
          className="mt-4 space-y-2.5 rounded-bubble border border-line bg-surface-muted p-4 text-center"
        >
          <p className="text-ui-sm leading-relaxed text-ink-secondary">
            未找到该账号，可复制上方邀请链接发给对方注册并加入
          </p>
          {onOpenInviteLink ? (
            <button
              type="button"
              onClick={onOpenInviteLink}
              className="ui-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-ui-xs font-semibold"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>去复制邀请链接</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {emailMatch ? (
        <div className="mt-4 flex items-center gap-3 rounded-bubble border border-line bg-surface-muted p-3.5">
          <AgentAvatar
            sender={emailMatch.user}
            size="md"
            showStatusDot={false}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14.5px] font-semibold text-ink">
              {emailMatch.user.name}
            </div>
            <div className="truncate text-ui-sm text-ink-muted">
              {emailMatch.user.cardCode ?? emailMatch.query}
            </div>
          </div>
          {emailMatch.sent ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-status-online-bg px-3.5 py-1.5 text-ui-sm font-semibold text-status-online-ink">
              <Check className="h-3.5 w-3.5" />
              <span>已添加到群聊</span>
            </span>
          ) : (
            <button
              type="button"
              disabled={isSending}
              onClick={() => {
                void onSendEmailInvite();
              }}
              className="ui-btn-primary shrink-0 cursor-pointer rounded-full px-4 py-1.5 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSending ? '添加中…' : '添加到群聊'}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
