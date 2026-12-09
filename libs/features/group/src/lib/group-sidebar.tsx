import { useMemo, useState } from 'react';
import {
  isAgentSender,
  type ChatGroup,
  type HumanSender,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  AppTooltip,
  ScrollArea,
  UnreadBadge,
  cn,
  pickGroupDotTone,
} from '@chatbot/ui';
import { Bot, Pin, Plus, Search, Settings, Sparkles } from 'lucide-react';

export interface GroupSidebarProps {
  readonly currentUser: HumanSender | null;
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly onSelectGroup: (groupId: string) => void;
  readonly onOpenCreateGroup: () => void;
  readonly onOpenSettings: () => void;
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function GroupSidebar({
  currentUser,
  groups,
  activeGroupId,
  onSelectGroup,
  onOpenCreateGroup,
  onOpenSettings,
}: GroupSidebarProps) {
  const [searchQuery, setSearchQuery] = useState('');

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sorted = [...groups].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    if (!q) {
      return sorted;
    }
    return sorted.filter(
      (group) =>
        group.name.toLowerCase().includes(q) ||
        group.topic.toLowerCase().includes(q) ||
        group.members.some((member) => member.name.toLowerCase().includes(q))
    );
  }, [groups, searchQuery]);

  return (
    <aside className="flex h-full w-[280px] shrink-0 flex-col border-r border-indigo-950/[0.08] bg-gradient-to-b from-[#f4f7ff] via-[#f8f7fc] to-[#fdf5f9]">
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 via-indigo-500 to-pink-500 text-white shadow-[0_6px_16px_-4px_rgba(99,102,241,0.55)]">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="text-[14px] font-semibold tracking-[-0.02em] text-[#000000db]">
              Chatbot
            </div>
            <div className="text-[11px] text-slate-500">多 Agent 协作群聊</div>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <AppTooltip label="新建群聊">
            <button
              type="button"
              aria-label="新建群聊"
              onClick={onOpenCreateGroup}
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-indigo-500/[0.08] hover:text-indigo-600"
            >
              <Plus className="h-4 w-4" />
            </button>
          </AppTooltip>
          <AppTooltip label="偏好设置">
            <button
              type="button"
              aria-label="偏好设置"
              onClick={onOpenSettings}
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-indigo-500/[0.08] hover:text-indigo-600"
            >
              <Settings className="h-4 w-4" />
            </button>
          </AppTooltip>
        </div>
      </div>

      <div className="px-3.5 pb-3">
        <label className="flex items-center gap-2 rounded-2xl border border-indigo-950/[0.08] bg-white/90 px-3 py-2 text-[13px] transition-all focus-within:border-blue-400/60 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/10">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="搜索群聊、话题或 Agent…"
            className="w-full bg-transparent text-[#000000db] placeholder:text-slate-400 focus:outline-none"
          />
        </label>
      </div>

      <ScrollArea className="flex-1 px-2.5 pb-3">
        {filteredGroups.length === 0 ? (
          <div className="px-3 py-10 text-center text-[13px] text-slate-400">
            没有匹配的群聊
          </div>
        ) : (
          <div className="space-y-1.5">
            {filteredGroups.map((group) => {
              const isActive = group.id === activeGroupId;
              const agents = group.members.filter(isAgentSender);
              const thinkingCount = agents.filter(
                (agent) => agent.wakeState === 'thinking'
              ).length;

              return (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => onSelectGroup(group.id)}
                  className={cn(
                    'group flex w-full flex-col gap-1 rounded-2xl px-3 py-2.5 text-left transition-all',
                    isActive
                      ? 'bg-white ring-1 ring-blue-500/25 shadow-[0_8px_24px_-10px_rgba(59,130,246,0.28)]'
                      : 'hover:bg-white/70'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'h-2 w-2 shrink-0 rounded-full',
                          pickGroupDotTone(group.id)
                        )}
                      />
                      {group.pinned ? (
                        <Pin className="h-3 w-3 shrink-0 text-blue-500" />
                      ) : null}
                      <span className="truncate text-[13.5px] font-medium text-[#000000db]">
                        {group.name}
                      </span>
                    </div>
                    <span className="shrink-0 text-[11px] text-slate-400 tabular-nums">
                      {formatShortTime(group.updatedAt)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-[12px] text-slate-500">
                      {thinkingCount > 0
                        ? `${thinkingCount} 位 Agent 正在思考…`
                        : group.topic}
                    </p>
                    <UnreadBadge count={group.unreadCount} />
                  </div>

                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                    <Bot className="h-3 w-3 text-indigo-400" />
                    <span>{agents.length} Agent</span>
                    <span>·</span>
                    <span>{group.members.length} 成员</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </ScrollArea>

      {currentUser ? (
        <div className="flex items-center justify-between border-t border-indigo-950/[0.08] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <AgentAvatar sender={currentUser} size="sm" showStatusDot={false} />
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium text-[#000000db]">
                {currentUser.name}
              </div>
              <div className="text-[11px] text-emerald-600">已连接 Mock 通道</div>
            </div>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
