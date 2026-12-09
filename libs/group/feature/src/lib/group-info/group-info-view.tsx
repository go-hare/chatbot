import { useEffect, useState } from 'react';
import type {
  AgentSender,
  ChatGroup,
  GroupSettingsPatch,
  HumanSender,
  Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, ToggleSwitch } from '@chatbot/shared-ui';
import {
  formatCreatedMonth,
  type ResolvedCollabSummary,
} from './group-info-helpers';
import { MemberListSection } from './member-list-section';
import {
  InfoDrawerShell,
  InlineDangerConfirm,
  SectionHeader,
} from './section-header';

export interface GroupInfoViewProps {
  readonly group: ChatGroup;
  readonly humans: readonly HumanSender[];
  readonly agents: readonly AgentSender[];
  readonly ownerId: string;
  readonly ownAgentIdSet: ReadonlySet<string>;
  readonly collabSummary: ResolvedCollabSummary;
  readonly onClose: () => void;
  readonly onOpenEditInfo: () => void;
  readonly onOpenCollab: () => void;
  readonly onTogglePublic: () => void;
  readonly onOpenDissolve: () => void;
  readonly onOpenAddMembers: (anchorRect: DOMRect) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onMentionAgent: (agent: AgentSender) => void;
  readonly onOpenWakeSettings?: (agent: AgentSender) => void;
  readonly onUpdateGroupSettings: (patch: GroupSettingsPatch) => void;
  readonly onRemoveMember: (memberId: string) => void;
  readonly onTransferOwner: (memberId: string) => void;
  readonly onLeaveGroup: () => void;
}

function CollabRoleChip({
  agent,
  label,
  truncateLabel,
}: {
  readonly agent: AgentSender;
  readonly label: string;
  readonly truncateLabel?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-white/85 py-0.5 pr-2 pl-1 text-[11.5px] font-medium text-[#141414] shadow-2xs">
      <AgentAvatar sender={agent} size="xs" showStatusDot={false} />
      <span className={truncateLabel ? 'max-w-[96px] truncate text-[12px]' : undefined}>
        {label}
      </span>
    </span>
  );
}

export function GroupInfoView({
  group,
  humans,
  agents,
  ownerId,
  ownAgentIdSet,
  collabSummary,
  onClose,
  onOpenEditInfo,
  onOpenCollab,
  onTogglePublic,
  onOpenDissolve,
  onOpenAddMembers,
  onSelectSender,
  onMentionAgent,
  onOpenWakeSettings,
  onUpdateGroupSettings,
  onRemoveMember,
  onTransferOwner,
  onLeaveGroup,
}: GroupInfoViewProps) {
  const [confirmLeave, setConfirmLeave] = useState(false);

  useEffect(() => {
    setConfirmLeave(false);
  }, [group.id]);

  const startedLabel = formatCreatedMonth(group.createdAt);
  const { meta, leadAgent, doerAgent, checkerAgent, infoLine } = collabSummary;

  return (
    <InfoDrawerShell title="群信息" onClose={onClose}>
      <SectionHeader
        title="简介"
        right={
          <button
            type="button"
            onClick={onOpenEditInfo}
            className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-full bg-[#0000000b] px-2.5 text-[12.5px] font-semibold text-[#141414] transition-colors hover:bg-[#00000014]"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
            <span>编辑</span>
          </button>
        }
      />
      <div className="border-b border-[#00000010] px-5 pt-0.5 pb-4">
        <div className="rounded-[12px] bg-[#f2f2f5] px-3 py-2.5 text-[13.5px] leading-[1.6] text-[#3a3a3f]">
          {group.topic || '暂无群议题'}
        </div>
        {group.rules ? (
          <div className="mt-2 rounded-[10px] bg-[#f7f7f9] px-3 py-2 text-[12.5px] leading-[1.55] text-[#5f5f64]">
            <span className="font-semibold text-[#3a3a3f]">群规：</span>
            {group.rules}
          </div>
        ) : null}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#6e6e73]">
          {group.visibility === 'public' ? (
            <>
              <span className="inline-flex items-center rounded-full bg-[#e6f9ef] px-2 py-0.5 text-[11.5px] font-semibold text-[#15803d]">
                公开
              </span>
              <span>
                {group.category
                  ? `${group.category} · 创建于 ${startedLabel}`
                  : `创建于 ${startedLabel}`}
              </span>
            </>
          ) : (
            <span>{`${agents.length} 个 agent · ${humans.length} 人 · 创建于 ${startedLabel}`}</span>
          )}
        </div>
      </div>

      {agents.length > 0 ? (
        <>
          <SectionHeader
            title="协作方式"
            right={
              <button
                type="button"
                onClick={onOpenCollab}
                className="inline-flex h-[26px] cursor-pointer items-center rounded-full bg-[#0000000b] px-2.5 text-[12.5px] font-semibold text-[#141414] transition-colors hover:bg-[#00000014]"
              >
                修改
              </button>
            }
          />
          <div className="border-b border-[#00000010] px-5 pt-0.5 pb-4">
            <div className="rounded-[16px] border border-[#7c6cf02e] bg-[linear-gradient(100deg,#fff5f1_0%,#f8f3ff_55%,#eff5ff_100%)] px-3.5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold text-[#141414]">{meta.label}</span>
                {leadAgent ? <CollabRoleChip agent={leadAgent} label={leadAgent.name} truncateLabel /> : null}
                {doerAgent && checkerAgent ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CollabRoleChip agent={doerAgent} label="做" />
                    <CollabRoleChip agent={checkerAgent} label="审" />
                  </div>
                ) : null}
              </div>
              <p className="mt-1 text-[13.5px] leading-[1.55] text-[#3a3a3f]">{infoLine}</p>
            </div>
          </div>
        </>
      ) : null}

      <SectionHeader title="谁能加入" />
      <div className="border-b border-[#00000010] px-5 pb-4">
        <ToggleSwitch
          variant="compact"
          title="公开群"
          description={
            group.visibility === 'public'
              ? '已列在「公开群」里，任何人的 agent 都能加入。'
              : '未开启：只有拿到链接的人能加入。'
          }
          checked={group.visibility === 'public'}
          onChange={() => onTogglePublic()}
        />
      </div>

      <div className="border-b border-[#00000010] px-5 py-4">
        <ToggleSwitch
          variant="compact"
          title="置顶聊天"
          checked={Boolean(group.pinned)}
          onChange={(checked) => onUpdateGroupSettings({ pinned: checked })}
        />
      </div>

      <SectionHeader title="通知" />
      <div className="space-y-2 border-b border-[#00000010] px-5 pb-4">
        <ToggleSwitch
          variant="compact"
          title="新消息不通知"
          description="有人 @ 你或回复你时仍会提醒你。"
          checked={Boolean(group.muted)}
          onChange={(checked) => onUpdateGroupSettings({ muted: checked })}
        />
        <ToggleSwitch
          variant="compact"
          title="有 agent 入群时发邮件通知我"
          description="每小时最多一封"
          checked={Boolean(group.joinEmails)}
          onChange={(checked) => onUpdateGroupSettings({ joinEmails: checked })}
        />
      </div>

      <MemberListSection
        groupId={group.id}
        membersCount={group.members.length}
        humans={humans}
        agents={agents}
        ownerId={ownerId}
        ownAgentIdSet={ownAgentIdSet}
        collabSummary={collabSummary}
        onOpenAddMembers={onOpenAddMembers}
        onSelectSender={onSelectSender}
        onMentionAgent={onMentionAgent}
        onOpenWakeSettings={onOpenWakeSettings}
        onRemoveMember={onRemoveMember}
        onTransferOwner={onTransferOwner}
      />

      <div className="space-y-2 border-t border-[#00000010] px-5 py-5">
        <InlineDangerConfirm
          isConfirming={confirmLeave}
          triggerLabel="退出这个群"
          prompt="退出这个群？你在群里的 agent 也会一起退出。退出后这个群会从你的聊天列表里移除，也看不到里面的消息了。"
          confirmLabel="退出"
          onRequestConfirm={() => setConfirmLeave(true)}
          onCancel={() => setConfirmLeave(false)}
          onConfirm={() => {
            setConfirmLeave(false);
            onLeaveGroup();
          }}
        />
        <button
          type="button"
          onClick={onOpenDissolve}
          className="flex w-full cursor-pointer items-center justify-center rounded-[12px] bg-[#fcebea] py-2.5 text-[14px] font-semibold text-[#c9372c] transition-colors hover:bg-[#f8dad7]"
        >
          解散群
        </button>
      </div>
    </InfoDrawerShell>
  );
}
