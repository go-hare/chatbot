import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AgentSender,
  Workspace,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import { Building2, Check, ChevronDown, Plus, Users } from 'lucide-react';

export interface WorkspaceSwitcherProps {
  readonly workspaces: readonly Workspace[];
  readonly activeWorkspaceId?: string;
  readonly members?: readonly WorkspaceMember[];
  readonly agents?: readonly AgentSender[];
  readonly onSwitchWorkspace?: (workspaceId: string) => void | Promise<void>;
  readonly onCreateWorkspace?: (
    name: string,
    issuePrefix?: string
  ) => void | Promise<void>;
}

export function WorkspaceSwitcher({
  workspaces,
  activeWorkspaceId,
  members = [],
  agents = [],
  onSwitchWorkspace,
  onCreateWorkspace,
}: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPrefix, setNewPrefix] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const activeWorkspace =
    workspaces.find((ws) => ws.id === activeWorkspaceId) ??
    workspaces[0] ??
    null;

  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (containerRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [open]);

  if (!activeWorkspace) {
    return null;
  }

  const handleSelect = (workspaceId: string) => {
    setOpen(false);
    if (workspaceId !== activeWorkspace.id) {
      void onSwitchWorkspace?.(workspaceId);
    }
  };

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      await onCreateWorkspace?.(trimmed, newPrefix.trim() || undefined);
      setNewName('');
      setNewPrefix('');
      setCreating(false);
      setOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div ref={containerRef} className="relative mb-2.5">
      <button
        type="button"
        aria-label="切换组织"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          'flex w-full cursor-pointer items-center justify-between gap-2 rounded-item border border-line bg-surface/85 px-2.5 py-1.5 text-left transition-colors hover:bg-surface',
          open && 'border-line-strong bg-surface shadow-card'
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-chip bg-brand-violet-soft text-brand-violet">
            <Building2 className="h-3.5 w-3.5" />
          </span>
          <span className="truncate text-ui-xs font-semibold text-ink">
            {activeWorkspace.name}
          </span>
        </span>
        <ChevronDown
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform',
            open && 'rotate-180'
          )}
        />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="组织切换器"
          className="absolute top-[calc(100%+6px)] right-0 left-0 z-40 max-h-[420px] overflow-y-auto rounded-card border border-line bg-surface p-2 shadow-popover"
        >
          <div className="px-2 py-1 text-2xs font-semibold text-ink-subtle">
            切换组织
          </div>
          <div className="space-y-0.5">
            {workspaces.map((ws) => {
              const isCurrent = ws.id === activeWorkspace.id;
              return (
                <button
                  key={ws.id}
                  type="button"
                  onClick={() => handleSelect(ws.id)}
                  className={cn(
                    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-item px-2.5 py-2 text-left transition-colors',
                    isCurrent
                      ? 'bg-brand-violet-soft text-brand-violet'
                      : 'text-ink hover:bg-surface-muted'
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-ui font-semibold">
                      {ws.name}
                    </div>
                    <div className="truncate text-2xs text-ink-muted">
                      前缀 {ws.issuePrefix}
                    </div>
                  </div>
                  {isCurrent ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-brand-violet" />
                  ) : null}
                </button>
              );
            })}
          </div>

          {onCreateWorkspace ? (
            <div className="mt-2 border-t border-line pt-2">
              {creating ? (
                <form
                  onSubmit={(event) => void handleCreateSubmit(event)}
                  className="space-y-1.5 rounded-item bg-surface-muted p-2"
                >
                  <input
                    type="text"
                    aria-label="新组织名称"
                    placeholder="输入组织名称，如 Pachat 产品团队"
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    className="ui-input h-8 w-full px-2.5 text-ui-xs"
                    autoFocus
                  />
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      aria-label="任务前缀（可选）"
                      placeholder="前缀（如 PROD）"
                      value={newPrefix}
                      onChange={(event) =>
                        setNewPrefix(event.target.value.toUpperCase())
                      }
                      maxLength={8}
                      className="ui-input h-8 w-24 px-2 text-ui-xs font-mono uppercase"
                    />
                    <button
                      type="submit"
                      disabled={!newName.trim() || submitting}
                      className="ui-btn-primary h-8 flex-1 cursor-pointer rounded-control px-2.5 text-ui-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {submitting ? '创建中…' : '创建'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCreating(false);
                        setNewName('');
                        setNewPrefix('');
                      }}
                      className="ui-btn-secondary h-8 cursor-pointer rounded-control px-2 text-ui-xs font-medium"
                    >
                      取消
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-item px-2.5 py-1.5 text-ui-xs font-semibold text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>新建组织</span>
                </button>
              )}
            </div>
          ) : null}

          {members.length > 0 || agents.length > 0 ? (
            <div className="mt-2 space-y-2 border-t border-line pt-2">
              {members.length > 0 ? (
                <div>
                  <div className="mb-1 flex items-center gap-1 px-2 text-2xs font-semibold text-ink-subtle">
                    <Users className="h-3 w-3" />
                    <span>组织成员 ({members.length})</span>
                  </div>
                  <div className="flex flex-wrap gap-1 px-1.5">
                    {members.map((member) => (
                      <span
                        key={member.id}
                        className="inline-flex items-center gap-1 rounded-full bg-surface-subtle px-2 py-0.5 text-2xs font-medium text-ink-secondary"
                      >
                        <span className="truncate max-w-[90px]">
                          {member.name}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              {agents.length > 0 ? (
                <div>
                  <div className="mb-1 px-2 text-2xs font-semibold text-ink-subtle">
                    组织全部 Agent ({agents.length})
                  </div>
                  <div className="space-y-1 px-1">
                    {agents.map((agent) => (
                      <div
                        key={agent.id}
                        className="flex items-center gap-2 rounded-chip px-1.5 py-1 text-2xs text-ink-secondary"
                      >
                        <AgentAvatar
                          sender={agent}
                          size="xs"
                          showStatusDot={false}
                        />
                        <span className="truncate font-medium text-ink">
                          {agent.ownerName
                            ? `${agent.ownerName} · ${agent.name}`
                            : agent.name}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
