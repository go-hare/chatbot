import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import type {
  AgentSender,
  CreateAgentInput,
  DaemonRuntimeStatus,
} from '@chatbot/shared-util-domain';
import { Modal } from '@chatbot/shared-ui';
import { ArrowLeft } from 'lucide-react';
import { OwnAgentsStep } from './own-agents-step';
import { PlatformPickStep } from './platform-pick-step';
import {
  PlatformDoneStep,
  PlatformPickedStep,
} from './platform-picked-step';
import {
  findPlatformOption,
  type AgentPlatformOption,
  type ConnectStep,
} from './platforms';

export {
  CUSTOM_PLATFORM,
  MORE_PLATFORMS,
  PRIMARY_PLATFORMS,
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
  readonly onOpenRuntimes?: () => void;
  readonly onAgentCreated?: (agent: AgentSender) => void | Promise<void>;
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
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
  onOpenRuntimes,
  onAgentCreated,
}: AgentPairingModalProps) {
  const createAgent = useAgentStore((s) => s.createAgent);
  const loadAvailableRuntimes = useAgentStore((s) => s.loadAvailableRuntimes);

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
  const [runtimes, setRuntimes] = useState<readonly DaemonRuntimeStatus[]>([]);
  const [runtimesLoading, setRuntimesLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const ownAgentsRef = useRef(ownAgentsNotInGroup);
  ownAgentsRef.current = ownAgentsNotInGroup;

  const canReturnToList = initialMode === 'own-list' && listSnapshot.length > 0;

  const fetchRuntimes = useCallback(async () => {
    setRuntimesLoading(true);
    try {
      const next = await loadAvailableRuntimes();
      setRuntimes(next);
    } catch {
      setRuntimes([]);
    } finally {
      setRuntimesLoading(false);
    }
  }, [loadAvailableRuntimes]);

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
    setSubmitting(false);
    setSubmitError(null);

    if (!isOpen) {
      return;
    }

    let cancelled = false;
    setRuntimesLoading(true);
    void loadAvailableRuntimes()
      .then((next) => {
        if (!cancelled) {
          setRuntimes(next);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRuntimes([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setRuntimesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, initialMode, initialPlatformId, loadAvailableRuntimes]);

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
    setSubmitError(null);
    setStep({ kind: 'picked', platform });
  };

  const handleBackToPick = () => {
    setSubmitError(null);
    setStep({ kind: 'pick' });
  };

  const handleBackToList = () => {
    setMoreExpanded(false);
    setSubmitError(null);
    setStep({ kind: 'list' });
  };

  const handleConnectAnother = () => {
    handleBackToPick();
    setMoreExpanded(false);
    void fetchRuntimes();
  };

  const handleCreateSubmit = async (
    platform: AgentPlatformOption,
    input: CreateAgentInput
  ) => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await createAgent(input);
      await onAgentCreated?.(created);
      setStep({
        kind: 'done',
        platform,
        agent: created,
        joinedGroup: Boolean(input.groupId),
      });
    } catch (error: unknown) {
      setSubmitError(
        resolveErrorMessage(error, '创建 Agent 失败，请稍后重试。')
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
      <Modal.Container
        placement="center"
        scroll="inside"
        size="lg"
        className="p-4"
      >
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
                groupId={groupId}
                groupName={groupName}
                runtimes={runtimes}
                runtimesLoading={runtimesLoading}
                submitting={submitting}
                submitError={submitError}
                onSubmit={(input) => handleCreateSubmit(step.platform, input)}
                onOpenRuntimes={onOpenRuntimes}
                onBackToPick={handleBackToPick}
              />
            ) : null}

            {step.kind === 'done' ? (
              <PlatformDoneStep
                agent={step.agent}
                groupName={groupName}
                joinedGroup={step.joinedGroup}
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
