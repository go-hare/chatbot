import { Modal } from '@chatbot/shared-ui';
import { Check, Copy, Link2, RefreshCw } from 'lucide-react';

export interface InviteLinkStepProps {
  readonly groupName: string;
  readonly inviteUrl: string;
  readonly copiedLink: boolean;
  readonly onCopyInviteLink: () => Promise<void>;
  readonly onResetLink: () => void;
}

export function InviteLinkStep({
  groupName,
  inviteUrl,
  copiedLink,
  onCopyInviteLink,
  onResetLink,
}: InviteLinkStepProps) {
  return (
    <div>
      <div className="bg-[radial-gradient(70%_90%_at_0_0,#ffd5be99,transparent_70%),radial-gradient(70%_90%_at_100%_0,#c4daffa6,transparent_70%)] px-7 pt-10 pb-5 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-white text-[#141414] shadow-[0_8px_24px_rgba(0,0,0,0.08)]">
          <Link2 className="h-6 w-6" />
        </div>
        <Modal.Heading className="mt-3 text-[21px] font-bold tracking-[-0.015em] text-[#141414]">
          复制群邀请链接
        </Modal.Heading>
        <p className="mt-1 text-[13.5px] text-[#5f5f64]">
          把链接发给好友，对方打开后即可加入「{groupName || '当前群聊'}」
        </p>
      </div>

      <div className="space-y-3.5 px-6 pt-4 pb-6">
        <div
          data-testid="group-invite-link"
          className="rounded-[16px] border border-[#00000010] bg-[#f5f5f7] px-3.5 py-3 font-mono text-[13px] leading-relaxed break-all text-[#2b2b30] select-all"
        >
          {inviteUrl}
        </div>

        <button
          type="button"
          onClick={() => {
            void onCopyInviteLink();
          }}
          className="flex h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#141414] text-[15.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
        >
          {copiedLink ? (
            <>
              <Check className="h-4 w-4 text-[#7ee2a8]" />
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
            onClick={onResetLink}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-[#5f5f64] transition-colors hover:bg-black/[0.04] hover:text-[#141414]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重置链接</span>
          </button>
        </div>
      </div>
    </div>
  );
}
