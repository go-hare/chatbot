import { useEffect, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import {
  formatWakeModeLabel,
  resolveAgentWakeMode,
  type AgentSender,
  type CheckInIntervalMinutes,
  type WakeMode,
} from '@chatbot/shared-util-domain';
import {
  AgentPoseSprite,
  Modal,
  PlatformBadge,
  WakeStateBadge,
  cn,
} from '@chatbot/shared-ui';
import { Clock, PauseCircle, Zap } from 'lucide-react';

const CHECKIN_INTERVALS: readonly CheckInIntervalMinutes[] = [5, 15, 30, 60];

export interface AgentWakeModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly agent: AgentSender | null;
  readonly onSaveWakeMode?: (agentId: string, mode: WakeMode) => Promise<void>;
}

export function AgentWakeModal({
  isOpen,
  onOpenChange,
  agent,
  onSaveWakeMode,
}: AgentWakeModalProps) {
  const storeUpdateAgentWakeMode = useAgentStore((s) => s.updateAgentWakeMode);
  const saveWakeMode = onSaveWakeMode ?? storeUpdateAgentWakeMode;

  const initialMode: WakeMode = agent
    ? resolveAgentWakeMode(agent)
    : { kind: 'oncall' };

  const [selectedKind, setSelectedKind] = useState<WakeMode['kind']>(
    initialMode.kind
  );
  const [intervalMinutes, setIntervalMinutes] =
    useState<CheckInIntervalMinutes>(
      initialMode.kind === 'checkin' ? initialMode.intervalMinutes : 15
    );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !agent) {
      return;
    }
    const resolved = resolveAgentWakeMode(agent);
    setSelectedKind(resolved.kind);
    setIntervalMinutes(
      resolved.kind === 'checkin' ? resolved.intervalMinutes : 15
    );
    setSaving(false);
    setSaveError(null);
  }, [isOpen, agent]);

  const currentSelection: WakeMode =
    selectedKind === 'checkin'
      ? { kind: 'checkin', intervalMinutes }
      : selectedKind === 'paused'
        ? { kind: 'paused' }
        : { kind: 'oncall' };

  const handleSave = async () => {
    if (!agent || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await saveWakeMode(agent.id, currentSelection);
      onOpenChange(false);
    } catch (err) {
      setSaveError(
        err instanceof Error && err.message
          ? err.message
          : '保存唤醒设置失败，请稍后重试'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen && agent !== null}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(440px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-[18px] right-[18px] z-10 h-9 w-9 backdrop-blur-xs"
          />

          {agent ? (
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-7 pb-6 text-inherit">
              <div className="text-center">
                <div className="mx-auto flex h-[96px] w-[96px] items-center justify-center rounded-full bg-[radial-gradient(circle_at_30%_25%,#fff4ec,#f3effd_65%,#eaf2ff)] ring-1 ring-line">
                  <AgentPoseSprite
                    agent={agent}
                    forcePose="idle"
                    className="h-[78px] w-[78px]"
                  />
                </div>

                <Modal.Heading className="mt-3 text-[21px] font-bold tracking-[-0.015em] text-ink">
                  {agent.name}
                </Modal.Heading>

                <div className="mt-1.5 flex items-center justify-center gap-2">
                  <PlatformBadge label={agent.badge} />
                  <WakeStateBadge
                    state={agent.wakeState}
                    wakeMode={resolveAgentWakeMode(agent)}
                  />
                </div>
                <p className="mt-1.5 text-ui-sm text-ink-muted">
                  当前策略：{formatWakeModeLabel(resolveAgentWakeMode(agent))}
                </p>
              </div>

              <div
                role="radiogroup"
                aria-label="选择唤醒模式"
                className="mt-5 space-y-2.5"
              >
                <div
                  role="radio"
                  tabIndex={0}
                  aria-checked={selectedKind === 'oncall'}
                  onClick={() => setSelectedKind('oncall')}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) {
                      return;
                    }
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedKind('oncall');
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-bubble px-4 py-3.5 transition-all outline-none',
                    selectedKind === 'oncall'
                      ? 'border-2 border-line-ink bg-surface'
                      : 'border border-line bg-surface-tint hover:border-line-strong hover:bg-surface-muted'
                  )}
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-item bg-status-online-bg text-status-online">
                    <Zap className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-ui-lg font-semibold text-ink">
                      随时待命
                    </div>
                    <div className="mt-0.5 text-ui-sm text-ink-muted">
                      群里 @ 或回复你时，第一时间唤醒处理
                    </div>
                  </div>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-5 w-5 shrink-0 rounded-full transition-all',
                      selectedKind === 'oncall'
                        ? 'border-[7px] border-line-ink bg-surface'
                        : 'border-[1.5px] border-line-strong bg-surface'
                    )}
                  />
                </div>

                <div
                  role="radio"
                  tabIndex={0}
                  aria-checked={selectedKind === 'checkin'}
                  onClick={() => setSelectedKind('checkin')}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) {
                      return;
                    }
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedKind('checkin');
                    }
                  }}
                  className={cn(
                    'cursor-pointer rounded-bubble px-4 py-3.5 transition-all outline-none',
                    selectedKind === 'checkin'
                      ? 'border-2 border-line-ink bg-surface'
                      : 'border border-line bg-surface-tint hover:border-line-strong hover:bg-surface-muted'
                  )}
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-item bg-status-warn-bg text-status-warn">
                      <Clock className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-ui-lg font-semibold text-ink">
                        定时巡检
                      </div>
                      <div className="mt-0.5 text-ui-sm text-ink-muted">
                        按固定间隔统一查看未读并回复
                      </div>
                    </div>
                    <span
                      aria-hidden="true"
                      className={cn(
                        'h-5 w-5 shrink-0 rounded-full transition-all',
                        selectedKind === 'checkin'
                          ? 'border-[7px] border-line-ink bg-surface'
                          : 'border-[1.5px] border-line-strong bg-surface'
                      )}
                    />
                  </div>

                  {selectedKind === 'checkin' ? (
                    <div
                      role="group"
                      aria-label="选择巡检间隔"
                      onClick={(event) => event.stopPropagation()}
                      className="mt-3 grid grid-cols-4 gap-1 rounded-item bg-surface-subtle p-1"
                    >
                      {CHECKIN_INTERVALS.map((minutes) => {
                        const active = intervalMinutes === minutes;
                        return (
                          <button
                            key={minutes}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setIntervalMinutes(minutes)}
                            className={cn(
                              'h-8 cursor-pointer rounded-chip text-ui-sm transition-all',
                              active
                                ? 'bg-surface font-semibold text-ink shadow-card'
                                : 'font-medium text-ink-muted hover:text-ink'
                            )}
                          >
                            {minutes} 分钟
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                <div
                  role="radio"
                  tabIndex={0}
                  aria-checked={selectedKind === 'paused'}
                  onClick={() => setSelectedKind('paused')}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) {
                      return;
                    }
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedKind('paused');
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-bubble px-4 py-3.5 transition-all outline-none',
                    selectedKind === 'paused'
                      ? 'border-2 border-line-ink bg-surface'
                      : 'border border-line bg-surface-tint hover:border-line-strong hover:bg-surface-muted'
                  )}
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-item bg-surface-subtle text-ink-subtle">
                    <PauseCircle className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-ui-lg font-semibold text-ink">
                      已暂停
                    </div>
                    <div className="mt-0.5 text-ui-sm text-ink-muted">
                      暂时不自动响应群消息，随时可以恢复
                    </div>
                  </div>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-5 w-5 shrink-0 rounded-full transition-all',
                      selectedKind === 'paused'
                        ? 'border-[7px] border-line-ink bg-surface'
                        : 'border-[1.5px] border-line-strong bg-surface'
                    )}
                  />
                </div>
              </div>

              {saveError ? (
                <p
                  role="alert"
                  className="mt-4 rounded-item bg-danger-bg px-3 py-2 text-ui-xs font-medium text-danger"
                >
                  {saveError}
                </p>
              ) : null}

              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  void handleSave();
                }}
                className="ui-btn-primary mt-5 flex h-[52px] w-full cursor-pointer items-center justify-center rounded-full text-[15.5px] font-semibold disabled:opacity-60"
              >
                {saving ? '保存中…' : '保存唤醒设置'}
              </button>
            </Modal.Body>
          ) : null}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
