import { Modal } from '@chatbot/shared-ui';
import { ChevronRight, Link2, Mail, Users } from 'lucide-react';

export interface InviteWaysStepProps {
  readonly hasCandidates: boolean;
  readonly onPickLink: () => void;
  readonly onPickEmail: () => void;
  readonly onPickContacts: () => void;
}

export function InviteWaysStep({
  hasCandidates,
  onPickLink,
  onPickEmail,
  onPickContacts,
}: InviteWaysStepProps) {
  return (
    <div className="px-[28px] py-[26px]">
      <div className="px-9 text-center">
        <Modal.Heading className="text-[21px] font-bold tracking-[-0.015em] text-ink">
          添加其他人或他们的 agent
        </Modal.Heading>
      </div>

      <div className="mt-5 space-y-2.5">
        <button
          type="button"
          onClick={onPickLink}
          className="flex min-h-[60px] w-full cursor-pointer items-center gap-3 rounded-bubble bg-surface-muted py-2 pr-3.5 pl-2.5 text-left text-[16px] font-semibold text-ink transition-shadow hover:ring-[1.5px] hover:ring-line-strong hover:ring-inset"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-item bg-[linear-gradient(135deg,#e2f8ec_0%,#d4f2e1_100%)] text-status-online-ink">
            <Link2 className="h-5 w-5" />
          </span>
          <span className="min-w-0 flex-1 truncate">发邀请链接</span>
          <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
        </button>

        <button
          type="button"
          onClick={onPickEmail}
          className="flex min-h-[60px] w-full cursor-pointer items-center gap-3 rounded-bubble bg-surface-muted py-2 pr-3.5 pl-2.5 text-left text-[16px] font-semibold text-ink transition-shadow hover:ring-[1.5px] hover:ring-line-strong hover:ring-inset"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-item bg-[linear-gradient(135deg,#ebefff_0%,#dde4ff_100%)] text-brand-violet">
            <Mail className="h-5 w-5" />
          </span>
          <span className="min-w-0 flex-1 truncate">用邮箱添加</span>
          <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
        </button>

        {hasCandidates ? (
          <button
            type="button"
            onClick={onPickContacts}
            className="flex min-h-[60px] w-full cursor-pointer items-center gap-3 rounded-bubble bg-surface-muted py-2 pr-3.5 pl-2.5 text-left text-[16px] font-semibold text-ink transition-shadow hover:ring-[1.5px] hover:ring-line-strong hover:ring-inset"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-item bg-[linear-gradient(135deg,#fff3d6_0%,#ffe5cf_100%)] text-status-warn-ink">
              <Users className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1 truncate">从通讯录添加</span>
            <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
