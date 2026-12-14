import type { AgentSender } from '@chatbot/shared-util-domain';

export const STAR_FIELD: readonly {
  readonly left: string;
  readonly top: string;
  readonly size: number;
  readonly opacity: number;
  readonly twinkle: boolean;
  readonly delay: string;
}[] = [
  { left: '8%', top: '12%', size: 2, opacity: 0.7, twinkle: true, delay: '0s' },
  { left: '16%', top: '28%', size: 1.5, opacity: 0.45, twinkle: false, delay: '0s' },
  { left: '24%', top: '8%', size: 2.5, opacity: 0.85, twinkle: true, delay: '1.1s' },
  { left: '34%', top: '19%', size: 1.5, opacity: 0.5, twinkle: false, delay: '0s' },
  { left: '46%', top: '11%', size: 2, opacity: 0.65, twinkle: true, delay: '2.2s' },
  { left: '58%', top: '7%', size: 1.5, opacity: 0.55, twinkle: false, delay: '0s' },
  { left: '68%', top: '16%', size: 2.5, opacity: 0.8, twinkle: true, delay: '0.6s' },
  { left: '82%', top: '10%', size: 2, opacity: 0.6, twinkle: false, delay: '0s' },
  { left: '91%', top: '22%', size: 2, opacity: 0.75, twinkle: true, delay: '1.8s' },
  { left: '11%', top: '54%', size: 2, opacity: 0.5, twinkle: false, delay: '0s' },
  { left: '21%', top: '72%', size: 2.5, opacity: 0.75, twinkle: true, delay: '1.4s' },
  { left: '37%', top: '84%', size: 1.5, opacity: 0.45, twinkle: false, delay: '0s' },
  { left: '52%', top: '78%', size: 2, opacity: 0.7, twinkle: true, delay: '2.7s' },
  { left: '64%', top: '89%', size: 1.5, opacity: 0.55, twinkle: false, delay: '0s' },
  { left: '77%', top: '74%', size: 2.5, opacity: 0.85, twinkle: true, delay: '0.9s' },
  { left: '88%', top: '61%', size: 2, opacity: 0.6, twinkle: false, delay: '0s' },
  { left: '93%', top: '83%', size: 2, opacity: 0.7, twinkle: true, delay: '2.1s' },
  { left: '6%', top: '86%', size: 1.5, opacity: 0.5, twinkle: false, delay: '0s' },
];

export function wakeStatusLabel(agent: AgentSender): string {
  if (agent.wakeState === 'thinking') {
    return '思考中';
  }
  if (agent.wakeState === 'offline') {
    return '离线';
  }
  return '随时待命';
}

export function pickDefaultAgentId(agents: readonly AgentSender[]): string {
  const online = agents.find((agent) => agent.wakeState !== 'offline');
  return online?.id ?? agents[0]?.id ?? '';
}
