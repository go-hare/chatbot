import { useEffect, useState, type FormEvent } from 'react';
import type { AgentSender, CreateGroupInput } from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/shared-ui';
import { Check } from 'lucide-react';

export const GROUP_CATEGORIES = [
  '工作协作',
  '研发架构',
  '设计创意',
  '生活兴趣',
  '个人工作台',
] as const;

export type GroupCategory = (typeof GROUP_CATEGORIES)[number];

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
  const [category, setCategory] = useState<GroupCategory>(GROUP_CATEGORIES[0]);
  const [topic, setTopic] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    availableAgents.slice(0, 2).map((agent) => agent.id)
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen && selectedIds.length === 0 && availableAgents.length > 0) {
      setSelectedIds(availableAgents.slice(0, 2).map((agent) => agent.id));
    }
  }, [isOpen, availableAgents, selectedIds.length]);

  const heroAgents = availableAgents.slice(0, 3);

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
        category,
        agentIds: selectedIds,
      });
      setName('');
      setTopic('');
      setCategory(GROUP_CATEGORIES[0]);
      setSelectedIds(availableAgents.slice(0, 2).map((agent) => agent.id));
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(460px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-4 right-4 z-10 flex h-[34px] w-[34px] items-center justify-center rounded-full bg-white/95 text-[#5f5f64] shadow-[0_1px_4px_#00000014] backdrop-blur-xs transition-colors hover:bg-white hover:text-[#141414]"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            <div className="relative bg-[radial-gradient(70%_90%_at_0_0,#ffd5be99,transparent_70%),radial-gradient(70%_90%_at_100%_0,#c4daffa6,transparent_70%)] px-7 pt-7 pb-5 text-center">

            {heroAgents.length > 0 ? (
              <div className="flex items-center justify-center -space-x-2.5">
                {heroAgents.map((agent, index) => (
                  <div
                    key={agent.id}
                    className={cn(
                      'rounded-full ring-2 ring-white',
                      index === 1 ? 'z-10 scale-105' : 'z-0'
                    )}
                  >
                    <AgentAvatar
                      sender={agent}
                      size="lg"
                      showStatusDot={false}
                    />
                  </div>
                ))}
              </div>
            ) : null}

            <Modal.Heading className="mt-3 text-[20px] font-bold tracking-[-0.015em] text-[#141414]">
              新建协作群聊
            </Modal.Heading>
            <p className="mt-1 text-[13px] text-[#5f5f64]">
              选好群分类和一起干活的 Agent，立刻开聊
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4 px-6 pt-4 pb-6">
            <div className="space-y-1.5">
              <label
                htmlFor="group-name-input"
                className="block text-[13px] font-semibold text-[#141414]"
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
                className="w-full rounded-2xl bg-[#f5f5f7] px-3.5 py-2.5 text-[14px] text-[#141414] placeholder:text-[#8e8e93] transition-colors focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-[13px] font-semibold text-[#141414]">
                群分类
              </div>
              <div
                role="radiogroup"
                aria-label="选择群分类"
                className="flex flex-wrap gap-1.5"
              >
                {GROUP_CATEGORIES.map((item) => {
                  const active = category === item;
                  return (
                    <button
                      key={item}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setCategory(item)}
                      className={cn(
                        'cursor-pointer rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                        active
                          ? 'bg-[#141414] text-white'
                          : 'bg-[#f5f5f7] text-[#4a4a50] hover:bg-[#ebebef]'
                      )}
                    >
                      {item}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="group-topic-input"
                className="block text-[13px] font-semibold text-[#141414]"
              >
                群聊议题（可选）
              </label>
              <textarea
                id="group-topic-input"
                rows={2}
                value={topic}
                onChange={(event) => setTopic(event.target.value)}
                placeholder="简述协作目标或上下文背景"
                className="w-full resize-none rounded-2xl bg-[#f5f5f7] px-3.5 py-2.5 text-[14px] text-[#141414] placeholder:text-[#8e8e93] transition-colors focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-[13px] font-semibold text-[#141414]">
                <span>选择一起干活的 Agent</span>
                <span className="text-[12px] font-medium text-[#6e6e73]">
                  已选 {selectedIds.length}
                </span>
              </div>
              <div className="grid max-h-[184px] grid-cols-2 gap-2 overflow-y-auto pr-0.5">
                {availableAgents.map((agent) => {
                  const selected = selectedIds.includes(agent.id);
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleAgent(agent.id)}
                      className={cn(
                        'flex cursor-pointer items-center gap-2.5 rounded-[16px] border-[1.5px] px-3 py-2 text-left transition-all',
                        selected
                          ? 'border-[#141414] bg-white shadow-2xs'
                          : 'border-transparent bg-[#f5f5f7] hover:bg-[#efeff2]'
                      )}
                    >
                      <span aria-hidden="true" className="inline-flex">
                        <AgentAvatar
                          sender={agent}
                          size="sm"
                          showStatusDot={false}
                        />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[#141414]">
                        {agent.name}
                      </span>
                      <span
                        aria-hidden="true"
                        className={cn(
                          'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition-colors',
                          selected
                            ? 'border-[#141414] bg-[#141414] text-white'
                            : 'border-[#c7c7cc] bg-white'
                        )}
                      >
                        {selected ? <Check className="h-3 w-3" /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={!name.trim() || submitting}
              className="flex h-[50px] w-full cursor-pointer items-center justify-center rounded-full bg-[#141414] text-[15px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? '创建中…' : '创建群聊'}
            </button>
          </form>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
