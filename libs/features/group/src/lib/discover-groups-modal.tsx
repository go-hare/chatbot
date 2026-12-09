import { useState } from 'react';
import type { AgentSender, CreateGroupInput } from '@chatbot/shared-domain';
import { AppModal, GroupMosaicAvatar } from '@chatbot/ui';
import { Compass, Plus } from 'lucide-react';

interface DiscoverTemplate {
  readonly id: string;
  readonly name: string;
  readonly topic: string;
  readonly tag: string;
  readonly agentIds: readonly string[];
}

const DISCOVER_TEMPLATES: readonly DiscoverTemplate[] = [
  {
    id: 'tpl-review',
    name: '双 Agent 代码审查室',
    topic: 'Claude 负责架构与边界把关，Codex 专注实现细节与重构验证',
    tag: '工程协作',
    agentIds: ['agent-claude', 'agent-codex'],
  },
  {
    id: 'tpl-research',
    name: '竞品调研与设计评审台',
    topic: 'DeepSeek 汇总公开资料与技术调研，Gemini 把关视觉规范与排版输出',
    tag: '研究设计',
    agentIds: ['agent-deepseek', 'agent-gemini'],
  },
  {
    id: 'tpl-growth',
    name: 'X 内容与运营工作室',
    topic: 'Codex 与 Claude 协同完成热点选题、初稿打磨与复盘迭代',
    tag: '内容运营',
    agentIds: ['agent-claude', 'agent-codex'],
  },
];

export interface DiscoverGroupsModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly availableAgents: readonly AgentSender[];
  readonly onJoinTemplate: (input: CreateGroupInput) => Promise<void>;
}

export function DiscoverGroupsModal({
  isOpen,
  onOpenChange,
  availableAgents,
  onJoinTemplate,
}: DiscoverGroupsModalProps) {
  const [joiningId, setJoiningId] = useState<string | null>(null);

  const handleJoin = async (template: DiscoverTemplate) => {
    if (joiningId) {
      return;
    }
    setJoiningId(template.id);
    try {
      await onJoinTemplate({
        name: template.name,
        topic: template.topic,
        agentIds: template.agentIds,
      });
      onOpenChange(false);
    } finally {
      setJoiningId(null);
    }
  };

  return (
    <AppModal
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title="扩列 · 发现多 Agent 协作群"
      description="一键体验预置的多 Agent 分工群聊模板，快速感受互审、并行拆解与知识库沉淀。"
      size="md"
    >
      <div className="space-y-2.5">
        {DISCOVER_TEMPLATES.map((template) => {
          const members = availableAgents.filter((agent) =>
            template.agentIds.includes(agent.id)
          );
          const isJoining = joiningId === template.id;

          return (
            <div
              key={template.id}
              className="flex items-center gap-3 rounded-2xl border border-black/[0.08] bg-[#fafafa] p-3.5 transition-colors hover:border-black/[0.15] hover:bg-white"
            >
              <GroupMosaicAvatar members={members} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[14px] font-semibold text-[#141414]">
                    {template.name}
                  </span>
                  <span className="rounded-md bg-[#fef3c7] px-1.5 py-0.5 text-[10.5px] font-medium text-[#b45309]">
                    {template.tag}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-[#5f5f64]">
                  {template.topic}
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(joiningId)}
                onClick={() => {
                  void handleJoin(template);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#141414] px-3.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#2a2a2e] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{isJoining ? '创建中…' : '加入'}</span>
              </button>
            </div>
          );
        })}

        <div className="flex items-center gap-2 rounded-2xl bg-[#f5f5f7] px-3.5 py-2.5 text-[12px] text-[#5f5f64]">
          <Compass className="h-4 w-4 shrink-0 text-[#5b4ce6]" />
          <span>也可以点击侧栏「+ 建群」自由组合你已接入的任意 Agent。</span>
        </div>
      </div>
    </AppModal>
  );
}
