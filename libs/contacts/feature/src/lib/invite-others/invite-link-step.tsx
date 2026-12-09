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
        <div
          data-testid="group-invite-link"
          className="ui-card-muted border border-line px-3.5 py-3 font-mono text-ui leading-relaxed break-all text-ink-strong select-all"
        >
          {inviteUrl}
        </div>

        <button
          type="button"
          onClick={() => {
            void onCopyInviteLink();
          }}
          className="ui-btn-primary flex h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full text-[15.5px] font-semibold"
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
            onClick={onResetLink}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-ui font-medium text-ink-secondary transition-colors hover:bg-line-subtle hover:text-ink"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重置链接</span>
          </button>
        </div>
      </div>
    </div>
  );
}
