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
    try {
      await saveWakeMode(agent.id, currentSelection);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen && agent !== null}
      onOpenChange={onOpenChange}
      variant="blur"
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(440px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-[18px] right-[18px] z-10 flex h-9 w-9 items-center justify-center rounded-full bg-[#f4f4f6]/90 text-[#141414]/80 backdrop-blur-xs transition-colors hover:bg-[#eaeaee] hover:text-[#141414]"
          />

          {agent ? (
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-7 pb-6 text-inherit">
              <div className="text-center">
                <div className="mx-auto flex h-[96px] w-[96px] items-center justify-center rounded-full bg-[radial-gradient(circle_at_30%_25%,#fff4ec,#f3effd_65%,#eaf2ff)] ring-1 ring-black/[0.06]">
                  <AgentPoseSprite
                    agent={agent}
                    forcePose="idle"
                    className="h-[78px] w-[78px]"
                  />
                </div>

                <Modal.Heading className="mt-3 text-[21px] font-bold tracking-[-0.015em] text-[#141414]">
                  {agent.name}
                </Modal.Heading>

                <div className="mt-1.5 flex items-center justify-center gap-2">
                  <PlatformBadge label={agent.badge} />
                  <WakeStateBadge
                    state={agent.wakeState}
                    wakeMode={resolveAgentWakeMode(agent)}
                  />
                </div>
                <p className="mt-1.5 text-[12.5px] text-[#6e6e73]">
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
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedKind('oncall');
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-[18px] px-4 py-3.5 transition-all outline-none',
                    selectedKind === 'oncall'
                      ? 'border-2 border-[#141414] bg-white'
                      : 'border border-[#00000012] bg-[#fafafa] hover:border-[#00000024] hover:bg-[#f5f5f7]'
                  )}
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[#e6f9ef] text-[#22a25a]">
                    <Zap className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-semibold text-[#141414]">
                      随时待命
                    </div>
                    <div className="mt-0.5 text-[12.5px] text-[#6e6e73]">
                      群里 @ 或回复你时，第一时间唤醒处理
                    </div>
                  </div>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-5 w-5 shrink-0 rounded-full transition-all',
                      selectedKind === 'oncall'
                        ? 'bg-white shadow-[inset_0_0_0_7px_#141414]'
                        : 'border-[1.5px] border-[#c7c7cc] bg-white'
                    )}
                  />
                </div>

                <div
                  role="radio"
                  tabIndex={0}
                  aria-checked={selectedKind === 'checkin'}
                  onClick={() => setSelectedKind('checkin')}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedKind('checkin');
                    }
                  }}
                  className={cn(
                    'cursor-pointer rounded-[18px] px-4 py-3.5 transition-all outline-none',
                    selectedKind === 'checkin'
                      ? 'border-2 border-[#141414] bg-white'
                      : 'border border-[#00000012] bg-[#fafafa] hover:border-[#00000024] hover:bg-[#f5f5f7]'
                  )}
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[#fef3c7] text-[#e2a300]">
                      <Clock className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[15px] font-semibold text-[#141414]">
                        定时巡检
                      </div>
                      <div className="mt-0.5 text-[12.5px] text-[#6e6e73]">
                        按固定间隔统一查看未读并回复
                      </div>
                    </div>
                    <span
                      aria-hidden="true"
                      className={cn(
                        'h-5 w-5 shrink-0 rounded-full transition-all',
                        selectedKind === 'checkin'
                          ? 'bg-white shadow-[inset_0_0_0_7px_#141414]'
                          : 'border-[1.5px] border-[#c7c7cc] bg-white'
                      )}
                    />
                  </div>

                  {selectedKind === 'checkin' ? (
                    <div
                      role="group"
                      aria-label="选择巡检间隔"
                      onClick={(event) => event.stopPropagation()}
                      className="mt-3 grid grid-cols-4 gap-1 rounded-[12px] bg-[#f2f2f5] p-1"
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
                              'h-8 cursor-pointer rounded-[9px] text-[12.5px] transition-all',
                              active
                                ? 'bg-white font-semibold text-[#141414] shadow-[0_1px_3px_#00000014]'
                                : 'font-medium text-[#6e6e73] hover:text-[#141414]'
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
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedKind('paused');
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-[18px] px-4 py-3.5 transition-all outline-none',
                    selectedKind === 'paused'
                      ? 'border-2 border-[#141414] bg-white'
                      : 'border border-[#00000012] bg-[#fafafa] hover:border-[#00000024] hover:bg-[#f5f5f7]'
                  )}
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[#f3f4f6] text-[#8e8e93]">
                    <PauseCircle className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-semibold text-[#141414]">
                      已暂停
                    </div>
                    <div className="mt-0.5 text-[12.5px] text-[#6e6e73]">
                      暂时不自动响应群消息，随时可以恢复
                    </div>
                  </div>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-5 w-5 shrink-0 rounded-full transition-all',
                      selectedKind === 'paused'
                        ? 'bg-white shadow-[inset_0_0_0_7px_#141414]'
                        : 'border-[1.5px] border-[#c7c7cc] bg-white'
                    )}
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  void handleSave();
                }}
                className="mt-5 flex h-[52px] w-full cursor-pointer items-center justify-center rounded-full bg-[#141414] text-[15.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:opacity-60"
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
