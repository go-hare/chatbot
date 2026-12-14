import { useEffect, useMemo, useRef, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  resolveAgentPlatformMeta,
  resolveAgentWakeMode,
  type AgentSender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/shared-ui';
import {
  Archive,
  ChevronRight,
  FolderOpen,
  IdCard,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { AgentAllSettingsView } from './agent-all-settings-view';
import { AgentSkillsRow } from './agent-skills-row';
import { AgentSkillsView } from './agent-skills-view';
import { AgentStatusRow, type WakeTestState } from './agent-status-row';

type AgentSettingsScreen = 'main' | 'skills' | 'all-settings';

export interface AgentSettingsModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly agent: AgentSender | null;
  readonly groupCount: number;
  readonly currentUserId?: string;
  readonly ownAgents?: readonly AgentSender[];
  readonly onOpenWakeModal: (agent: AgentSender) => void;
  readonly onOpenProfileCard?: (agent: AgentSender) => void;
  readonly onOpenRuntimes?: () => void;
}

export function AgentSettingsModal({
  isOpen,
  onOpenChange,
  agent,
  groupCount,
  currentUserId,
  ownAgents: ownAgentsProp,
  onOpenWakeModal,
  onOpenProfileCard,
  onOpenRuntimes,
}: AgentSettingsModalProps) {
  const storeAvailableAgents = useAgentStore((s) => s.availableAgents);
  const updateAgentConfig = useAgentStore((s) => s.updateAgentConfig);
  const loadAvailableRuntimes = useAgentStore((s) => s.loadAvailableRuntimes);

  const [activeScreen, setActiveScreen] =
    useState<AgentSettingsScreen>('main');
  const [wakeTestState, setWakeTestState] = useState<WakeTestState>({
    kind: 'idle',
  });
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [workdirEditing, setWorkdirEditing] = useState(false);
  const [workdirDraft, setWorkdirDraft] = useState('');
  const [workdirSaving, setWorkdirSaving] = useState(false);
  const [workdirPicking, setWorkdirPicking] = useState(false);
  const [workdirError, setWorkdirError] = useState<string | null>(null);
  const [defaultDaemonWorkdir, setDefaultDaemonWorkdir] = useState<string | null>(
    null
  );
  const wakeTestSeqRef = useRef(0);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const desktopBridge = getDesktopBridge();
  const canPickWorkdir = Boolean(desktopBridge?.daemon?.pickWorkdir);

  const resolvedAgent = useMemo(() => {
    if (!agent) {
      return null;
    }
    return (
      storeAvailableAgents.find((item) => item.id === agent.id) ?? agent
    );
  }, [agent, storeAvailableAgents]);

  const ownAgents = useMemo(() => {
    const source = ownAgentsProp ?? storeAvailableAgents;
    const ownerId = currentUserId ?? resolvedAgent?.ownerId;
    const filtered = source.filter(
      (item) => !item.ownerId || !ownerId || item.ownerId === ownerId
    );
    if (
      resolvedAgent &&
      !filtered.some((item) => item.id === resolvedAgent.id)
    ) {
      return [resolvedAgent, ...filtered];
    }
    return filtered;
  }, [ownAgentsProp, storeAvailableAgents, currentUserId, resolvedAgent]);

  const wakeMode = resolvedAgent ? resolveAgentWakeMode(resolvedAgent) : null;
  const platformMeta = resolvedAgent
    ? resolveAgentPlatformMeta(resolvedAgent)
    : null;
  const isOwnAgent =
    !resolvedAgent?.ownerId ||
    !currentUserId ||
    resolvedAgent.ownerId === currentUserId;

  useEffect(() => {
    wakeTestSeqRef.current += 1;
    setActiveScreen('main');
    setWakeTestState({ kind: 'idle' });
    setArchiveConfirmOpen(false);
    setArchiving(false);
    setArchiveError(null);
    setWorkdirEditing(false);
    setWorkdirDraft(agent?.workdir ?? '');
    setWorkdirSaving(false);
    setWorkdirPicking(false);
    setWorkdirError(null);
  }, [isOpen, agent?.id]);

  useEffect(() => {
    if (!workdirEditing) {
      setWorkdirDraft(resolvedAgent?.workdir ?? '');
    }
  }, [resolvedAgent?.workdir, workdirEditing]);

  useEffect(() => {
    if (!isOpen || !desktopBridge?.daemon?.getStatus) {
      setDefaultDaemonWorkdir(null);
      return;
    }
    let cancelled = false;
    desktopBridge.daemon
      .getStatus()
      .then((daemonStatus) => {
        if (cancelled) {
          return;
        }
        const trimmed = daemonStatus?.workdir?.trim();
        setDefaultDaemonWorkdir(trimmed ? trimmed : null);
      })
      .catch(() => {
        if (!cancelled) {
          setDefaultDaemonWorkdir(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, desktopBridge]);

  useEffect(() => {
    wakeTestSeqRef.current += 1;
    setWakeTestState({ kind: 'idle' });
  }, [resolvedAgent?.wakeState, wakeMode?.kind]);

  const handlePickWorkdir = async () => {
    if (!desktopBridge?.daemon?.pickWorkdir || workdirPicking) {
      return;
    }
    setWorkdirPicking(true);
    setWorkdirError(null);
    try {
      const result = await desktopBridge.daemon.pickWorkdir(
        workdirDraft.trim() || defaultDaemonWorkdir || undefined
      );
      if (result.canceled) {
        return;
      }
      if (result.error) {
        setWorkdirError(result.error);
        return;
      }
      if (result.workdir) {
        setWorkdirDraft(result.workdir);
      }
    } catch (err) {
      setWorkdirError(
        err instanceof Error && err.message
          ? err.message
          : '选择执行目录失败，请重试'
      );
    } finally {
      setWorkdirPicking(false);
    }
  };

  const handleSaveWorkdir = async () => {
    if (!resolvedAgent || workdirSaving) {
      return;
    }
    setWorkdirSaving(true);
    setWorkdirError(null);
    try {
      await updateAgentConfig(resolvedAgent.id, {
        workdir: workdirDraft.trim(),
      });
      setWorkdirEditing(false);
    } catch (err) {
      setWorkdirError(
        err instanceof Error && err.message
          ? err.message
          : '保存执行目录失败，请稍后重试'
      );
    } finally {
      setWorkdirSaving(false);
    }
  };

  const handleConfirmArchive = async () => {
    if (!resolvedAgent || archiving) {
      return;
    }
    setArchiving(true);
    setArchiveError(null);
    try {
      await updateAgentConfig(resolvedAgent.id, { archived: true });
      setArchiveConfirmOpen(false);
      onOpenChange(false);
    } catch (err) {
      setArchiveError(
        err instanceof Error && err.message
          ? err.message
          : '归档停用失败，请稍后重试'
      );
    } finally {
      setArchiving(false);
    }
  };

  const handleTestWake = async () => {
    if (!resolvedAgent || !wakeMode) {
      return;
    }
    const seq = ++wakeTestSeqRef.current;
    const isActiveRequest = () =>
      isOpenRef.current && wakeTestSeqRef.current === seq;
    setWakeTestState({
      kind: 'testing',
      message: '正在探测运行时…',
    });

    try {
      const runtimes = await loadAvailableRuntimes();
      if (!isActiveRequest()) {
        return;
      }
      const isPaused = wakeMode.kind === 'paused';
      const isOnline = runtimes.some(
        (runtime) =>
          runtime.online &&
          ((resolvedAgent.runtimeId !== undefined &&
            resolvedAgent.runtimeId.length > 0 &&
            runtime.runtimeId === resolvedAgent.runtimeId) ||
            runtime.agentId === resolvedAgent.id)
      );
      if (!isOnline && isPaused) {
        setWakeTestState({
          kind: 'unavailable',
          message: '当前已离线且已暂停，请先连接本地守护进程并恢复唤醒模式',
        });
        return;
      }
      if (!isOnline) {
        setWakeTestState({
          kind: 'unavailable',
          message: '当前处于离线状态，需先连接本地守护进程后才能叫醒',
        });
        return;
      }
      if (isPaused) {
        setWakeTestState({
          kind: 'unavailable',
          message: '当前处于已暂停状态，请先恢复唤醒模式并保持本地守护进程在线',
        });
        return;
      }
      setWakeTestState({
        kind: 'ready',
        message: '运行时当前在线，随时待命',
      });
    } catch {
      if (!isActiveRequest()) {
        return;
      }
      setWakeTestState({
        kind: 'unavailable',
        message: '检测运行时状态失败，请确认网络或本地守护进程连接正常',
      });
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen && agent !== null}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container
        placement="center"
        scroll="inside"
        size="md"
        className="p-4"
      >
        <Modal.Dialog
          className={cn(
            'ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] max-w-none flex-col overflow-hidden p-0 text-ink',
            activeScreen === 'all-settings'
              ? 'w-[min(560px,calc(100vw-32px))]'
              : 'w-[min(440px,calc(100vw-32px))]'
          )}
        >
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-5 right-5 z-10 h-9 w-9 backdrop-blur-xs"
          />

          {resolvedAgent && wakeMode && platformMeta ? (
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 text-inherit">
              {activeScreen === 'skills' ? (
                <AgentSkillsView
                  agent={resolvedAgent}
                  onBack={() => setActiveScreen('main')}
                />
              ) : activeScreen === 'all-settings' ? (
                <AgentAllSettingsView
                  initialAgent={resolvedAgent}
                  ownAgents={ownAgents}
                  onBack={() => setActiveScreen('main')}
                  onOpenRuntimes={onOpenRuntimes}
                />
              ) : (
                <>
                  <div className="relative flex flex-col items-center pt-1 text-center">
                    <AgentAvatar
                      sender={resolvedAgent}
                      size="lg"
                      showStatusDot={false}
                      className="h-[52px] w-[52px] [&>*:first-child]:!h-full [&>*:first-child]:!w-full"
                    />
                    <Modal.Heading className="mt-2 max-w-full truncate px-8 text-[20px] font-bold tracking-[-0.015em] text-ink">
                      {resolvedAgent.name}
                    </Modal.Heading>
                    <p className="mt-0.5 text-ui text-ink-muted">
                      {platformMeta.displayName} · 在 {groupCount} 个群里
                    </p>
                  </div>

                  <section
                    aria-label="平台信息"
                    className="mt-4 rounded-bubble border border-line bg-surface px-4 py-3.5"
                  >
                    <div className="flex items-center gap-4">
                      <span className="shrink-0 text-[14.5px] font-bold text-ink">
                        平台
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-ui-md text-ink-secondary">
                          {platformMeta.displayName}
                        </div>
                        <div className="mt-0.5 truncate text-ui-base font-semibold text-ink">
                          {platformMeta.localizedName}
                        </div>
                        {isOwnAgent && resolvedAgent.runtimeId ? (
                          <div
                            title={resolvedAgent.runtimeId}
                            className="mt-0.5 truncate font-mono text-[11px] text-ink-muted"
                          >
                            {resolvedAgent.runtimeId}
                          </div>
                        ) : null}
                      </div>
                      <span className="inline-flex shrink-0 items-center rounded-full bg-surface-subtle px-2.5 py-1 text-2xs font-medium text-ink-muted">
                        由运行时绑定
                      </span>
                    </div>
                  </section>

                  <div className="mt-3.5 overflow-hidden rounded-bubble border border-line bg-surface/82 backdrop-blur-sm divide-y divide-line">
                    <AgentStatusRow
                      wakeModeKind={wakeMode.kind}
                      wakeTestState={wakeTestState}
                      onOpenWakeModal={() => onOpenWakeModal(resolvedAgent)}
                      onTestWake={() => {
                        void handleTestWake();
                      }}
                    />

                    {isOwnAgent ? (
                    <div className="bg-transparent">
                      <div className="flex items-center gap-3.5 px-4 py-3.5">
                        <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-surface-subtle text-ink">
                          <FolderOpen className="h-[18px] w-[18px]" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-ui-lg font-bold text-ink">
                            执行目录
                          </div>
                          <div
                            data-testid="agent-main-workdir"
                            title={
                              resolvedAgent.workdir?.trim() ||
                              defaultDaemonWorkdir ||
                              '跟随本机 Daemon 默认工作目录'
                            }
                            className={cn(
                              'mt-0.5 truncate text-ui text-ink-muted',
                              resolvedAgent.workdir?.trim()
                                ? 'font-mono text-ui-xs text-ink-secondary'
                                : ''
                            )}
                          >
                            {resolvedAgent.workdir?.trim()
                              ? resolvedAgent.workdir.trim()
                              : defaultDaemonWorkdir
                                ? `默认：${defaultDaemonWorkdir}`
                                : '跟随本机 Daemon 默认工作目录'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setWorkdirError(null);
                            if (workdirEditing) {
                              setWorkdirEditing(false);
                              setWorkdirDraft(resolvedAgent.workdir ?? '');
                            } else {
                              setWorkdirDraft(resolvedAgent.workdir ?? '');
                              setWorkdirEditing(true);
                            }
                          }}
                          className="shrink-0 cursor-pointer rounded-full bg-surface-subtle px-3 py-1 text-ui-xs font-semibold text-ink transition-colors hover:bg-surface-hover"
                        >
                          {workdirEditing ? '收起' : '更改目录'}
                        </button>
                      </div>

                      {workdirEditing ? (
                        <div className="border-t border-line/70 bg-surface-subtle/50 px-4 py-3">
                          <div className="flex items-center gap-2">
                            <div className="relative min-w-0 flex-1">
                              <input
                                type="text"
                                aria-label="Agent 执行目录"
                                value={workdirDraft}
                                onChange={(event) => {
                                  setWorkdirDraft(event.target.value);
                                  if (workdirError) {
                                    setWorkdirError(null);
                                  }
                                }}
                                placeholder={
                                  defaultDaemonWorkdir
                                    ? `默认：${defaultDaemonWorkdir}`
                                    : '留空则使用本机 Daemon 默认工作目录'
                                }
                                className={cn(
                                  'ui-input h-8.5 w-full pl-2.5 font-mono text-ui-xs placeholder:font-sans placeholder:text-ink-subtle',
                                  workdirDraft ? 'pr-7' : 'pr-2.5'
                                )}
                              />
                              {workdirDraft ? (
                                <button
                                  type="button"
                                  aria-label="清空执行目录"
                                  onClick={() => {
                                    setWorkdirDraft('');
                                    setWorkdirError(null);
                                  }}
                                  className="absolute top-1/2 right-1.5 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                                >
                                  <X className="h-3 w-3" aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
                            {canPickWorkdir ? (
                              <button
                                type="button"
                                disabled={workdirPicking || workdirSaving}
                                onClick={() => {
                                  void handlePickWorkdir();
                                }}
                                className="ui-btn-secondary inline-flex h-8.5 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-control px-2.5 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                <FolderOpen
                                  className="h-3.5 w-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>
                                  {workdirPicking ? '选择中…' : '选择目录'}
                                </span>
                              </button>
                            ) : null}
                          </div>

                          {workdirError ? (
                            <p
                              role="alert"
                              className="mt-1.5 text-ui-xs font-medium text-danger"
                            >
                              {workdirError}
                            </p>
                          ) : null}

                          <div className="mt-2.5 flex items-center gap-2">
                            <button
                              type="button"
                              disabled={workdirSaving}
                              onClick={() => {
                                void handleSaveWorkdir();
                              }}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface-inverse px-3.5 py-1 text-ui-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {workdirSaving ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : null}
                              <span>{workdirSaving ? '保存中…' : '保存'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={workdirSaving}
                              onClick={() => {
                                setWorkdirEditing(false);
                                setWorkdirDraft(resolvedAgent.workdir ?? '');
                                setWorkdirError(null);
                              }}
                              className="cursor-pointer rounded-full px-3 py-1 text-ui-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                    ) : null}

                    <AgentSkillsRow
                      agent={resolvedAgent}
                      onOpenSkills={() => setActiveScreen('skills')}
                      onOpenAllSettings={() => setActiveScreen('all-settings')}
                    />

                    <button
                      type="button"
                      onClick={() => onOpenProfileCard?.(resolvedAgent)}
                      className="flex w-full cursor-pointer items-center gap-3.5 bg-transparent px-4 py-3.5 text-left transition-colors hover:bg-surface-muted"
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
                      onClick={() => setActiveScreen('all-settings')}
                      className="flex w-full cursor-pointer items-center gap-3.5 bg-transparent px-4 py-3.5 text-left transition-colors hover:bg-surface-muted"
                    >
                      <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-surface-subtle text-ink">
                        <RefreshCw className="h-[18px] w-[18px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-ui-lg font-bold text-ink">
                          重新接入
                        </span>
                        <span className="mt-0.5 block text-ui leading-snug text-ink-muted">
                          重新绑定在线运行时，保留该 Agent 原有身份与会话记录。
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
                    </button>

                    <div className="bg-transparent">
                      <button
                        type="button"
                        aria-expanded={archiveConfirmOpen}
                        onClick={() => {
                          setArchiveError(null);
                          setArchiveConfirmOpen((prev) => !prev);
                        }}
                        className="flex w-full cursor-pointer items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-danger-bg"
                      >
                        <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-danger-bg text-danger">
                          <Archive className="h-[18px] w-[18px]" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-ui-lg font-bold text-danger">
                            归档停用 Agent
                          </span>
                          <span className="mt-0.5 block text-ui text-ink-muted">
                            从侧栏隐藏并停用，可随时恢复。
                          </span>
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
                      </button>

                      {archiveConfirmOpen ? (
                        <div className="border-t border-danger/15 bg-danger-bg/60 px-4 py-3 text-ui-sm leading-relaxed text-danger">
                          <p>
                            归档后该 Agent
                            将从侧栏隐藏且不再响应群消息，可随时在空间设置中恢复
                          </p>
                          {archiveError ? (
                            <p
                              role="alert"
                              className="mt-1.5 text-ui-xs font-semibold text-danger"
                            >
                              {archiveError}
                            </p>
                          ) : null}
                          <div className="mt-2.5 flex items-center gap-2">
                            <button
                              type="button"
                              disabled={archiving}
                              onClick={() => {
                                void handleConfirmArchive();
                              }}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-danger px-3.5 py-1 text-ui-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {archiving ? (
                                <Loader2
                                  className="h-3 w-3 animate-spin"
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span>{archiving ? '归档中…' : '确认归档'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={archiving}
                              onClick={() => {
                                setArchiveError(null);
                                setArchiveConfirmOpen(false);
                              }}
                              className="cursor-pointer rounded-full bg-surface px-3 py-1 text-ui-xs font-medium text-ink ring-1 ring-line transition-colors hover:bg-surface-muted disabled:opacity-60"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </>
              )}
            </Modal.Body>
          ) : null}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
