import { useEffect, useState, type FormEvent } from 'react';
import type {
  AgentSender,
  ChatGroup,
  GroupCollabConfig,
  GroupCollabMode,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/shared-ui';
import { COLLAB_MODES } from './group-info-helpers';

export interface CollabModeModalProps {
  readonly isOpen: boolean;
  readonly group: ChatGroup;
  readonly agents: readonly AgentSender[];
  readonly onClose: () => void;
  readonly onSave: (collab: GroupCollabConfig) => void;
}

function AgentPickerPills({
  agents,
  selectedId,
  onSelect,
}: {
  readonly agents: readonly AgentSender[];
  readonly selectedId: string;
  readonly onSelect: (agentId: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {agents.map((agent) => {
        const active = selectedId === agent.id;
        return (
          <button
            key={agent.id}
            type="button"
            onClick={() => onSelect(agent.id)}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-full border py-1 pr-3 pl-1.5 text-ui-sm font-semibold transition-colors',
              active
                ? 'border-line-ink bg-surface-inverse text-white'
                : 'border-transparent bg-surface text-ink hover:bg-surface-hover'
            )}
          >
            <AgentAvatar sender={agent} size="xs" showStatusDot={false} />
            <span>{agent.name}</span>
          </button>
        );
      })}
    </div>
  );
}

export function CollabModeModal({
  isOpen,
  group,
  agents,
  onClose,
  onSave,
}: CollabModeModalProps) {
  const [draftMode, setDraftMode] = useState<GroupCollabMode>(group.collab?.mode ?? 'none');
  const [draftLeadId, setDraftLeadId] = useState(group.collab?.leadAgentId ?? agents[0]?.id ?? '');
  const [draftDoerId, setDraftDoerId] = useState(group.collab?.doerAgentId ?? agents[0]?.id ?? '');
  const [draftCheckerId, setDraftCheckerId] = useState(
    group.collab?.checkerAgentId ?? agents[1]?.id ?? agents[0]?.id ?? ''
  );
  const [draftRules, setDraftRules] = useState(group.collab?.rules ?? '');
  const [rulesError, setRulesError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const current = group.collab ?? { mode: 'none' as const };
    setDraftMode(current.mode);
    setDraftLeadId(current.leadAgentId ?? agents[0]?.id ?? '');
    setDraftDoerId(current.doerAgentId ?? agents[0]?.id ?? '');
    setDraftCheckerId(current.checkerAgentId ?? agents[1]?.id ?? agents[0]?.id ?? '');
    setDraftRules(current.rules ?? '');
    setRulesError(null);
  }, [isOpen, group.id, group.collab, agents]);

  const visibleOptions = COLLAB_MODES.filter(
    (option) => option.mode !== 'pair' || agents.length >= 2
  );

  const pickPairPartner = (
    chosenId: string,
    otherId: string,
    setChosen: (id: string) => void,
    setOther: (id: string) => void
  ) => {
    setChosen(chosenId);
    if (otherId === chosenId) {
      const fallback = agents.find((a) => a.id !== chosenId);
      if (fallback) {
        setOther(fallback.id);
      }
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (draftMode === 'own' && draftRules.trim() === '') {
      setRulesError('请输入自定义协作规则');
      return;
    }
    setRulesError(null);
    const nextConfig: GroupCollabConfig =
      draftMode === 'lead'
        ? { mode: 'lead', leadAgentId: draftLeadId || agents[0]?.id }
        : draftMode === 'pair'
          ? {
              mode: 'pair',
              doerAgentId: draftDoerId || agents[0]?.id,
              checkerAgentId: draftCheckerId || agents[1]?.id || agents[0]?.id,
            }
          : draftMode === 'own'
            ? { mode: 'own', rules: draftRules.trim() }
            : { mode: draftMode };
    onSave(nextConfig);
    onClose();
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(480px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-4 right-4 z-10"
          />
          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            <form onSubmit={handleSubmit} className="space-y-4 px-6 py-6">
              <div className="px-8 text-center">
                <Modal.Heading className="text-[20px] font-bold tracking-[-0.015em] text-ink">
                  协作方式
                </Modal.Heading>
                <p className="mt-1 text-ui text-ink-muted">对这个群里所有 agent 都有效。</p>
              </div>

              <div role="radiogroup" aria-label="选择协作方式" className="space-y-2">
                {visibleOptions.map((option) => {
                  const selected = draftMode === option.mode;
                  return (
                    <button
                      key={option.mode}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => {
                        setDraftMode(option.mode);
                        setRulesError(null);
                      }}
                      className={cn(
                        'flex w-full cursor-pointer flex-col rounded-card border-[1.5px] px-3.5 py-3 text-left transition-all',
                        selected
                          ? 'border-line-ink bg-surface-tint'
                          : 'border-transparent bg-surface-muted hover:bg-surface-hover'
                      )}
                    >
                      <span className="inline-flex items-center gap-1.5 text-[14.5px] font-semibold text-ink">
                        <span>{option.label}</span>
                        {option.recommended ? (
                          <span className="inline-flex items-center rounded-full bg-brand-violet-soft px-1.5 py-0.5 text-2xs font-semibold text-brand-violet">
                            推荐
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 text-ui-sm leading-[1.5] text-ink-muted">
                        {option.modalIntro}
                      </span>
                    </button>
                  );
                })}
              </div>

              {draftMode === 'lead' && agents.length > 0 ? (
                <div className="ui-card-muted space-y-2 p-3.5">
                  <div className="text-ui font-semibold text-ink">谁当管家？</div>
                  <AgentPickerPills agents={agents} selectedId={draftLeadId} onSelect={setDraftLeadId} />
                </div>
              ) : null}

              {draftMode === 'pair' && agents.length >= 2 ? (
                <div className="ui-card-muted space-y-3 p-3.5">
                  <div className="space-y-1.5">
                    <div className="text-ui font-semibold text-ink">谁来做</div>
                    <AgentPickerPills
                      agents={agents}
                      selectedId={draftDoerId}
                      onSelect={(id) =>
                        pickPairPartner(id, draftCheckerId, setDraftDoerId, setDraftCheckerId)
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-ui font-semibold text-ink">谁来审</div>
                    <AgentPickerPills
                      agents={agents}
                      selectedId={draftCheckerId}
                      onSelect={(id) =>
                        pickPairPartner(id, draftDoerId, setDraftCheckerId, setDraftDoerId)
                      }
                    />
                  </div>
                </div>
              ) : null}

              {draftMode === 'own' ? (
                <div className="space-y-1.5">
                  <label htmlFor="collab-custom-rules" className="block text-ui font-semibold text-ink">
                    自己写
                  </label>
                  <textarea
                    id="collab-custom-rules"
                    rows={3}
                    value={draftRules}
                    aria-invalid={Boolean(rulesError)}
                    onChange={(event) => {
                      setDraftRules(event.target.value);
                      if (rulesError) {
                        setRulesError(null);
                      }
                    }}
                    placeholder="在这里写规则"
                    className="ui-input w-full resize-none px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle focus:ring-2 focus:ring-line-ink/15"
                  />
                  {rulesError ? (
                    <p role="alert" className="text-ui-xs font-medium text-danger">
                      {rulesError}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="ui-btn-secondary h-[46px] flex-1 cursor-pointer rounded-full text-[14.5px] font-semibold"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="ui-btn-primary h-[46px] flex-1 cursor-pointer rounded-full text-[14.5px] font-semibold"
                >
                  应用
                </button>
              </div>
            </form>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
