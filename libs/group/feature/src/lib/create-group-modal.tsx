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
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setSubmitError(null);
    if (selectedIds.length === 0 && availableAgents.length > 0) {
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
    setSubmitError(null);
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
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : '创建群聊失败，请稍后重试'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(460px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-4 right-4 z-10 flex h-[34px] w-[34px] items-center justify-center rounded-full bg-surface/95 text-ink-secondary shadow-card backdrop-blur-xs transition-colors hover:bg-surface hover:text-ink"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            <div className="relative bg-[radial-gradient(70%_90%_at_0_0,#ffd5be99,transparent_70%),radial-gradient(70%_90%_at_100%_0,#c4daffa6,transparent_70%)] px-7 pt-7 pb-5 text-center">

            {heroAgents.length > 0 ? (
              <div className="flex items-center justify-center -space-x-2.5">
                {heroAgents.map((agent, index) => (
                  <div
                    key={agent.id}
                    className={cn(
                      'rounded-full ring-2 ring-surface',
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

            <Modal.Heading className="mt-3 text-[20px] font-bold tracking-[-0.015em] text-ink">
              新建协作群聊
            </Modal.Heading>
            <p className="mt-1 text-ui text-ink-secondary">
              选好群分类和一起干活的 Agent，立刻开聊
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4 px-6 pt-4 pb-6">
            <div className="space-y-1.5">
              <label
                htmlFor="group-name-input"
                className="block text-ui font-semibold text-ink"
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
                className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle focus:ring-2 focus:ring-line-ink/15"
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-ui font-semibold text-ink">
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
                        'cursor-pointer rounded-full px-3 py-1.5 text-ui-sm font-medium transition-colors',
                        active
                          ? 'bg-surface-inverse text-white'
                          : 'bg-surface-muted text-ink-secondary hover:bg-surface-hover'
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
                className="block text-ui font-semibold text-ink"
              >
                群聊议题（可选）
              </label>
              <textarea
                id="group-topic-input"
                rows={2}
                value={topic}
                onChange={(event) => setTopic(event.target.value)}
                placeholder="简述协作目标或上下文背景"
                className="ui-input w-full resize-none px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle focus:ring-2 focus:ring-line-ink/15"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-ui font-semibold text-ink">
                <span>选择一起干活的 Agent</span>
                <span className="text-ui-xs font-medium text-ink-muted">
                  已选 {selectedIds.length}
                </span>
              </div>
              {availableAgents.length === 0 ? (
                <div className="rounded-card border border-dashed border-line-strong bg-surface-muted/60 px-4 py-5 text-center text-ui-xs leading-relaxed text-ink-muted">
                  还没有已接入的 Agent，可先创建群聊，稍后再邀请 Agent 或成员加入。
                </div>
              ) : (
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
                          'flex cursor-pointer items-center gap-2.5 rounded-card border-[1.5px] px-3 py-2 text-left transition-all',
                          selected
                            ? 'border-line-ink bg-surface shadow-2xs'
                            : 'border-transparent bg-surface-muted hover:bg-surface-hover'
                        )}
                      >
                        <span aria-hidden="true" className="inline-flex">
                          <AgentAvatar
                            sender={agent}
                            size="sm"
                            showStatusDot={false}
                          />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-ui font-semibold text-ink">
                          {agent.name}
                        </span>
                        <span
                          aria-hidden="true"
                          className={cn(
                            'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition-colors',
                            selected
                              ? 'border-line-ink bg-surface-inverse text-white'
                              : 'border-line-strong bg-surface'
                          )}
                        >
                          {selected ? <Check className="h-3 w-3" /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {submitError ? (
              <p
                role="alert"
                className="rounded-item border border-danger/20 bg-danger-bg px-3 py-2 text-ui-xs font-medium text-danger"
              >
                {submitError}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={!name.trim() || submitting}
              className="ui-btn-primary flex h-[50px] w-full cursor-pointer items-center justify-center rounded-full text-ui-lg font-semibold disabled:cursor-not-allowed disabled:opacity-50"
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
