import type { FormEvent } from 'react';
import type { HumanSender } from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal } from '@chatbot/shared-ui';
import { Check } from 'lucide-react';

export interface EmailMatchState {
  readonly email: string;
  readonly user: HumanSender;
  readonly sent: boolean;
}

export interface InviteEmailStepProps {
  readonly emailInput: string;
  readonly emailError: string | null;
  readonly emailMatch: EmailMatchState | null;
  readonly onEmailInputChange: (value: string) => void;
  readonly onSubmitLookup: (event: FormEvent) => void;
  readonly onSendEmailInvite: () => Promise<void>;
}

export function InviteEmailStep({
  emailInput,
  emailError,
  emailMatch,
  onEmailInputChange,
  onSubmitLookup,
  onSendEmailInvite,
}: InviteEmailStepProps) {
  return (
    <div className="px-[28px] py-[26px]">
      <div className="px-9 text-center">
        <Modal.Heading className="text-[20px] font-semibold tracking-[-0.015em] text-ink">
          通过邮箱查找邀请
        </Modal.Heading>
        <p className="mt-1 text-ui-md text-ink-secondary">
          输入对方注册邮箱，查找到用户后发送入群邀请。
        </p>
      </div>

      <form onSubmit={onSubmitLookup} className="mt-5 flex gap-2">
        <input
          type="email"
          aria-label="邮箱地址"
          value={emailInput}
          onChange={(event) => onEmailInputChange(event.target.value)}
          placeholder="name@example.com"
          className="ui-input min-w-0 flex-1 px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle focus:ring-2 focus:ring-line-ink/15"
        />
        <button
          type="submit"
          className="ui-btn-primary shrink-0 cursor-pointer rounded-control px-4 py-2.5 text-ui-base font-semibold"
        >
          查找
        </button>
      </form>

      {emailError ? (
        <p className="mt-2 text-ui-sm text-danger">{emailError}</p>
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
              {emailMatch.email}
            </div>
          </div>
          {emailMatch.sent ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-status-online-bg px-3.5 py-1.5 text-ui-sm font-semibold text-status-online-ink">
              <Check className="h-3.5 w-3.5" />
              <span>已发送邀请</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => {
                void onSendEmailInvite();
              }}
              className="ui-btn-primary shrink-0 cursor-pointer rounded-full px-4 py-1.5 text-ui font-semibold"
            >
              发送邀请
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
