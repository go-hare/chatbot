import type { AgentSender, SkillEntry } from '@chatbot/shared-util-domain';
import { ChevronRight, Puzzle } from 'lucide-react';

export function countAgentSkillsAndPlugins(agent: AgentSender): {
  readonly skillCount: number;
  readonly pluginCount: number;
} {
  const seen = new Set<string>();
  const all: SkillEntry[] = [];
  for (const item of [...(agent.skills ?? []), ...(agent.runtimeSkills ?? [])]) {
    const key = `${item.root}:${item.key}`;
    if (!seen.has(key)) {
      seen.add(key);
      all.push(item);
    }
  }
  let skillCount = 0;
  let pluginCount = 0;
  for (const item of all) {
    if (item.root === 'plugin' || Boolean(item.plugin)) {
      pluginCount += 1;
    } else {
      skillCount += 1;
    }
  }
  return { skillCount, pluginCount };
}

export interface AgentSkillsRowProps {
  readonly agent: AgentSender;
  readonly onOpenSkills: () => void;
  readonly onOpenAllSettings: () => void;
}

export function AgentSkillsRow({
  agent,
  onOpenSkills,
  onOpenAllSettings,
}: AgentSkillsRowProps) {
  const { skillCount, pluginCount } = countAgentSkillsAndPlugins(agent);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="技能与插件"
      onClick={onOpenSkills}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenSkills();
        }
      }}
      className="flex w-full cursor-pointer items-center gap-3.5 bg-surface px-4 py-3.5 text-left transition-colors hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-line-ink/20 focus-visible:outline-none focus-visible:ring-inset"
    >
      <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-surface-subtle text-ink">
        <Puzzle className="h-[18px] w-[18px]" />
      </span>

      <div className="min-w-0 flex-1">
        <div className="text-ui-lg font-bold text-ink">技能与插件</div>
        <div className="mt-0.5 text-ui text-ink-muted">
          {skillCount} 个技能 · {pluginCount} 个插件
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onOpenAllSettings();
          }}
          className="inline-flex cursor-pointer items-center rounded-full bg-surface-subtle px-3.5 py-1.5 text-ui font-medium text-ink transition-colors hover:bg-surface-hover"
        >
          设置
        </button>
        <ChevronRight className="h-4 w-4 text-ink-subtle" />
      </div>
    </div>
  );
}
