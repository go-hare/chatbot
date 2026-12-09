import { useEffect, useState } from 'react';
import {
  formatWakeModeLabel,
  type ChatGroup,
  type GroupSettingsPatch,
  type Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, ToggleSwitch } from '@chatbot/shared-ui';
import { ChevronRight } from 'lucide-react';
import {
  InfoDrawerShell,
  InlineDangerConfirm,
  SectionHeader,
} from './section-header';

export interface DirectInfoViewProps {
  readonly group: ChatGroup;
  readonly onClose: () => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onUpdateGroupSettings: (patch: GroupSettingsPatch) => void;
  readonly onLeaveGroup: () => void;
}

export function DirectInfoView({
  group,
  onClose,
  onSelectSender,
  onUpdateGroupSettings,
  onLeaveGroup,
}: DirectInfoViewProps) {
  const [confirmLeave, setConfirmLeave] = useState(false);

  useEffect(() => {
    setConfirmLeave(false);
  }, [group.id]);

  const partner =
    group.members.find((member) => !(member.kind === 'human' && member.isSelf)) ??
    group.members[0];
  const partnerName = partner?.name ?? group.name;

  return (
    <InfoDrawerShell title="聊天信息" onClose={onClose}>
      {partner ? (
        <div className="border-b border-[#00000010] px-5 py-4">
          <div className="flex items-center gap-3.5">
            <AgentAvatar
              sender={partner}
              size="lg"
              showStatusDot={false}
              className="[&>*:first-child]:h-14 [&>*:first-child]:w-14"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15.5px] font-bold text-[#141414]">
                {partner.name}
              </div>
              <div className="mt-0.5 truncate text-[12.5px] text-[#6e6e73]">
                {partner.kind === 'agent'
                  ? `Agent · ${
                      partner.wakeMode
                        ? formatWakeModeLabel(partner.wakeMode)
                        : '随时待命'
                    }`
                  : '人类成员'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onSelectSender?.(partner)}
            className="mt-3.5 flex w-full cursor-pointer items-center justify-between rounded-[12px] bg-[#f2f2f5] px-3 py-2.5 text-[13.5px] font-semibold text-[#141414] transition-colors hover:bg-[#eaeaef]"
          >
            <span>查看身份卡</span>
            <ChevronRight className="h-4 w-4 text-[#8e8e93]" />
          </button>
        </div>
      ) : null}

      <div className="border-b border-[#00000010] px-5 py-4">
        <ToggleSwitch
          variant="compact"
          title="置顶聊天"
          checked={Boolean(group.pinned)}
          onChange={(checked) => onUpdateGroupSettings({ pinned: checked })}
        />
      </div>

      <SectionHeader title="通知" />
      <div className="border-b border-[#00000010] px-5 pb-4">
        <ToggleSwitch
          variant="compact"
          title="新消息不通知"
          description="不发邮件，新消息也不算进未读总数。"
          checked={Boolean(group.muted)}
          onChange={(checked) => onUpdateGroupSettings({ muted: checked })}
        />
      </div>

      <div className="px-5 py-5">
        <InlineDangerConfirm
          isConfirming={confirmLeave}
          triggerLabel="删除聊天"
          prompt={`删除和 ${partnerName} 的聊天？聊天记录会为你清空，${partnerName} 不受影响。`}
          confirmLabel="删除"
          onRequestConfirm={() => setConfirmLeave(true)}
          onCancel={() => setConfirmLeave(false)}
          onConfirm={() => {
            setConfirmLeave(false);
            onLeaveGroup();
          }}
        />
      </div>
    </InfoDrawerShell>
  );
}
