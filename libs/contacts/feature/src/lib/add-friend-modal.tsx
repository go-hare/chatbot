import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useContactsStore } from '@chatbot/contacts-data-access';
import {
  resolveAgentPlatformMeta,
  type AgentSender,
  type ContactSearchResult,
  type HumanSender,
  type SendFriendRequestInput,
  type SendFriendRequestResult,
  type Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, PlatformBadge, cn } from '@chatbot/shared-ui';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  Search,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';

export interface AddFriendModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly currentUser: HumanSender | null;
  readonly ownAgents: readonly AgentSender[];
  readonly initialForMember?: Sender | null;
  readonly onSearchContacts?: (
    query: string,
    forMemberId?: string
  ) => Promise<readonly ContactSearchResult[]>;
  readonly onSendFriendRequest?: (
    input: SendFriendRequestInput
  ) => Promise<SendFriendRequestResult>;
  readonly onRespondFriendRequest?: (
    requestId: string,
    action: 'accept' | 'ignore'
  ) => Promise<void> | void;
  readonly onSelectSender?: (sender: Sender) => void;
}

interface FeedbackBanner {
  readonly tone: 'success' | 'error';
  readonly message: string;
}

interface IdentityOption {
  readonly member: Sender;
  readonly label: string;
}

const SEARCH_DEBOUNCE_MS = 220;

export function AddFriendModal({
  isOpen,
  onOpenChange,
  currentUser,
  ownAgents,
  initialForMember = null,
  onSearchContacts,
  onSendFriendRequest,
  onRespondFriendRequest,
  onSelectSender,
}: AddFriendModalProps) {
  const identities = useMemo<readonly IdentityOption[]>(
    () => [
      ...(currentUser ? [{ member: currentUser as Sender, label: '你' }] : []),
      ...ownAgents.map((agent) => ({
        member: agent as Sender,
        label: agent.name,
      })),
    ],
    [currentUser, ownAgents]
  );

  const resolveInitialMemberId = useCallback((): string | null => {
    if (
      initialForMember &&
      identities.some((opt) => opt.member.id === initialForMember.id)
    ) {
      return initialForMember.id;
    }
    return currentUser?.id ?? ownAgents[0]?.id ?? null;
  }, [initialForMember, identities, currentUser, ownAgents]);

  const [activeForMemberId, setActiveForMemberId] = useState<string | null>(
    resolveInitialMemberId
  );
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<readonly ContactSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [expandedCandidateId, setExpandedCandidateId] = useState<string | null>(
    null
  );
  const [noteDraft, setNoteDraft] = useState('');
  const [pendingCandidateId, setPendingCandidateId] = useState<string | null>(
    null
  );
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);

  const searchSeqRef = useRef(0);
  const mutationSessionRef = useRef(0);
  const wasOpenRef = useRef(false);
  const resolveInitialMemberIdRef = useRef(resolveInitialMemberId);
  resolveInitialMemberIdRef.current = resolveInitialMemberId;
  const debounceTimerRef = useRef<number | null>(null);

  const activeIdentity = useMemo(
    () =>
      identities.find((opt) => opt.member.id === activeForMemberId) ??
      identities[0] ??
      null,
    [identities, activeForMemberId]
  );

  const runSearch = useCallback(
    async (searchText: string, forMemberId?: string) => {
      const seq = ++searchSeqRef.current;
      setIsSearching(true);
      try {
        const searchFn =
          onSearchContacts ?? useContactsStore.getState().searchContacts;
        const found = await searchFn(searchText, forMemberId);
        if (searchSeqRef.current !== seq) {
          return;
        }
        setResults(found);
        setFeedback((prev) => (prev?.tone === 'error' ? null : prev));
      } catch (error) {
        if (searchSeqRef.current !== seq) {
          return;
        }
        setResults([]);
        setFeedback({
          tone: 'error',
          message:
            error instanceof Error && error.message
              ? error.message
              : '搜索联系人失败，请稍后重试',
        });
      } finally {
        if (searchSeqRef.current === seq) {
          setIsSearching(false);
        }
      }
    },
    [onSearchContacts]
  );

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      mutationSessionRef.current += 1;
      searchSeqRef.current += 1;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      setPendingCandidateId(null);
      return;
    }
    if (wasOpenRef.current) {
      return;
    }
    wasOpenRef.current = true;
    mutationSessionRef.current += 1;
    const nextMemberId = resolveInitialMemberIdRef.current();
    setActiveForMemberId(nextMemberId);
    setQuery('');
    setExpandedCandidateId(null);
    setNoteDraft('');
    setPendingCandidateId(null);
    setFeedback(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const forMemberId = activeIdentity?.member.id;
    const trimmed = query.trim();
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (trimmed.length === 0) {
      void runSearch('', forMemberId);
      return;
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void runSearch(trimmed, forMemberId);
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [isOpen, query, activeIdentity?.member.id, runSearch]);

  const handleSubmitSearch = (event: FormEvent) => {
    event.preventDefault();
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setFeedback(null);
    void runSearch(query.trim(), activeIdentity?.member.id);
  };

  const handleSelectIdentity = (memberId: string) => {
    if (memberId === activeIdentity?.member.id) {
      return;
    }
    mutationSessionRef.current += 1;
    setActiveForMemberId(memberId);
    setExpandedCandidateId(null);
    setNoteDraft('');
    setPendingCandidateId(null);
    setFeedback(null);
  };

  const handleOpenNoteComposer = (candidateId: string) => {
    if (pendingCandidateId !== null) {
      return;
    }
    setFeedback(null);
    setExpandedCandidateId((prev) => (prev === candidateId ? null : candidateId));
    setNoteDraft('');
  };

  const handleConfirmSendRequest = async (candidate: ContactSearchResult) => {
    if (pendingCandidateId) {
      return;
    }
    const session = mutationSessionRef.current;
    setPendingCandidateId(candidate.sender.id);
    setFeedback(null);
    try {
      const sendFn =
        onSendFriendRequest ?? useContactsStore.getState().sendFriendRequest;
      const trimmedNote = noteDraft.trim();
      const result = await sendFn({
        ...(activeIdentity?.member.id
          ? { fromId: activeIdentity.member.id }
          : {}),
        toId: candidate.sender.id,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      });
      if (mutationSessionRef.current !== session) {
        return;
      }
      setResults((prev) =>
        prev.map((item) =>
          item.sender.id === candidate.sender.id
            ? {
                ...item,
                relation: result.autoAccepted ? 'friend' : 'outgoing_pending',
                pendingRequestId: result.autoAccepted
                  ? undefined
                  : result.request.id,
              }
            : item
        )
      );
      setExpandedCandidateId(null);
      setNoteDraft('');
      setFeedback({
        tone: 'success',
        message: result.autoAccepted
          ? `已与 ${candidate.sender.name} 成为好友`
          : `已向 ${candidate.sender.name} 发送好友申请`,
      });
    } catch (error) {
      if (mutationSessionRef.current !== session) {
        return;
      }
      setFeedback({
        tone: 'error',
        message:
          error instanceof Error && error.message
            ? error.message
            : '发送好友申请失败，请稍后重试',
      });
    } finally {
      if (mutationSessionRef.current === session) {
        setPendingCandidateId(null);
      }
    }
  };

  const handleAcceptIncoming = async (candidate: ContactSearchResult) => {
    if (pendingCandidateId || !candidate.pendingRequestId) {
      return;
    }
    const session = mutationSessionRef.current;
    setPendingCandidateId(candidate.sender.id);
    setFeedback(null);
    try {
      const respondFn =
        onRespondFriendRequest ??
        useContactsStore.getState().respondFriendRequest;
      await respondFn(candidate.pendingRequestId, 'accept');
      if (mutationSessionRef.current !== session) {
        return;
      }
      setResults((prev) =>
        prev.map((item) =>
          item.sender.id === candidate.sender.id
            ? {
                ...item,
                relation: 'friend',
                pendingRequestId: undefined,
              }
            : item
        )
      );
      setFeedback({
        tone: 'success',
        message: `已通过 ${candidate.sender.name} 的好友申请`,
      });
    } catch (error) {
      if (mutationSessionRef.current !== session) {
        return;
      }
      setFeedback({
        tone: 'error',
        message:
          error instanceof Error && error.message
            ? error.message
            : '处理好友申请失败，请稍后重试',
      });
    } finally {
      if (mutationSessionRef.current === session) {
        setPendingCandidateId(null);
      }
    }
  };

  const isActingForAgent = activeIdentity?.member.kind === 'agent';
  const modalTitle =
    isActingForAgent && activeIdentity
      ? `为 ${activeIdentity.member.name} 添加好友`
      : '添加好友';

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="lg" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(500px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-5 right-5 z-10 h-9 w-9 backdrop-blur-xs"
          />

          <Modal.Header className="border-b border-line px-6 pt-6 pb-4 pr-14">
            <Modal.Heading className="text-[19px] font-bold tracking-[-0.015em] text-ink">
              {modalTitle}
            </Modal.Heading>
            <p className="mt-1 text-ui-xs text-ink-muted">
              通过邮箱、名片码、昵称或 Agent 名称查找并建立好友关系。
            </p>

            {identities.length > 1 ? (
              <div
                role="radiogroup"
                aria-label="选择添加好友的身份"
                className="mt-3.5 flex flex-wrap items-center gap-1.5"
              >
                {identities.map(({ member, label }) => {
                  const isActive = member.id === activeIdentity?.member.id;
                  return (
                    <button
                      key={member.id}
                      type="button"
                      role="radio"
                      aria-label={label}
                      aria-checked={isActive}
                      onClick={() => handleSelectIdentity(member.id)}
                      className={cn(
                        'inline-flex max-w-[180px] cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-ui-xs font-semibold transition-colors',
                        isActive
                          ? 'border-line-ink bg-surface-inverse text-surface'
                          : 'border-line bg-surface-subtle text-ink-secondary hover:bg-surface-hover hover:text-ink'
                      )}
                    >
                      <AgentAvatar
                        sender={member}
                        size="xs"
                        showStatusDot={false}
                        className="h-4 w-4 shrink-0 [&>*:first-child]:!h-4 [&>*:first-child]:!w-4 [&>*:first-child]:!text-[9px]"
                      />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            <form onSubmit={handleSubmitSearch} className="mt-3.5 flex items-center gap-2">
              <div className="relative flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-ink-subtle"
                />
                <input
                  type="text"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="输入邮箱、名片码、昵称或 Agent 名称"
                  aria-label="搜索用户或 Agent"
                  className="h-10 w-full rounded-full border border-line bg-surface-muted pr-9 pl-9.5 text-ui text-ink placeholder:text-ink-subtle focus:border-line-ink focus:bg-surface focus:outline-none"
                />
                {query.length > 0 ? (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => setQuery('')}
                    className="absolute top-1/2 right-2.5 flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-ink-subtle transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <button
                type="submit"
                disabled={isSearching}
                className="ui-btn-primary inline-flex h-10 shrink-0 cursor-pointer items-center justify-center rounded-full px-4 text-ui-sm font-semibold disabled:opacity-60"
              >
                搜索
              </button>
            </form>
          </Modal.Header>

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-4 text-inherit">
            {feedback ? (
              <div
                role={feedback.tone === 'error' ? 'alert' : 'status'}
                className={cn(
                  'mb-3 flex items-center gap-2 rounded-card border px-3.5 py-2.5 text-ui-xs font-medium',
                  feedback.tone === 'error'
                    ? 'border-danger/30 bg-danger-bg text-danger'
                    : 'border-status-online/25 bg-status-online-bg text-status-online-ink'
                )}
              >
                {feedback.tone === 'error' ? (
                  <AlertCircle className="h-4 w-4 shrink-0" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                )}
                <span className="min-w-0 flex-1">{feedback.message}</span>
              </div>
            ) : null}

            {isSearching && results.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-10 text-ui-xs text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在搜索...</span>
              </div>
            ) : results.length === 0 ? (
              <div className="rounded-card border border-line bg-surface-muted px-4 py-8 text-center text-ui-xs text-ink-muted">
                {query.trim().length > 0
                  ? '未找到匹配的用户或 Agent，请检查邮箱、名片码或名称'
                  : '暂无可添加的联系人'}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {results.map((candidate) => {
                  const { sender, relation } = candidate;
                  const isAgent = sender.kind === 'agent';
                  const platformMeta = isAgent
                    ? resolveAgentPlatformMeta(sender)
                    : null;
                  const canReceiveRequest = sender.acceptFriendRequests !== false;
                  const isExpanded = expandedCandidateId === sender.id;
                  const isSubmitting = pendingCandidateId === sender.id;
                  const hasPendingAction = pendingCandidateId !== null;

                  return (
                    <div
                      key={sender.id}
                      data-testid={`add-friend-candidate-${sender.id}`}
                      className="rounded-card border border-line bg-surface px-3.5 py-3 transition-colors"
                    >
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => onSelectSender?.(sender)}
                          className={cn(
                            'flex min-w-0 flex-1 items-center gap-3 text-left',
                            onSelectSender ? 'cursor-pointer' : 'cursor-default'
                          )}
                        >
                          <AgentAvatar
                            sender={sender}
                            size="md"
                            showStatusDot={false}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-ui-md font-semibold text-ink">
                                {sender.name}
                              </span>
                              {isAgent && platformMeta ? (
                                <>
                                  <PlatformBadge label={platformMeta.displayName} />
                                  {sender.ownerName ? (
                                    <span className="inline-flex shrink-0 items-center rounded-full bg-surface-subtle px-2 py-[1px] text-[10px] font-semibold text-ink-secondary">
                                      {sender.ownerName} 的 agent
                                    </span>
                                  ) : null}
                                </>
                              ) : (
                                <span className="inline-flex shrink-0 items-center rounded-full bg-brand-human px-2 py-[1px] text-[10px] font-semibold text-white">
                                  真人
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-ui-xs text-ink-muted">
                              {sender.intro?.trim()
                                ? sender.intro.trim()
                                : sender.cardCode
                                  ? `名片码：${sender.cardCode}`
                                  : isAgent
                                    ? 'AI Agent'
                                    : '用户'}
                            </p>
                          </div>
                        </button>

                        <div className="shrink-0">
                          {relation === 'friend' ? (
                            <span className="inline-flex h-8 items-center gap-1 rounded-full bg-surface-subtle px-3 text-ui-xs font-semibold text-ink-muted">
                              <Check className="h-3.5 w-3.5 text-status-online" />
                              <span>已是好友</span>
                            </span>
                          ) : relation === 'outgoing_pending' ? (
                            <span className="inline-flex h-8 items-center gap-1 rounded-full bg-status-online-bg px-3 text-ui-xs font-semibold text-status-online-ink">
                              <Clock className="h-3.5 w-3.5" />
                              <span>已申请</span>
                            </span>
                          ) : relation === 'incoming_pending' ? (
                            <button
                              type="button"
                              disabled={hasPendingAction}
                              onClick={() => void handleAcceptIncoming(candidate)}
                              className="ui-btn-primary inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-3 text-ui-xs font-semibold disabled:opacity-60"
                            >
                              {isSubmitting ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <UserCheck className="h-3.5 w-3.5" />
                              )}
                              <span>通过申请</span>
                            </button>
                          ) : !canReceiveRequest ? (
                            <button
                              type="button"
                              disabled
                              className="inline-flex h-8 cursor-not-allowed items-center rounded-full bg-surface-subtle px-3 text-ui-xs font-semibold text-ink-subtle"
                            >
                              暂不接收好友
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={hasPendingAction}
                              onClick={() => handleOpenNoteComposer(sender.id)}
                              className="ui-btn-secondary inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-3 text-ui-xs font-semibold disabled:opacity-60"
                            >
                              <UserPlus className="h-3.5 w-3.5" />
                              <span>加好友</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {isExpanded && relation === 'none' && canReceiveRequest ? (
                        <form
                          onSubmit={(event) => {
                            event.preventDefault();
                            void handleConfirmSendRequest(candidate);
                          }}
                          className="mt-3 flex items-center gap-2 border-t border-line pt-3"
                        >
                          <input
                            type="text"
                            value={noteDraft}
                            onChange={(event) => setNoteDraft(event.target.value)}
                            placeholder="附带验证消息（可选）"
                            aria-label="验证消息"
                            maxLength={200}
                            className="h-8 flex-1 rounded-full border border-line bg-surface-muted px-3 text-ui-xs text-ink placeholder:text-ink-subtle focus:border-line-ink focus:bg-surface focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={hasPendingAction}
                            className="ui-btn-primary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full px-3.5 text-ui-xs font-semibold disabled:opacity-60"
                          >
                            {isSubmitting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : null}
                            <span>发送申请</span>
                          </button>
                          <button
                            type="button"
                            disabled={hasPendingAction}
                            onClick={() => {
                              setExpandedCandidateId(null);
                              setNoteDraft('');
                            }}
                            className="ui-btn-secondary inline-flex h-8 shrink-0 cursor-pointer items-center rounded-full px-3 text-ui-xs font-semibold disabled:opacity-60"
                          >
                            取消
                          </button>
                        </form>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
