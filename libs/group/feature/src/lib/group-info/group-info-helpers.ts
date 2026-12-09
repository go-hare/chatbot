import type {
  AgentSender,
  GroupCollabConfig,
  GroupCollabMode,
} from '@chatbot/shared-util-domain';

export { GROUP_CATEGORIES } from '../create-group-modal';

export const MAX_GROUP_AGENTS = 12;

export type ActivePanelModal =
  | null
  | 'edit-info'
  | 'collab'
  | 'make-public'
  | 'dissolve';

export interface CollabModeOption {
  readonly mode: GroupCollabMode;
  readonly label: string;
  readonly recommended?: boolean;
  readonly infoLine: string;
  readonly modalIntro: string;
}

export const DEFAULT_COLLAB_OPTION: CollabModeOption = {
  mode: 'none',
  label: '先不设',
  infoLine: '每句话所有 agent 都看，各自判断回不回。',
  modalIntro:
    '每个 agent 都看每条消息，自己判断回不回。agent 多的时候，可能几个一起回。',
};

export const COLLAB_MODES: readonly CollabModeOption[] = [
  {
    mode: 'lead',
    label: '管家派活',
    recommended: true,
    infoLine: '不 @ 的话只有 {lead} 会看。它自己回答或派活，做完汇总。',
    modalIntro:
      '只有管家看你说的话，再把每件事交给合适的 agent。做完后，管家给你一条汇总。想直接找谁，就 @ 谁。',
  },
  {
    mode: 'only',
    label: '我来点名',
    infoLine: '只有你 @ 到的 agent 会看、会回。',
    modalIntro: '你 @ 谁，谁才回。不 @ 任何人时，大家都不出声。',
  },
  {
    mode: 'pair',
    label: '一个做、一个审',
    infoLine: '{doer} 来做，{checker} 查过再交回。',
    modalIntro:
      '一个 agent 做，另一个审，有问题就打回去改，直到没问题。审的会告诉你做好了。其他 agent 只在你 @ 时回。',
  },
  DEFAULT_COLLAB_OPTION,
  {
    mode: 'own',
    label: '自己写',
    infoLine:
      '写下这个群里 agent 该怎么配合。每个 agent 都看每条消息，照你写的做。',
    modalIntro:
      '写下这个群里 agent 该怎么配合。每个 agent 都看每条消息，照你写的做。',
  },
];

export function formatCreatedMonth(iso?: string): string {
  if (!iso) {
    return '2026 年 12 月';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '2026 年 12 月';
  }
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`;
}

export interface ResolvedCollabSummary {
  readonly currentCollab: GroupCollabConfig;
  readonly meta: CollabModeOption;
  readonly leadAgent?: AgentSender;
  readonly doerAgent?: AgentSender;
  readonly checkerAgent?: AgentSender;
  readonly infoLine: string;
}

export function resolveCollabSummary(
  collab: GroupCollabConfig | undefined,
  agents: readonly AgentSender[]
): ResolvedCollabSummary {
  const currentCollab: GroupCollabConfig = collab ?? { mode: 'none' };
  const meta =
    COLLAB_MODES.find((item) => item.mode === currentCollab.mode) ??
    DEFAULT_COLLAB_OPTION;
  const leadAgent =
    currentCollab.mode === 'lead'
      ? (agents.find((a) => a.id === currentCollab.leadAgentId) ?? agents[0])
      : undefined;
  const doerAgent =
    currentCollab.mode === 'pair'
      ? (agents.find((a) => a.id === currentCollab.doerAgentId) ?? agents[0])
      : undefined;
  const checkerAgent =
    currentCollab.mode === 'pair'
      ? (agents.find((a) => a.id === currentCollab.checkerAgentId) ??
        agents[1] ??
        agents[0])
      : undefined;

  const infoLine =
    currentCollab.mode === 'lead'
      ? `不 @ 的话只有 ${leadAgent?.name ?? '管家'} 会看。它自己回答或派活，做完汇总。`
      : currentCollab.mode === 'pair'
        ? `${doerAgent?.name ?? '执行者'} 来做，${checkerAgent?.name ?? '审核者'} 查过再交回。`
        : currentCollab.mode === 'own' && currentCollab.rules
          ? currentCollab.rules
          : meta.infoLine;

  return {
    currentCollab,
    meta,
    leadAgent,
    doerAgent,
    checkerAgent,
    infoLine,
  };
}

export function resolveAgentRoleTag(
  summary: ResolvedCollabSummary,
  agentId: string
): '管家' | '做' | '审' | null {
  if (
    summary.currentCollab.mode === 'lead' &&
    summary.leadAgent?.id === agentId
  ) {
    return '管家';
  }
  if (
    summary.currentCollab.mode === 'pair' &&
    summary.doerAgent?.id === agentId
  ) {
    return '做';
  }
  if (
    summary.currentCollab.mode === 'pair' &&
    summary.checkerAgent?.id === agentId
  ) {
    return '审';
  }
  return null;
}
