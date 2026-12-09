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
        <Modal.Heading className="text-[20px] font-semibold tracking-[-0.015em] text-[#141414]">
          通过邮箱查找邀请
        </Modal.Heading>
        <p className="mt-1 text-[13.5px] text-[#5f5f64]">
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
          className="min-w-0 flex-1 rounded-[14px] bg-[#f5f5f7] px-3.5 py-2.5 text-[14px] text-[#141414] placeholder:text-[#8e8e93] focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
        />
        <button
          type="submit"
          className="shrink-0 cursor-pointer rounded-[14px] bg-[#141414] px-4 py-2.5 text-[14px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
        >
          查找
        </button>
      </form>

      {emailError ? (
        <p className="mt-2 text-[12.5px] text-rose-600">{emailError}</p>
      ) : null}

      {emailMatch ? (
        <div className="mt-4 flex items-center gap-3 rounded-[18px] border border-[#00000010] bg-[#f5f5f7] p-3.5">
          <AgentAvatar
            sender={emailMatch.user}
            size="md"
            showStatusDot={false}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14.5px] font-semibold text-[#141414]">
              {emailMatch.user.name}
            </div>
            <div className="truncate text-[12.5px] text-[#6e6e73]">
              {emailMatch.email}
            </div>
          </div>
          {emailMatch.sent ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#e6f9ef] px-3.5 py-1.5 text-[12.5px] font-semibold text-[#15803d]">
              <Check className="h-3.5 w-3.5" />
              <span>已发送邀请</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => {
                void onSendEmailInvite();
              }}
              className="shrink-0 cursor-pointer rounded-full bg-[#141414] px-4 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
            >
              发送邀请
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
