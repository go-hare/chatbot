import { useEffect, useMemo, useState } from 'react';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { CosmicSky } from './cosmic-sky';
import { FindEndedStep } from './find-ended-step';
import { FindIntroStep } from './find-intro-step';
import {
  FIRST_MATCH_DELAY_MS,
  SECOND_MATCH_DELAY_MS,
  createInitialStep,
  createMatchPool,
  pickDefaultAgentId,
  type FindMatchCard,
  type FindScreen,
} from './find-people-data';
import { FindSearchingStep } from './find-searching-step';
import { FindWriteStep } from './find-write-step';

export type {
  FindMatchCard,
  FindScreen,
  FindTimelineStep,
} from './find-people-data';

export interface FindPeopleViewProps {
  readonly availableAgents: readonly AgentSender[];
  readonly onStartMatchGroup: (
    match: FindMatchCard,
    selectedAgent: AgentSender
  ) => Promise<void> | void;
  readonly onOpenPairingModal: () => void;
}

export function FindPeopleView({
  availableAgents,
  onStartMatchGroup,
  onOpenPairingModal,
}: FindPeopleViewProps) {
  const [screen, setScreen] = useState<FindScreen>({ kind: 'intro' });
  const [creatingMatchId, setCreatingMatchId] = useState<string | null>(null);

  const activeAgentId =
    screen.kind === 'intro' ? pickDefaultAgentId(availableAgents) : screen.agentId;

  const selectedAgent = useMemo(
    () =>
      availableAgents.find((agent) => agent.id === activeAgentId) ??
      availableAgents[0] ??
      null,
    [availableAgents, activeAgentId]
  );

  const searchSessionKey =
    screen.kind === 'searching' ? screen.startedAt : null;

  useEffect(() => {
    if (searchSessionKey === null) {
      return;
    }

    const firstTimer = window.setTimeout(() => {
      setScreen((current) => {
        if (
          current.kind !== 'searching' ||
          current.startedAt !== searchSessionKey
        ) {
          return current;
        }
        const pool = createMatchPool(current.wants);
        return {
          ...current,
          steps: [
            { ...createInitialStep(), status: 'done' },
            {
              id: 'step-icebreak',
              label: '已与 3 位候选人的 Agent 建立破冰对话',
              detail: '正在比对技术背景、协作偏好与近期关注话题',
              status: 'active',
            },
          ],
          matches: [pool[0]],
        };
      });
    }, FIRST_MATCH_DELAY_MS);

    const secondTimer = window.setTimeout(() => {
      setScreen((current) => {
        if (
          current.kind !== 'searching' ||
          current.startedAt !== searchSessionKey
        ) {
          return current;
        }
        const pool = createMatchPool(current.wants);
        return {
          ...current,
          steps: [
            { ...createInitialStep(), status: 'done' },
            {
              id: 'step-icebreak',
              label: '已与 3 位候选人的 Agent 建立破冰对话',
              detail: '完成多轮背景互审与合作契合度评分',
              status: 'done',
            },
            {
              id: 'step-ready',
              label: '完成深度交流，为你整理出 2 位高匹配朋友',
              detail: '点击下方任意卡片的「拉群认识」，即可直接开启多 Agent 群聊',
              status: 'done',
            },
          ],
          matches: pool,
        };
      });
    }, SECOND_MATCH_DELAY_MS);

    return () => {
      window.clearTimeout(firstTimer);
      window.clearTimeout(secondTimer);
    };
  }, [searchSessionKey]);

  const handleStartFromIntro = () => {
    if (availableAgents.length === 0) {
      onOpenPairingModal();
      return;
    }
    setScreen({
      kind: 'write',
      wants: '',
      about: '',
      agentId: pickDefaultAgentId(availableAgents),
    });
  };

  const handleLaunchSearch = () => {
    if (screen.kind !== 'write' || !selectedAgent) {
      return;
    }
    const wants = screen.wants.trim();
    const about = screen.about.trim();
    if (!wants || !about) {
      return;
    }
    setScreen({
      kind: 'searching',
      wants,
      about,
      agentId: selectedAgent.id,
      startedAt: Date.now(),
      steps: [createInitialStep()],
      matches: [],
    });
  };

  const handleInviteMatch = async (match: FindMatchCard) => {
    if (!selectedAgent || creatingMatchId) {
      return;
    }
    setCreatingMatchId(match.id);
    try {
      await onStartMatchGroup(match, selectedAgent);
    } finally {
      setCreatingMatchId(null);
    }
  };

  return (
    <section
      aria-label="扩列"
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#07070f] text-white select-text"
    >
      <CosmicSky />

      <div
        aria-hidden="true"
        className="desktop-drag-region relative z-20 h-9 w-full flex-none"
      />

      <div className="desktop-no-drag relative z-10 min-h-0 w-full flex-1 overflow-y-auto">
        <div className="flex min-h-full w-full flex-col">
        {screen.kind === 'intro' ? (
          <FindIntroStep
            availableAgents={availableAgents}
            onStart={handleStartFromIntro}
          />
        ) : null}

        {screen.kind === 'write' ? (
          <FindWriteStep
            wants={screen.wants}
            about={screen.about}
            availableAgents={availableAgents}
            selectedAgent={selectedAgent}
            onBack={() => setScreen({ kind: 'intro' })}
            onWantsChange={(value) =>
              setScreen((current) =>
                current.kind === 'write' ? { ...current, wants: value } : current
              )
            }
            onAboutChange={(value) =>
              setScreen((current) =>
                current.kind === 'write' ? { ...current, about: value } : current
              )
            }
            onSelectAgent={(agentId) =>
              setScreen((current) =>
                current.kind === 'write' ? { ...current, agentId } : current
              )
            }
            onLaunch={handleLaunchSearch}
          />
        ) : null}

        {screen.kind === 'searching' && selectedAgent ? (
          <FindSearchingStep
            selectedAgent={selectedAgent}
            wants={screen.wants}
            steps={screen.steps}
            matches={screen.matches}
            creatingMatchId={creatingMatchId}
            onEditRequirements={() =>
              setScreen({
                kind: 'write',
                wants: screen.wants,
                about: screen.about,
                agentId: screen.agentId,
              })
            }
            onStopSearch={() =>
              setScreen({
                kind: 'ended',
                wants: screen.wants,
                about: screen.about,
                agentId: screen.agentId,
                steps: screen.steps,
                matches: screen.matches,
              })
            }
            onInviteMatch={handleInviteMatch}
          />
        ) : null}

        {screen.kind === 'ended' && selectedAgent ? (
          <FindEndedStep
            selectedAgent={selectedAgent}
            wants={screen.wants}
            matches={screen.matches}
            creatingMatchId={creatingMatchId}
            onSearchAgain={() =>
              setScreen({
                kind: 'searching',
                wants: screen.wants,
                about: screen.about,
                agentId: screen.agentId,
                startedAt: Date.now(),
                steps: [createInitialStep()],
                matches: [],
              })
            }
            onRewriteRequirements={() =>
              setScreen({
                kind: 'write',
                wants: screen.wants,
                about: screen.about,
                agentId: screen.agentId,
              })
            }
            onInviteMatch={handleInviteMatch}
          />
        ) : null}
        </div>
      </div>
    </section>
  );
}
