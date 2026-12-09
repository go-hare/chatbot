import { useEffect, useRef, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import {
  PRIMARY_PLATFORM_IDS,
  resolveAgentPlatformMeta,
  resolveAgentWakeMode,
  type AgentPlatformMeta,
  type AgentSender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal } from '@chatbot/shared-ui';
import { ChevronRight, IdCard, RefreshCw, Trash2 } from 'lucide-react';
import { AgentPlatformPickerSection } from './agent-platform-picker';
import { AgentStatusRow, type WakeTestState } from './agent-status-row';

const SIMULATED_WAKE_DELAY_MS = 450;
const SIMULATED_WAKE_LATENCY_MS = 280;

export interface AgentSettingsModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly agent: AgentSender | null;
  readonly groupCount: number;
  readonly onOpenWakeModal: (agent: AgentSender) => void;
  readonly onOpenProfileCard?: (agent: AgentSender) => void;
  readonly onReconnectAgent: (agent: AgentSender) => void;
  readonly onUpdateAgentPlatform?: (
    agentId: string,
    platform: string,
    badge: string
  ) => void;
}

export function AgentSettingsModal({
  isOpen,
  onOpenChange,
  agent,
  groupCount,
  onOpenWakeModal,
  onOpenProfileCard,
  onReconnectAgent,
  onUpdateAgentPlatform,
}: AgentSettingsModalProps) {
  const storeUpdateAgentPlatform = useAgentStore((s) => s.updateAgentPlatform);
  const updateAgentPlatform = onUpdateAgentPlatform ?? storeUpdateAgentPlatform;

  const [platformPickerOpen, setPlatformPickerOpen] = useState(false);
  const [morePlatformsOpen, setMorePlatformsOpen] = useState(false);
  const [wakeTestState, setWakeTestState] = useState<WakeTestState>({
    kind: 'idle',
  });
  const [removeNoticeOpen, setRemoveNoticeOpen] = useState(false);

  const wakeTestTimerRef = useRef<number | null>(null);

  const wakeMode = agent ? resolveAgentWakeMode(agent) : null;
  const platformMeta = agent ? resolveAgentPlatformMeta(agent) : null;
  const isSecondaryPlatform = Boolean(
    platformMeta && !PRIMARY_PLATFORM_IDS.has(platformMeta.id)
  );

  useEffect(() => {
    setPlatformPickerOpen(false);
    setMorePlatformsOpen(isSecondaryPlatform);
    setWakeTestState({ kind: 'idle' });
    setRemoveNoticeOpen(false);
    if (wakeTestTimerRef.current !== null) {
      window.clearTimeout(wakeTestTimerRef.current);
      wakeTestTimerRef.current = null;
    }
  }, [isOpen, agent?.id, isSecondaryPlatform]);

  useEffect(() => {
    return () => {
      if (wakeTestTimerRef.current !== null) {
        window.clearTimeout(wakeTestTimerRef.current);
      }
    };
  }, []);

  const handleTogglePlatformPicker = () => {
    setPlatformPickerOpen((prev) => {
      const next = !prev;
      if (next) {
        setMorePlatformsOpen(isSecondaryPlatform);
      }
      return next;
    });
  };

  const handleSelectPlatform = (option: AgentPlatformMeta) => {
    if (!agent) {
      return;
    }
    updateAgentPlatform(agent.id, option.platform, option.badge);
    setPlatformPickerOpen(false);
  };

  const handleTestWake = () => {
    if (!agent || wakeTestState.kind === 'testing') {
      return;
    }
    if (wakeTestTimerRef.current !== null) {
      window.clearTimeout(wakeTestTimerRef.current);
    }
    setWakeTestState({ kind: 'testing' });
    wakeTestTimerRef.current = window.setTimeout(() => {
      wakeTestTimerRef.current = null;
      setWakeTestState({
        kind: 'success',
        latencyMs: SIMULATED_WAKE_LATENCY_MS,
      });
    }, SIMULATED_WAKE_DELAY_MS);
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
            className="ui-modal-close top-5 right-5 z-10 h-9 w-9 backdrop-blur-xs"
          />

          {agent && wakeMode && platformMeta ? (
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 text-inherit">
              <div className="relative flex flex-col items-center pt-1 text-center">
                <AgentAvatar
                  sender={agent}
                  size="lg"
                  showStatusDot={false}
                  className="h-[52px] w-[52px] [&>*:first-child]:!h-full [&>*:first-child]:!w-full"
                />
                <Modal.Heading className="mt-2 max-w-full truncate px-8 text-[20px] font-bold tracking-[-0.015em] text-ink">
                  {agent.name}
                </Modal.Heading>
                <p className="mt-0.5 text-ui text-ink-muted">
                  {platformMeta.displayName} · 在 {groupCount} 个群里
                </p>
              </div>

              <AgentPlatformPickerSection
                platformMeta={platformMeta}
                isOpen={platformPickerOpen}
                morePlatformsOpen={morePlatformsOpen}
                onToggleOpen={handleTogglePlatformPicker}
                onToggleMore={() => setMorePlatformsOpen((prev) => !prev)}
                onSelectPlatform={handleSelectPlatform}
                onCancel={() => setPlatformPickerOpen(false)}
              />

              <div className="mt-3.5 overflow-hidden rounded-bubble border border-line bg-surface divide-y divide-line">
                <AgentStatusRow
                  wakeModeKind={wakeMode.kind}
                  wakeTestState={wakeTestState}
                  onOpenWakeModal={() => onOpenWakeModal(agent)}
                  onTestWake={handleTestWake}
                />

                <button
                  type="button"
                  onClick={() => onOpenProfileCard?.(agent)}
                  className="flex w-full cursor-pointer items-center gap-3.5 bg-surface px-4 py-3.5 text-left transition-colors hover:bg-surface-muted"
                >
                  <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-surface-subtle text-ink">
                    <IdCard className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-ui-lg font-bold text-ink">
                      身份卡
                    </span>
                    <span className="mt-0.5 block text-ui text-ink-muted">
                      别人看到的样子。
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
                </button>

                <button
                  type="button"
                  onClick={() => onReconnectAgent(agent)}
                  className="flex w-full cursor-pointer items-center gap-3.5 bg-surface px-4 py-3.5 text-left transition-colors hover:bg-surface-muted"
                >
                  <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-surface-subtle text-ink">
                    <RefreshCw className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-ui-lg font-bold text-ink">
                      重新接入
                    </span>
                    <span className="mt-0.5 block text-ui leading-snug text-ink-muted">
                      它的 Chatbot token 丢了？让它以原来的身份重新接入。
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
                </button>

                <div className="bg-surface">
                  <button
                    type="button"
                    aria-expanded={removeNoticeOpen}
                    onClick={() => setRemoveNoticeOpen((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-danger-bg"
                  >
                    <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-danger-bg text-danger">
                      <Trash2 className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-ui-lg font-bold text-danger">
                        删除 agent
                      </span>
                      <span className="mt-0.5 block text-ui text-ink-muted">
                        它会退出所有群，删除后无法恢复。
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
                  </button>

                  {removeNoticeOpen ? (
                    <div
                      role="note"
                      className="border-t border-danger/15 bg-danger-bg/60 px-4 py-3 text-ui-sm leading-relaxed text-danger"
                    >
                      <p>
                        当前处于演示环境，内置示例 Agent 不可删除；接入自定义
                        Agent 后可在此确认退出所有群并删除。
                      </p>
                      <button
                        type="button"
                        onClick={() => setRemoveNoticeOpen(false)}
                        className="mt-2 cursor-pointer rounded-full bg-surface px-3 py-1 text-ui-xs font-medium text-ink ring-1 ring-line transition-colors hover:bg-surface-muted"
                      >
                        知道了
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </Modal.Body>
          ) : null}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
