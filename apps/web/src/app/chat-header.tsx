import type { ChatGroup, Sender } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { BookOpen, MessageCircle, Plus } from 'lucide-react';
import type { MainPaneTab } from './use-workspace-ui-state';

export interface ChatHeaderProps {
  readonly activeGroup: ChatGroup | null;
  readonly title: string;
  readonly directPartner: Sender | null;
  readonly humansCount: number;
  readonly agentsCount: number;
  readonly activePaneTab: MainPaneTab;
  readonly addMembersOpen: boolean;
  readonly membersDrawerOpen: boolean;
  readonly onSelectDirectPartner: (partner: Sender) => void;
  readonly onToggleMembersDrawer: () => void;
  readonly onToggleAddMembers: (anchorRect: DOMRect) => void;
  readonly onSelectPaneTab: (tab: MainPaneTab) => void;
}

export function ChatHeader({
  activeGroup,
  title,
  directPartner,
  humansCount,
  agentsCount,
  activePaneTab,
  addMembersOpen,
  membersDrawerOpen,
  onSelectDirectPartner,
  onToggleMembersDrawer,
  onToggleAddMembers,
  onSelectPaneTab,
}: ChatHeaderProps) {
  return (
    <header className="min-h-[72px] shrink-0 border-b border-[#00000012] bg-white px-6 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-[#141414]">
            {activeGroup ? (
              <button
                type="button"
                onClick={() => {
                  if (activeGroup.isDirect && directPartner) {
                    onSelectDirectPartner(directPartner);
                  } else {
                    onToggleMembersDrawer();
                  }
                }}
                className="cursor-pointer truncate text-left transition-opacity hover:opacity-75"
              >
                {title}
              </button>
            ) : (
              '多 Agent 协作空间'
            )}
          </h1>

          {activeGroup && !activeGroup.isDirect ? (
            <button
              type="button"
              aria-label="查看群成员与 Agent 状态"
              onClick={onToggleMembersDrawer}
              className="inline-flex shrink-0 cursor-pointer items-center rounded-full px-2 py-0.5 text-[12.5px] font-medium text-[#6e6e73] tabular-nums transition-colors hover:bg-black/[0.05] hover:text-[#141414]"
            >
              <span className="inline-flex items-center gap-1" title={`${humansCount} 人`}>
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="text-[#8e8e93]"
                >
                  <circle cx="9" cy="8" r="3.2" />
                  <path d="M3 17.6c.5-3 2.9-4.6 6-4.6s5.5 1.6 6 4.6" />
                  <path d="M15.6 4.9a3.2 3.2 0 0 1 0 6.1" />
                  <path d="M18 13.4c1.6.7 2.6 2.1 3 4.2" />
                </svg>
                {humansCount}
                <span className="sr-only">{humansCount} 人</span>
              </span>
              <span aria-hidden="true" className="mx-[9px] h-[12px] w-px flex-none bg-[#00000024]" />
              <span className="inline-flex items-center gap-1" title={`${agentsCount} 个 agent`}>
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="text-[#8e8e93]"
                >
                  <rect x="4.5" y="7.8" width="15" height="9.8" rx="3.2" />
                  <path d="M12 7.8V5.6" />
                  <circle cx="12" cy="4.6" r="1.1" fill="currentColor" stroke="none" />
                  <path d="M9.4 11.9v1.6M14.6 11.9v1.6" />
                </svg>
                {agentsCount}
                <span className="sr-only">{agentsCount} 个 agent</span>
              </span>
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {activeGroup && !activeGroup.isDirect ? (
            <button
              type="button"
              data-add-members-trigger="true"
              aria-haspopup="menu"
              aria-expanded={addMembersOpen}
              onClick={(event) => onToggleAddMembers(event.currentTarget.getBoundingClientRect())}
              className="inline-flex h-[38px] cursor-pointer items-center gap-1.5 rounded-full bg-[#0000000b] pr-4 pl-[13px] text-[14.5px] font-semibold whitespace-nowrap text-[#141414] transition-colors hover:bg-[#00000016] active:scale-[0.97]"
            >
              <Plus className="h-4 w-4" />
              <span>添加成员</span>
            </button>
          ) : null}

          {activeGroup ? (
            <button
              type="button"
              aria-label={activeGroup.isDirect ? '聊天信息' : '群信息'}
              aria-expanded={membersDrawerOpen}
              onClick={onToggleMembersDrawer}
              className="inline-flex h-[38px] w-[38px] flex-none cursor-pointer items-center justify-center rounded-full bg-[#0000000b] text-[#141414] transition-colors hover:bg-[#00000016] aria-expanded:bg-[#00000016]"
            >
              {activeGroup.isDirect ? (
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9.5" />
                  <path d="M12 16v-4.5" />
                  <circle cx="12" cy="8.2" r="0.8" fill="currentColor" stroke="none" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="5.5" cy="12" r="1.9" />
                  <circle cx="12" cy="12" r="1.9" />
                  <circle cx="18.5" cy="12" r="1.9" />
                </svg>
              )}
            </button>
          ) : null}
        </div>
      </div>

      <div role="tablist" aria-label="群视图切换" className="mt-2 flex items-center gap-[5px]">
        <button
          type="button"
          role="tab"
          aria-selected={activePaneTab === 'messages'}
          onClick={() => onSelectPaneTab('messages')}
          className={cn(
            'inline-flex h-[28px] items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] transition-colors',
            activePaneTab === 'messages'
              ? 'bg-[#0000000e] font-medium text-[#141414]'
              : 'text-[#6e6e73] hover:bg-black/[0.04] hover:text-[#141414]'
          )}
        >
          <MessageCircle className="h-3.5 w-3.5" />
          <span>消息</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activePaneTab === 'knowledge'}
          onClick={() => onSelectPaneTab('knowledge')}
          className={cn(
            'inline-flex h-[28px] items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] transition-colors',
            activePaneTab === 'knowledge'
              ? 'bg-[#0000000e] font-medium text-[#141414]'
              : 'text-[#6e6e73] hover:bg-black/[0.04] hover:text-[#141414]'
          )}
        >
          <BookOpen className="h-3.5 w-3.5" />
          <span>知识库</span>
        </button>
      </div>
    </header>
  );
}
