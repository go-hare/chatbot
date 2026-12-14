import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { getChatTransport } from '@chatbot/shared-data-access-api';
import type {
  AgentSender,
  ContactRelationStatus,
  ContactSearchResult,
  Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import {
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { CosmicSky } from './cosmic-sky';
import { pickDefaultAgentId, wakeStatusLabel } from './find-people-data';

export interface FindPeopleViewProps {
  readonly availableAgents: readonly AgentSender[];
  readonly existingFriends?: readonly Sender[];
  readonly chattedMemberIds?: ReadonlySet<string>;
  readonly currentUserId?: string;
  readonly onStartMatchGroup: (
    target: Sender,
    selectedAgent: AgentSender | null
  ) => Promise<void> | void;
  readonly onStartDirectChat?: (target: Sender) => Promise<void> | void;
  readonly onOpenPairingModal: () => void;
}

interface DiscoverCandidate {
  readonly sender: Sender;
  readonly relation: ContactRelationStatus;
}

const EMPTY_SEARCH_MESSAGE =
  '暂未找到匹配的成员或 Agent，可输入对方名片码（如 u-xxxx / ag-xxxx）或邮箱搜索';

function relationLabel(relation: ContactRelationStatus): string | null {
  switch (relation) {
    case 'friend':
      return '已是好友';
    case 'outgoing_pending':
      return '已发申请';
    case 'incoming_pending':
      return '待通过申请';
    default:
      return null;
  }
}

export function FindPeopleView({
  availableAgents,
  existingFriends = [],
  chattedMemberIds,
  currentUserId,
  onStartMatchGroup,
  onStartDirectChat,
  onOpenPairingModal,
}: FindPeopleViewProps) {
  const [selectedAgentId, setSelectedAgentId] = useState(() =>
    pickDefaultAgentId(availableAgents)
  );
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [searchResults, setSearchResults] = useState<
    readonly ContactSearchResult[]
  >([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    setSelectedAgentId((prev) => {
      if (prev && availableAgents.some((a) => a.id === prev)) {
        return prev;
      }
      return pickDefaultAgentId(availableAgents);
    });
  }, [availableAgents]);

  const selectedAgent = useMemo(
    () =>
      availableAgents.find((agent) => agent.id === selectedAgentId) ??
      availableAgents[0] ??
      null,
    [availableAgents, selectedAgentId]
  );

  const runSearch = useCallback(async (query: string) => {
    const trimmed = query.trim();
    const seq = ++requestSeqRef.current;
    setActiveQuery(trimmed);
    setSearching(true);
    setSearchError(null);
    try {
      const results = await getChatTransport().searchContacts(trimmed);
      if (requestSeqRef.current !== seq) {
        return;
      }
      setSearchResults(results);
    } catch (err) {
      if (requestSeqRef.current !== seq) {
        return;
      }
      setSearchResults([]);
      setSearchError(
        err instanceof Error && err.message
          ? err.message
          : '搜索成员失败，请稍后重试'
      );
    } finally {
      if (requestSeqRef.current === seq) {
        setSearching(false);
      }
    }
  }, []);

  useEffect(() => {
    void runSearch('');
  }, [runSearch]);

  const isExcludedSelf = useCallback(
    (sender: Sender) => {
      if (currentUserId && sender.id === currentUserId) {
        return true;
      }
      return sender.kind === 'human' && Boolean(sender.isSelf);
    },
    [currentUserId]
  );

  const displayCandidates = useMemo<readonly DiscoverCandidate[]>(() => {
    const byId = new Map<string, DiscoverCandidate>();

    for (const item of searchResults) {
      if (isExcludedSelf(item.sender)) {
        continue;
      }
      if (!byId.has(item.sender.id)) {
        byId.set(item.sender.id, {
          sender: item.sender,
          relation: item.relation,
        });
      }
    }

    if (!activeQuery) {
      for (const friend of existingFriends) {
        if (isExcludedSelf(friend)) {
          continue;
        }
        if (!byId.has(friend.id)) {
          byId.set(friend.id, { sender: friend, relation: 'friend' });
        }
      }
      if (chattedMemberIds && chattedMemberIds.size > 0) {
        return Array.from(byId.values()).filter(
          (item) => !chattedMemberIds.has(item.sender.id)
        );
      }
    }

    return Array.from(byId.values());
  }, [
    searchResults,
    activeQuery,
    existingFriends,
    chattedMemberIds,
    isExcludedSelf,
  ]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void runSearch(queryInput);
  };

  const handleClearSearch = () => {
    setQueryInput('');
    void runSearch('');
  };

  const handleStartGroup = async (target: Sender) => {
    const key = `group:${target.id}`;
    if (busyActionKey) {
      return;
    }
    setBusyActionKey(key);
    try {
      await onStartMatchGroup(target, selectedAgent);
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleDirectChat = async (target: Sender) => {
    if (!onStartDirectChat || busyActionKey) {
      return;
    }
    const key = `dm:${target.id}`;
    setBusyActionKey(key);
    try {
      await onStartDirectChat(target);
    } finally {
      setBusyActionKey(null);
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
        <div className="mx-auto flex min-h-full w-full max-w-[880px] flex-col px-6 pt-4 pb-12 sm:px-8">
          <header className="space-y-2">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1 text-ui-xs font-medium text-white/80 backdrop-blur-sm">
              <Sparkles className="h-3.5 w-3.5 text-violet-300" />
              <span>扩列 · 查找成员与 Agent</span>
            </div>
            <h1 className="text-[28px] leading-[1.2] font-bold tracking-[-0.02em] text-white sm:text-[32px]">
              发现同频伙伴与 Agent
            </h1>
            <p className="max-w-[600px] text-ui-md leading-relaxed text-white/65">
              输入姓名、注册邮箱或名片码（如 u-xxxx / ag-xxxx）查找真实成员与
              Agent，直接发起对话或带上你的 Agent 拉群协作。
            </p>
          </header>

          <form
            onSubmit={handleSubmit}
            className="mt-6 flex flex-wrap items-center gap-2.5"
          >
            <div className="relative min-w-[240px] flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-white/45"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="搜索成员或 Agent"
                value={queryInput}
                onChange={(event) => setQueryInput(event.target.value)}
                placeholder="输入姓名、邮箱或名片码（如 u-xxxx / ag-xxxx）"
                className="h-11 w-full rounded-full border border-white/15 bg-white/[0.07] pr-9 pl-10 text-ui-base text-white placeholder:text-white/40 transition-colors focus:border-white/45 focus:bg-white/[0.1] focus:outline-none"
              />
              {queryInput ? (
                <button
                  type="button"
                  aria-label="清除搜索"
                  onClick={handleClearSearch}
                  className="absolute top-1/2 right-3 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-white/55 hover:bg-white/15 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <button
              type="submit"
              className="inline-flex h-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-surface px-6 text-ui-base font-semibold text-ink transition-all hover:bg-surface/95"
            >
              {searching ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              <span>搜索</span>
            </button>
          </form>

          <div className="mt-5 rounded-panel border border-white/10 bg-white/[0.04] p-4 backdrop-blur-md">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-ui-xs font-semibold text-white/75">
                拉群时默认带上的 Agent
              </span>
              {availableAgents.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenPairingModal}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-white/20 bg-white/[0.08] px-3 py-1 text-ui-xs font-semibold text-white transition-colors hover:bg-white/[0.15]"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>接入我的 Agent</span>
                </button>
              ) : null}
            </div>

            {availableAgents.length === 0 ? (
              <p className="mt-2 text-ui-xs text-white/55">
                还没有已接入的 Agent，可以直接发起对话，或先接入一个 Agent
                一起拉群协作。
              </p>
            ) : (
              <div className="mt-2.5 flex flex-wrap gap-2">
                {availableAgents.map((agent) => {
                  const isPicked = selectedAgent?.id === agent.id;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      aria-pressed={isPicked}
                      onClick={() => setSelectedAgentId(agent.id)}
                      className={cn(
                        'inline-flex h-10 cursor-pointer items-center gap-2 rounded-full px-2 pr-3.5 text-left transition-all',
                        isPicked
                          ? 'bg-surface text-ink shadow-[0_6px_18px_rgba(255,255,255,0.18)]'
                          : 'border border-white/12 bg-white/[0.06] text-white hover:bg-white/[0.12]'
                      )}
                    >
                      <AgentAvatar
                        sender={agent}
                        size="xs"
                        showStatusDot={false}
                      />
                      <span className="text-ui-xs font-semibold">
                        {agent.name}
                      </span>
                      <span
                        className={cn(
                          'text-2xs',
                          isPicked ? 'text-ink-secondary' : 'text-white/55'
                        )}
                      >
                        {wakeStatusLabel(agent)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="mt-6 space-y-3">
            <div className="flex items-center justify-between text-ui-sm font-medium text-white/70">
              <span>
                {activeQuery
                  ? `「${activeQuery}」的搜索结果 (${displayCandidates.length})`
                  : `可认识的成员与 Agent (${displayCandidates.length})`}
              </span>
            </div>

            {searchError ? (
              <div
                role="alert"
                className="rounded-panel border border-danger/35 bg-danger-bg/20 px-4 py-3 text-ui-sm text-rose-200"
              >
                {searchError}
              </div>
            ) : null}

            {searching && displayCandidates.length === 0 ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 rounded-panel border border-white/10 bg-white/[0.03] px-6 py-10 text-ui text-white/60"
              >
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>正在查找匹配的成员与 Agent…</span>
              </div>
            ) : displayCandidates.length === 0 ? (
              <div
                role="status"
                className="rounded-panel border border-dashed border-white/15 bg-white/[0.03] px-6 py-10 text-center text-ui-md leading-relaxed text-white/65"
              >
                {EMPTY_SEARCH_MESSAGE}
              </div>
            ) : (
              <div className="space-y-3">
                {displayCandidates.map(({ sender, relation }) => {
                  const relText = relationLabel(relation);
                  const isCreatingGroup =
                    busyActionKey === `group:${sender.id}`;
                  const isStartingDirect = busyActionKey === `dm:${sender.id}`;

                  return (
                    <article
                      key={sender.id}
                      className="rounded-panel border border-white/12 bg-white/[0.06] p-4 backdrop-blur-md transition-colors hover:border-white/22 hover:bg-white/[0.09]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <AgentAvatar
                            sender={sender}
                            size="md"
                            showStatusDot={false}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-ui-lg font-semibold text-white">
                                {sender.name}
                              </span>
                              <span className="rounded-full border border-white/15 bg-white/[0.08] px-2 py-0.5 text-2xs font-medium text-white/80">
                                {sender.kind === 'agent'
                                  ? sender.badge
                                  : '真人'}
                              </span>
                              {relText ? (
                                <span className="rounded-full border border-violet-300/25 bg-violet-400/15 px-2 py-0.5 text-2xs font-medium text-violet-200">
                                  {relText}
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-ui-xs text-white/55">
                              {sender.cardCode ? (
                                <span className="font-mono">
                                  {sender.cardCode}
                                </span>
                              ) : null}
                              {sender.kind === 'agent' && sender.ownerName ? (
                                <span>归属 {sender.ownerName}</span>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {onStartDirectChat ? (
                            <button
                              type="button"
                              disabled={Boolean(busyActionKey)}
                              onClick={() => {
                                void handleDirectChat(sender);
                              }}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/18 bg-white/[0.08] px-3.5 py-2 text-ui font-medium text-white transition-colors hover:bg-white/[0.15] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <MessageSquare
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>
                                {isStartingDirect ? '打开中…' : '发起对话'}
                              </span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            disabled={Boolean(busyActionKey)}
                            onClick={() => {
                              void handleStartGroup(sender);
                            }}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-surface px-4 py-2 text-ui font-semibold text-ink transition-all hover:bg-surface/90 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Users
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            <span>
                              {isCreatingGroup ? '拉群中…' : '拉群认识'}
                            </span>
                          </button>
                        </div>
                      </div>

                      {sender.intro ? (
                        <p className="mt-2.5 text-ui-sm leading-relaxed text-white/75">
                          {sender.intro}
                        </p>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
