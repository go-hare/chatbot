import { useEffect, useMemo, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import type {
  AgentSender,
  SkillEntry,
  SkillRoot,
} from '@chatbot/shared-util-domain';
import { Modal, cn } from '@chatbot/shared-ui';
import { ArrowLeft, Download, Loader2, RefreshCw, Server } from 'lucide-react';

function rootBadgeSpec(skill: SkillEntry): {
  readonly label: string;
  readonly className: string;
} {
  switch (skill.root) {
    case 'workspace':
      return {
        label: 'workspace',
        className: 'bg-status-online-bg text-status-online-ink',
      };
    case 'plugin':
      return {
        label: skill.plugin ? `plugin · ${skill.plugin}` : 'plugin',
        className: 'bg-brand-violet-soft text-brand-violet',
      };
    case 'provider':
      return {
        label: 'provider',
        className: 'bg-status-warn-bg text-status-warn-ink',
      };
    case 'universal':
      return {
        label: 'universal',
        className: 'bg-surface-subtle text-ink-secondary',
      };
  }
}

function summarizeMcpConfig(agent: AgentSender): string {
  if (agent.mcpConfigRedacted) {
    return '已配置 MCP 服务（密钥已脱敏）';
  }
  const raw = agent.mcpConfigJson?.trim();
  if (!raw) {
    return '未配置 MCP 服务（可在「设置」中添加）';
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      const servers =
        typeof record['mcpServers'] === 'object' &&
        record['mcpServers'] !== null
          ? Object.keys(record['mcpServers'] as Record<string, unknown>)
          : Object.keys(record);
      if (servers.length > 0) {
        return `已配置 ${servers.length} 个 MCP 服务：${servers.slice(0, 3).join('、')}`;
      }
    }
    return '已配置自定义 MCP JSON';
  } catch {
    return '已填写 MCP 配置（JSON 待校验）';
  }
}

interface StatusNotice {
  readonly kind: 'success' | 'error';
  readonly message: string;
}

export interface AgentSkillsViewProps {
  readonly agent: AgentSender;
  readonly onBack: () => void;
}

export function AgentSkillsView({ agent, onBack }: AgentSkillsViewProps) {
  const syncAgentSkills = useAgentStore((s) => s.syncAgentSkills);
  const toggleAgentSkill = useAgentStore((s) => s.toggleAgentSkill);
  const importAgentSkill = useAgentStore((s) => s.importAgentSkill);
  const listAgentSkills = useAgentStore((s) => s.listAgentSkills);

  const [skills, setSkills] = useState<readonly SkillEntry[]>(
    agent.skills ?? []
  );
  const [runtimeSkills, setRuntimeSkills] = useState<readonly SkillEntry[]>(
    agent.runtimeSkills ?? []
  );
  const [syncing, setSyncing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<StatusNotice | null>(null);

  useEffect(() => {
    setSkills(agent.skills ?? []);
    setRuntimeSkills(agent.runtimeSkills ?? []);
  }, [agent.id, agent.skills, agent.runtimeSkills]);

  useEffect(() => {
    let cancelled = false;
    void listAgentSkills(agent.id)
      .then((bundle) => {
        if (!cancelled) {
          setSkills(bundle.skills);
          setRuntimeSkills(bundle.runtimeSkills);
        }
      })
      .catch(() => {
        // Keep local agent skill snapshot if transport does not know this agent
      });
    return () => {
      cancelled = true;
    };
  }, [agent.id, listAgentSkills]);

  const { workspaceSkills, syncedSkills, workspaceSkillKeys } = useMemo(() => {
    const merged: SkillEntry[] = [];
    const seen = new Set<string>();
    for (const item of [...skills, ...runtimeSkills]) {
      const id = `${item.root}:${item.key}`;
      if (!seen.has(id)) {
        seen.add(id);
        merged.push(item);
      }
    }
    const ws = merged.filter((item) => item.root === 'workspace');
    const other = merged.filter((item) => item.root !== 'workspace');
    return {
      workspaceSkills: ws,
      syncedSkills: other,
      workspaceSkillKeys: new Set(ws.map((item) => item.key)),
    };
  }, [skills, runtimeSkills]);

  const handleSync = async () => {
    if (syncing) {
      return;
    }
    setSyncing(true);
    setNotice(null);
    try {
      const bundle = await syncAgentSkills(agent.id);
      setSkills(bundle.skills);
      setRuntimeSkills(bundle.runtimeSkills);
      setNotice({ kind: 'success', message: '已同步本机技能与插件清单' });
    } catch (err) {
      setNotice({
        kind: 'error',
        message:
          err instanceof Error && err.message
            ? err.message
            : '同步失败，请稍后重试',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleToggle = async (skill: SkillEntry) => {
    const token = `${skill.root}:${skill.key}`;
    setBusyKey(token);
    setNotice(null);
    try {
      const bundle = await toggleAgentSkill(
        agent.id,
        skill.key,
        skill.root,
        !skill.enabled
      );
      setSkills(bundle.skills);
      setRuntimeSkills(bundle.runtimeSkills);
    } catch (err) {
      setNotice({
        kind: 'error',
        message:
          err instanceof Error && err.message
            ? err.message
            : `切换技能「${skill.name}」失败，请稍后重试`,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleImport = async (skill: SkillEntry) => {
    const token = `import:${skill.root}:${skill.key}`;
    setBusyKey(token);
    setNotice(null);
    try {
      const targetRoot: SkillRoot = 'workspace';
      const bundle = await importAgentSkill(agent.id, skill.key, targetRoot);
      setSkills(bundle.skills);
      setRuntimeSkills(bundle.runtimeSkills);
      setNotice({
        kind: 'success',
        message: `已将「${skill.name}」导入工作区`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        message:
          err instanceof Error && err.message
            ? err.message
            : `导入技能「${skill.name}」失败，请稍后重试`,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const renderSkillRow = (skill: SkillEntry, allowImport: boolean) => {
    const badge = rootBadgeSpec(skill);
    const toggleToken = `${skill.root}:${skill.key}`;
    const importToken = `import:${skill.root}:${skill.key}`;
    const alreadyInWorkspace = workspaceSkillKeys.has(skill.key);

    return (
      <div
        key={`${skill.root}:${skill.key}`}
        className="flex items-start gap-3 px-4 py-3"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ui-md font-semibold text-ink">
              {skill.name}
            </span>
            <span
              className={cn(
                'inline-flex items-center rounded-full px-2 py-[1px] text-2xs font-semibold',
                badge.className
              )}
            >
              {badge.label}
            </span>
          </div>
          {skill.description ? (
            <p className="mt-0.5 text-ui-xs leading-relaxed text-ink-muted">
              {skill.description}
            </p>
          ) : null}
          {allowImport ? (
            <div className="mt-2">
              <button
                type="button"
                disabled={alreadyInWorkspace || busyKey === importToken}
                onClick={() => void handleImport(skill)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface-subtle px-2.5 py-1 text-2xs font-semibold text-ink transition-colors hover:bg-surface-hover disabled:cursor-default disabled:opacity-55"
              >
                <Download className="h-3 w-3" />
                <span>{alreadyInWorkspace ? '已在工作区' : '导入工作区'}</span>
              </button>
            </div>
          ) : null}
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={skill.enabled}
          aria-label={`切换技能 ${skill.name}`}
          disabled={busyKey === toggleToken}
          onClick={() => void handleToggle(skill)}
          className={cn(
            'relative mt-0.5 inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50',
            skill.enabled ? 'bg-surface-inverse' : 'bg-line-strong'
          )}
        >
          <span
            className={cn(
              'inline-block h-[18px] w-[18px] rounded-full bg-surface shadow-card transition-transform',
              skill.enabled ? 'translate-x-[18px]' : 'translate-x-[2px]'
            )}
          />
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 pr-9">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface-subtle px-2.5 py-1 text-ui-xs font-semibold text-ink transition-colors hover:bg-surface-hover"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回</span>
          </button>
          <Modal.Heading className="truncate text-[17px] font-bold tracking-[-0.015em] text-ink">
            技能与插件
          </Modal.Heading>
        </div>

        <button
          type="button"
          disabled={syncing}
          onClick={() => void handleSync()}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-surface-subtle px-3 py-1.5 text-ui-xs font-semibold text-ink transition-colors hover:bg-surface-hover disabled:cursor-wait disabled:opacity-70"
        >
          {syncing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          <span>同步本机技能</span>
        </button>
      </div>

      {notice ? (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={cn(
            'rounded-item px-3 py-2 text-ui-xs font-medium',
            notice.kind === 'error'
              ? 'bg-danger-bg text-danger'
              : 'bg-status-online-bg text-status-online-ink'
          )}
        >
          {notice.message}
        </div>
      ) : null}

      <section className="space-y-2">
        <h3 className="px-1 text-ui-xs font-semibold text-ink-muted">
          工作区技能 ({workspaceSkills.length})
        </h3>
        <div className="overflow-hidden rounded-bubble border border-line bg-surface divide-y divide-line">
          {workspaceSkills.length === 0 ? (
            <div className="px-4 py-4 text-center text-ui-xs text-ink-subtle">
              暂未挂载工作区技能
            </div>
          ) : (
            workspaceSkills.map((skill) => renderSkillRow(skill, false))
          )}
        </div>
      </section>

      <section className="space-y-2">
        <h3 className="px-1 text-ui-xs font-semibold text-ink-muted">
          本机同步技能与插件 ({syncedSkills.length})
        </h3>
        <div className="overflow-hidden rounded-bubble border border-line bg-surface divide-y divide-line">
          {syncedSkills.length === 0 ? (
            <div className="px-4 py-4 text-center text-ui-xs text-ink-subtle">
              暂无本机同步技能，可点击右上角「同步本机技能」发现本机能力
            </div>
          ) : (
            syncedSkills.map((skill) => renderSkillRow(skill, true))
          )}
        </div>
      </section>

      <div className="flex items-center gap-2 rounded-card border border-line bg-surface-muted px-3.5 py-2.5 text-ui-xs text-ink-secondary">
        <Server className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
        <span className="truncate">{summarizeMcpConfig(agent)}</span>
      </div>
    </div>
  );
}
