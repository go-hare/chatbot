import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  AgentSender,
  CreatedPersonalAccessToken,
  PairingCode,
} from '@chatbot/shared-util-domain';
import { Modal, cn } from '@chatbot/shared-ui';
import { ArrowLeft } from 'lucide-react';
import { OwnAgentsStep } from './own-agents-step';
import { PlatformPickStep } from './platform-pick-step';
import {
  PlatformDoneStep,
  PlatformPickedStep,
} from './platform-picked-step';
import {
  buildPairingPrompt,
  findPlatformOption,
  type AgentPlatformOption,
  type ConnectStep,
} from './platforms';

export {
  CUSTOM_PLATFORM,
  MORE_PLATFORMS,
  PRIMARY_PLATFORMS,
  buildPairingPrompt,
  type AgentPlatformOption,
  type ConnectStep,
} from './platforms';

export interface AgentPairingModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly groupId: string | null;
  readonly groupName: string;
  readonly initialMode?: 'own-list' | 'pick';
  readonly initialPlatformId?: string | null;
  readonly ownAgentsNotInGroup?: readonly AgentSender[];
  readonly onAddOwnAgent?: (agent: AgentSender) => Promise<void>;
  readonly onGenerateCode?: (groupId: string) => Promise<PairingCode>;
  readonly onMockConnected?: (platform: AgentPlatformOption) => void;
}

function resolveDaemonServerUrl(): string {
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:7900';
}

export function buildDaemonCliCommands(
  platform: AgentPlatformOption,
  plainToken: string,
  serverUrl = resolveDaemonServerUrl()
): string {
  return [
    `pachat-daemon login --server ${serverUrl} --token ${plainToken}`,
    `pachat-daemon start --agents ${platform.id}`,
  ].join('\n');
}

export function AgentPairingModal({
  isOpen,
  onOpenChange,
  groupId,
  groupName,
  initialMode = 'pick',
  initialPlatformId = null,
  ownAgentsNotInGroup = [],
  onAddOwnAgent,
  onGenerateCode,
  onMockConnected,
}: AgentPairingModalProps) {
  const storeCreatePairingCode = useAgentStore((s) => s.createPairingCode);
  const daemonRuntimes = useAgentStore((s) => s.daemonRuntimes);
  const refreshDaemonStatus = useAgentStore((s) => s.refreshDaemonStatus);
  const createDaemonPairingToken = useAgentStore(
    (s) => s.createDaemonPairingToken
  );
  const generateCode = onGenerateCode ?? storeCreatePairingCode;

  const [step, setStep] = useState<ConnectStep>(() => {
    const initialPlatform = findPlatformOption(initialPlatformId);
    if (initialPlatform) {
      return { kind: 'picked', platform: initialPlatform };
    }
    return initialMode === 'own-list' && ownAgentsNotInGroup.length > 0
      ? { kind: 'list' }
      : { kind: 'pick' };
  });
  const [listSnapshot, setListSnapshot] = useState<readonly AgentSender[]>(
    () => (initialMode === 'own-list' ? ownAgentsNotInGroup : [])
  );
  const [joinedIds, setJoinedIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [daemonToken, setDaemonToken] =
    useState<CreatedPersonalAccessToken | null>(null);
  const [daemonTokenLoading, setDaemonTokenLoading] = useState(false);
  const [daemonTokenError, setDaemonTokenError] = useState<string | null>(null);
  const [daemonCopied, setDaemonCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const daemonCopyTimerRef = useRef<number | null>(null);
  const ownAgentsRef = useRef(ownAgentsNotInGroup);
  ownAgentsRef.current = ownAgentsNotInGroup;

  const canReturnToList = initialMode === 'own-list' && listSnapshot.length > 0;

  const onlineDaemonPlatforms = useMemo(
    () =>
      Array.from(
        new Set(
          daemonRuntimes
            .filter((runtime) => runtime.online)
            .map((runtime) => runtime.platform)
        )
      ),
    [daemonRuntimes]
  );

  const clearCopyState = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopied(false);
  }, []);

  const clearDaemonCopyState = useCallback(() => {
    if (daemonCopyTimerRef.current !== null) {
      window.clearTimeout(daemonCopyTimerRef.current);
      daemonCopyTimerRef.current = null;
    }
    setDaemonCopied(false);
  }, []);

  const resetDaemonTokenState = useCallback(() => {
    clearDaemonCopyState();
    setDaemonToken(null);
    setDaemonTokenLoading(false);
    setDaemonTokenError(null);
  }, [clearDaemonCopyState]);

  const loadCode = useCallback(async () => {
    if (!groupId) {
      return;
    }
    setLoading(true);
    try {
      const next = await generateCode(groupId);
      setPairing(next);
    } finally {
      setLoading(false);
    }
  }, [generateCode, groupId]);

  useEffect(() => {
    const snapshot =
      initialMode === 'own-list' ? [...ownAgentsRef.current] : [];
    const initialPlatform = findPlatformOption(initialPlatformId);
    setListSnapshot(snapshot);
    setJoinedIds(new Set());
    setJoiningId(null);
    setStep(
      initialPlatform
        ? { kind: 'picked', platform: initialPlatform }
        : initialMode === 'own-list' && snapshot.length > 0
          ? { kind: 'list' }
          : { kind: 'pick' }
    );
    setMoreExpanded(false);
    setPromptExpanded(false);
    setHelpOpen(false);
    clearCopyState();
    resetDaemonTokenState();

    if (!isOpen) {
      return;
    }

    void refreshDaemonStatus();

    if (!groupId) {
      return;
    }

    let cancelled = false;
    setLoading(true);
    void generateCode(groupId)
      .then((next) => {
        if (!cancelled) {
          setPairing(next);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    groupId,
    initialMode,
    initialPlatformId,
    generateCode,
    refreshDaemonStatus,
    clearCopyState,
    resetDaemonTokenState,
  ]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (daemonCopyTimerRef.current !== null) {
        window.clearTimeout(daemonCopyTimerRef.current);
      }
    };
  }, []);

  const handleJoinOwnAgent = async (agent: AgentSender) => {
    if (!onAddOwnAgent || joiningId || joinedIds.has(agent.id)) {
      return;
    }
    setJoiningId(agent.id);
    try {
      await onAddOwnAgent(agent);
      setJoinedIds((prev) => {
        const next = new Set(prev);
        next.add(agent.id);
        return next;
      });
    } finally {
      setJoiningId(null);
    }
  };

  const handleSelectPlatform = (platform: AgentPlatformOption) => {
    clearCopyState();
    resetDaemonTokenState();
    setPromptExpanded(false);
    setHelpOpen(false);
    setStep({ kind: 'picked', platform });
    if (!pairing && groupId && !loading) {
      void loadCode();
    }
  };

  const handleBackToPick = () => {
    clearCopyState();
    resetDaemonTokenState();
    setPromptExpanded(false);
    setHelpOpen(false);
    setStep({ kind: 'pick' });
  };

  const handleBackToList = () => {
    clearCopyState();
    resetDaemonTokenState();
    setMoreExpanded(false);
    setPromptExpanded(false);
    setHelpOpen(false);
    setStep({ kind: 'list' });
  };

  const handleConnectAnother = () => {
    handleBackToPick();
    setMoreExpanded(false);
    if (groupId) {
      void loadCode();
    }
  };

  const handleCopyPrompt = async (platform: AgentPlatformOption) => {
    if (!pairing) {
      return;
    }
    const promptText = buildPairingPrompt(platform, pairing, groupName);
    const ok = await getDesktopBridge().copyText(promptText);
    if (ok) {
      clearCopyState();
      setCopied(true);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  };

  const handleGenerateDaemonToken = async (platform: AgentPlatformOption) => {
    if (daemonTokenLoading) {
      return;
    }
    setDaemonTokenLoading(true);
    setDaemonTokenError(null);
    try {
      const created = await createDaemonPairingToken(
        `Daemon - ${platform.label}`
      );
      setDaemonToken(created);
    } catch (error: unknown) {
      const msg =
        error instanceof Error && error.message
          ? error.message
          : '签发 PAT 失败，请确认已登录后重试。';
      setDaemonTokenError(msg);
    } finally {
      setDaemonTokenLoading(false);
    }
  };

  const handleCopyDaemonCommands = async (platform: AgentPlatformOption) => {
    if (!daemonToken) {
      return;
    }
    const commands = buildDaemonCliCommands(platform, daemonToken.plainToken);
    const ok = await getDesktopBridge().copyText(commands);
    if (ok) {
      clearDaemonCopyState();
      setDaemonCopied(true);
      daemonCopyTimerRef.current = window.setTimeout(() => {
        setDaemonCopied(false);
        daemonCopyTimerRef.current = null;
      }, 2000);
    }
  };

  const handleMockComplete = (platform: AgentPlatformOption) => {
    clearCopyState();
    clearDaemonCopyState();
    setHelpOpen(false);
    onMockConnected?.(platform);
    setStep({ kind: 'done', platform });
  };

  const promptText =
    step.kind === 'picked'
      ? buildPairingPrompt(step.platform, pairing, groupName)
      : '';

  const daemonCommands =
    step.kind === 'picked' && daemonToken
      ? buildDaemonCliCommands(step.platform, daemonToken.plainToken)
      : '';

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="lg" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(480px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          {step.kind === 'picked' ? (
            <button
              type="button"
              aria-label="返回选择平台"
              onClick={handleBackToPick}
              className="ui-modal-close absolute top-[18px] left-[18px] z-10 h-9 w-9 cursor-pointer backdrop-blur-xs"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : step.kind === 'pick' && canReturnToList ? (
            <button
              type="button"
              aria-label="返回已有 agent 列表"
              onClick={handleBackToList}
              className="ui-modal-close absolute top-[18px] left-[18px] z-10 h-9 w-9 cursor-pointer backdrop-blur-xs"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}

          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-[18px] right-[18px] z-10 h-9 w-9 backdrop-blur-xs"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-[28px] py-[26px] text-inherit">
            {step.kind !== 'done' ? (
              <div className="mb-3 flex justify-center px-10">
                <div
                  data-testid="daemon-status-pill"
                  className={cn(
                    'inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-2xs font-medium',
                    onlineDaemonPlatforms.length > 0
                      ? 'border-status-online/25 bg-status-online-bg text-status-online-ink'
                      : 'border-line bg-surface-muted text-ink-muted'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      onlineDaemonPlatforms.length > 0
                        ? 'bg-status-online'
                        : 'bg-ink-subtle/60'
                    )}
                  />
                  <span className="truncate">
                    {onlineDaemonPlatforms.length > 0
                      ? `本机 Daemon 已在线 · ${onlineDaemonPlatforms.join(', ')}`
                      : '本机 Daemon 未连接'}
                  </span>
                </div>
              </div>
            ) : null}

            {step.kind === 'list' ? (
              <OwnAgentsStep
                agents={listSnapshot}
                joinedIds={joinedIds}
                joiningId={joiningId}
                onJoinAgent={handleJoinOwnAgent}
                onConnectNew={() => setStep({ kind: 'pick' })}
              />
            ) : null}

            {step.kind === 'pick' ? (
              <PlatformPickStep
                moreExpanded={moreExpanded}
                onToggleMore={() => setMoreExpanded((prev) => !prev)}
                onSelectPlatform={handleSelectPlatform}
              />
            ) : null}

            {step.kind === 'picked' ? (
              <PlatformPickedStep
                platform={step.platform}
                groupName={groupName}
                pairing={pairing}
                loading={loading}
                copied={copied}
                helpOpen={helpOpen}
                promptExpanded={promptExpanded}
                promptText={promptText}
                daemonRuntimes={daemonRuntimes}
                daemonToken={daemonToken}
                daemonTokenLoading={daemonTokenLoading}
                daemonTokenError={daemonTokenError}
                daemonCopied={daemonCopied}
                daemonCommands={daemonCommands}
                onCopyPrompt={handleCopyPrompt}
                onGenerateDaemonToken={handleGenerateDaemonToken}
                onCopyDaemonCommands={handleCopyDaemonCommands}
                onToggleHelp={() => setHelpOpen((prev) => !prev)}
                onTogglePrompt={() => setPromptExpanded((prev) => !prev)}
                onMockComplete={handleMockComplete}
                onBackToPick={handleBackToPick}
              />
            ) : null}

            {step.kind === 'done' ? (
              <PlatformDoneStep
                platform={step.platform}
                groupName={groupName}
                onClose={() => onOpenChange(false)}
                onConnectAnother={handleConnectAnother}
              />
            ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
