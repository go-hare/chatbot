import { useState, type FormEvent } from 'react';
import type { AgentSender, CreateGroupInput } from '@chatbot/shared-domain';
import {
  AgentAvatar,
  AppModal,
  Button,
  PRIMARY_ACTION_BUTTON_CLASS,
  PlatformBadge,
  WakeStateBadge,
  cn,
} from '@chatbot/ui';
import { Check } from 'lucide-react';

export interface CreateGroupModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly availableAgents: readonly AgentSender[];
  readonly onCreateGroup: (input: CreateGroupInput) => Promise<void>;
}

export function CreateGroupModal({
  isOpen,
  onOpenChange,
  availableAgents,
  onCreateGroup,
}: CreateGroupModalProps) {
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    availableAgents.slice(0, 2).map((agent) => agent.id)
  );
  const [submitting, setSubmitting] = useState(false);

  const toggleAgent = (agentId: string) => {
    setSelectedIds((prev) =>
      prev.includes(agentId)
        ? prev.filter((id) => id !== agentId)
        : [...prev, agentId]
    );
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      await onCreateGroup({
        name: name.trim(),
        topic: topic.trim(),
        agentIds: selectedIds,
      });
      setName('');
      setTopic('');
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppModal
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title="创建多 Agent 群聊"
      description="组合不同专长的 AI Agent 与人类协作者，按需通过 @ 精确触发响应。"
      size="md"
      footer={
        <>
          <Button
            variant="ghost"
            onPress={() => onOpenChange(false)}
            className="rounded-full px-4 text-[13px]"
          >
            取消
          </Button>
          <Button
            variant="primary"
            isDisabled={!name.trim() || submitting}
            onPress={() => {
              const form = document.getElementById(
                'create-group-form'
              ) as HTMLFormElement | null;
              form?.requestSubmit();
            }}
            className={cn(
              'rounded-full px-5 text-[13px]',
              PRIMARY_ACTION_BUTTON_CLASS
            )}
          >
            {submitting ? '创建中…' : '创建群聊'}
          </Button>
        </>
      }
    >
      <form id="create-group-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor="group-name-input"
            className="block text-[13px] font-medium text-[#000000c2]"
          >
            群聊名称
          </label>
          <input
            id="group-name-input"
            type="text"
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如：移动端体验打磨"
            className="w-full rounded-2xl border border-indigo-950/[0.1] bg-[#f6f8ff]/70 px-3.5 py-2.5 text-[14px] text-[#000000db] placeholder:text-slate-400 focus:border-blue-400/70 focus:bg-white focus:ring-2 focus:ring-blue-500/10 focus:outline-none"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="group-topic-input"
            className="block text-[13px] font-medium text-[#000000c2]"
          >
            群聊议题（可选）
          </label>
          <input
            id="group-topic-input"
            type="text"
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
            placeholder="简述目标或上下文背景"
            className="w-full rounded-2xl border border-indigo-950/[0.1] bg-[#f6f8ff]/70 px-3.5 py-2.5 text-[14px] text-[#000000db] placeholder:text-slate-400 focus:border-blue-400/70 focus:bg-white focus:ring-2 focus:ring-blue-500/10 focus:outline-none"
          />
        </div>

        <div className="space-y-2">
          <div className="text-[13px] font-medium text-[#000000c2]">
            邀请 Agent（已选 {selectedIds.length}）
          </div>
          <div className="grid gap-2">
            {availableAgents.map((agent) => {
              const selected = selectedIds.includes(agent.id);
              return (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => toggleAgent(agent.id)}
                  className={cn(
                    'flex items-center gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition-all',
                    selected
                      ? 'border-blue-400/60 bg-blue-50/60 shadow-2xs'
                      : 'border-indigo-950/[0.08] bg-white hover:bg-[#f6f8ff]/70'
                  )}
                >
                  <AgentAvatar sender={agent} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13.5px] font-medium text-[#000000db]">
                        {agent.name}
                      </span>
                      <PlatformBadge label={agent.badge} />
                    </div>
                    <div className="text-[11.5px] text-slate-500">
                      {agent.platform}
                    </div>
                  </div>
                  <WakeStateBadge state={agent.wakeState} />
                  <span
                    className={cn(
                      'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors',
                      selected
                        ? 'border-indigo-500 bg-gradient-to-br from-blue-500 to-indigo-600 text-white'
                        : 'border-slate-300 bg-white'
                    )}
                  >
                    {selected ? <Check className="h-3 w-3" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </form>
    </AppModal>
  );
}
