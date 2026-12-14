import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchAgentPublicSkills } from '@chatbot/contacts-data-access';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  buildCardShareUrl,
  resolveAgentPlatformMeta,
  resolveAgentWakeMode,
  type AgentSender,
  type ContactRelationStatus,
  type SendFriendRequestResult,
  type Sender,
  type SkillEntry,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, PlatformBadge, cn } from '@chatbot/shared-ui';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronRight,
  IdCard,
  Link2,
  Loader2,
  MessageCircle,
  Pencil,
  Puzzle,
  Settings,
  UserCheck,
  UserMinus,
  UserPlus,
} from 'lucide-react';

type MemberActionRole = 'self' | 'own-agent' | 'peer';

type StatusRingSpec = {
  readonly tone: 'online' | 'checkin' | 'thinking' | 'offline' | 'human';
  readonly ringClass: string;
  readonly dotClass: string;
  readonly label: string | null;
};

function resolveStatusRing(member: Sender): StatusRingSpec {
  if (member.kind === 'human') {
    return {
      tone: 'human',
      ringClass: 'ring-surface/90',
      dotClass: 'bg-transparent',
      label: null,
    };
  }

  if (member.wakeState === 'thinking') {
    return {
      tone: 'thinking',
      ringClass: 'ring-sky-600',
      dotClass: 'bg-sky-600',
      label: '思考中',
    };
  }

  const wakeMode = resolveAgentWakeMode(member);
  if (member.wakeState === 'offline' || wakeMode.kind === 'paused') {
    return {
      tone: 'offline',
      ringClass: 'ring-ink-subtle',
      dotClass: 'bg-ink-subtle',
      label: '已暂停',
    };
  }

  if (
    member.wakeState === 'fallback' ||
    member.wakeState === 'yielded' ||
    wakeMode.kind === 'checkin'
  ) {
    return {
      tone: 'checkin',
      ringClass: 'ring-status-warn',
      dotClass: 'bg-status-warn',
      label: '定时巡检',
    };
  }

  return {
    tone: 'online',
    ringClass: 'ring-status-online',
    dotClass: 'bg-status-online',
    label: '随时待命',
  };
}

function resolveMemberRole(
  member: Sender,
  isOwnAgent: boolean
): MemberActionRole {
  if (member.kind === 'human' && member.isSelf) {
    return 'self';
  }
  if (member.kind === 'agent' && isOwnAgent) {
    return 'own-agent';
  }
  return 'peer';
}

export interface MemberProfileModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly member: Sender | null;
  readonly isOwnAgent?: boolean;
  readonly relationStatus?: ContactRelationStatus;
  readonly incomingRequestId?: string;
  readonly onSendFriendRequest?: (
    member: Sender
  ) => Promise<SendFriendRequestResult | void> | SendFriendRequestResult | void;
  readonly onAcceptFriendRequest?: (requestId: string) => Promise<void> | void;
  readonly onRemoveFriend?: (member: Sender) => Promise<void> | void;
  readonly onMessageSender?: (sender: Sender) => void;
  readonly onEditSelf?: () => void;
  readonly onEditAgentCard?: (agent: AgentSender) => void;
  readonly onOpenAgentSettings?: (agent: AgentSender) => void;
}

export function MemberProfileModal({
  isOpen,
  onOpenChange,
  member,
  isOwnAgent = false,
  relationStatus,
  incomingRequestId,
  onSendFriendRequest,
  onAcceptFriendRequest,
  onRemoveFriend,
  onMessageSender,
  onEditSelf,
  onEditAgentCard,
  onOpenAgentSettings,
}: MemberProfileModalProps) {
  const [localRelationOverride, setLocalRelationOverride] =
    useState<ContactRelationStatus | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [activeView, setActiveView] = useState<'profile' | 'skills'>('profile');
  const [fetchedSkills, setFetchedSkills] = useState<readonly SkillEntry[] | null>(
    null
  );
  const copyTimerRef = useRef<number | null>(null);
  const sessionSeqRef = useRef(0);
  const relationStatusRef = useRef<ContactRelationStatus | undefined>(
    relationStatus
  );
  relationStatusRef.current = relationStatus;

  useEffect(() => {
    sessionSeqRef.current += 1;
    setLocalRelationOverride(null);
    setConfirmingRemove(false);
    setActionPending(false);
    setActionError(null);
    setCopiedLink(false);
    setActiveView('profile');
    setFetchedSkills(null);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [isOpen, member?.id]);

  useEffect(() => {
    setLocalRelationOverride(null);
    setConfirmingRemove(false);
    setActionError(null);
  }, [relationStatus]);

  useEffect(() => {
    if (!isOpen || !member || member.kind !== 'agent') {
      return;
    }
    let cancelled = false;
    void fetchAgentPublicSkills(member.id).then((bundle) => {
      if (cancelled || !bundle) {
        return;
      }
      setFetchedSkills([...bundle.skills, ...bundle.runtimeSkills]);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, member]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isAgent = member?.kind === 'agent';
  const publicEnabledSkills = useMemo(() => {
    if (!member || member.kind !== 'agent') {
      return [] as readonly SkillEntry[];
    }
    const raw =
      fetchedSkills ?? [
        ...(member.skills ?? []),
        ...(member.runtimeSkills ?? []),
      ];
    const seen = new Set<string>();
    const result: SkillEntry[] = [];
    for (const item of raw) {
      if (!item.enabled) {
        continue;
      }
      const key = `${item.root}:${item.key}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(item);
      }
    }
    return result;
  }, [member, fetchedSkills]);

  const publicSkillCount = useMemo(
    () =>
      publicEnabledSkills.filter(
        (item) => item.root !== 'plugin' && !item.plugin
      ).length,
    [publicEnabledSkills]
  );
  const publicPluginCount = publicEnabledSkills.length - publicSkillCount;
  const platformMeta =
    member && member.kind === 'agent' ? resolveAgentPlatformMeta(member) : null;
  const statusRing = member ? resolveStatusRing(member) : null;
  const role = member ? resolveMemberRole(member, isOwnAgent) : null;

  const cardCode = member?.cardCode?.trim() || null;
  const cardShareUrl = cardCode ? buildCardShareUrl(cardCode) : '';
  const introText = member?.intro?.trim()
    ? member.intro.trim()
    : isAgent
      ? '这位 Agent 还没有填写简介。'
      : '这个人很低调，还没有写个人简介。';

  const canSendFriendRequest = member?.acceptFriendRequests !== false;
  const effectiveRelation: ContactRelationStatus =
    localRelationOverride ?? relationStatus ?? 'none';

  const handleSendFriendRequest = async () => {
    if (!member || actionPending || !canSendFriendRequest) {
      return;
    }
    setActionError(null);
    if (!onSendFriendRequest) {
      setLocalRelationOverride('outgoing_pending');
      return;
    }
    const session = sessionSeqRef.current;
    setActionPending(true);
    try {
      const result = await onSendFriendRequest(member);
      if (sessionSeqRef.current !== session) {
        return;
      }
      if (result && typeof result === 'object' && result.autoAccepted) {
        setLocalRelationOverride('friend');
      } else if (relationStatusRef.current !== 'friend') {
        setLocalRelationOverride('outgoing_pending');
      }
    } catch (error) {
      if (sessionSeqRef.current !== session) {
        return;
      }
      setActionError(
        error instanceof Error && error.message
          ? error.message
          : '发送好友申请失败，请稍后重试'
      );
    } finally {
      if (sessionSeqRef.current === session) {
        setActionPending(false);
      }
    }
  };

  const handleAcceptFriendRequest = async () => {
    if (!incomingRequestId || actionPending) {
      return;
    }
    const session = sessionSeqRef.current;
    setActionError(null);
    setActionPending(true);
    try {
      await onAcceptFriendRequest?.(incomingRequestId);
      if (sessionSeqRef.current !== session) {
        return;
      }
      setLocalRelationOverride('friend');
    } catch (error) {
      if (sessionSeqRef.current !== session) {
        return;
      }
      setActionError(
        error instanceof Error && error.message
          ? error.message
          : '通过好友申请失败，请稍后重试'
      );
    } finally {
      if (sessionSeqRef.current === session) {
        setActionPending(false);
      }
    }
  };

  const handleConfirmRemoveFriend = async () => {
    if (!member || actionPending) {
      return;
    }
    const session = sessionSeqRef.current;
    setActionError(null);
    setActionPending(true);
    try {
      await onRemoveFriend?.(member);
      if (sessionSeqRef.current !== session) {
        return;
      }
      setLocalRelationOverride('none');
      setConfirmingRemove(false);
    } catch (error) {
      if (sessionSeqRef.current !== session) {
        return;
      }
      setActionError(
        error instanceof Error && error.message
          ? error.message
          : '删除好友失败，请稍后重试'
      );
    } finally {
      if (sessionSeqRef.current === session) {
        setActionPending(false);
      }
    }
  };

  const handleCopyCardLink = async () => {
    if (!member || !cardShareUrl) {
      return;
    }
    const ok = await getDesktopBridge().copyText(cardShareUrl);
    if (ok) {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopiedLink(true);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedLink(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen && member !== null}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(400px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-5 right-5 z-10 h-9 w-9 backdrop-blur-xs"
          />

          {member && statusRing && role ? (
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 text-inherit">
              {activeView === 'skills' && member.kind === 'agent' ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 pr-9">
                    <button
                      type="button"
                      onClick={() => setActiveView('profile')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface-subtle px-2.5 py-1 text-ui-xs font-semibold text-ink transition-colors hover:bg-surface-hover"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span>返回</span>
                    </button>
                    <Modal.Heading className="truncate text-[17px] font-bold tracking-[-0.015em] text-ink">
                      {member.name} 的技能与插件
                    </Modal.Heading>
                  </div>

                  <p className="px-1 text-ui-xs text-ink-muted">
                    仅展示该 Agent 已启用的公开技能与插件（只读）。
                  </p>

                  {publicEnabledSkills.length === 0 ? (
                    <div className="rounded-bubble border border-line bg-surface-muted px-4 py-6 text-center text-ui-xs text-ink-subtle">
                      该 Agent 暂未公开已启用的技能或插件
                    </div>
                  ) : (
                    <div className="overflow-hidden rounded-bubble border border-line bg-surface divide-y divide-line">
                      {publicEnabledSkills.map((entry) => {
                        const isPlugin =
                          entry.root === 'plugin' || Boolean(entry.plugin);
                        return (
                          <div
                            key={`${entry.root}:${entry.key}`}
                            className="px-4 py-3 text-left"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-ui-md font-semibold text-ink">
                                {entry.name}
                              </span>
                              <span
                                className={cn(
                                  'inline-flex items-center rounded-full px-2 py-[1px] text-2xs font-semibold',
                                  isPlugin
                                    ? 'bg-brand-violet-soft text-brand-violet'
                                    : 'bg-surface-subtle text-ink-secondary'
                                )}
                              >
                                {isPlugin
                                  ? entry.plugin
                                    ? `plugin · ${entry.plugin}`
                                    : 'plugin'
                                  : 'skill'}
                              </span>
                            </div>
                            {entry.description ? (
                              <p className="mt-1 text-ui-xs leading-relaxed text-ink-muted">
                                {entry.description}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div
                    className={cn(
                      'flex flex-col items-center rounded-panel border border-line bg-surface-tint px-5 pt-7 pb-5 text-center',
                      isAgent
                        ? 'bg-[radial-gradient(80%_90%_at_0_0,#fff0e6_0%,transparent_65%),radial-gradient(80%_90%_at_100%_0,#e8ecff_0%,transparent_65%)]'
                        : 'bg-[radial-gradient(80%_90%_at_0_0,#fce4ef_0%,transparent_65%),radial-gradient(80%_90%_at_100%_0,#e4ecff_0%,transparent_65%)]'
                    )}
                  >
                    <div
                      data-status-ring={statusRing.tone}
                      className={cn(
                        'rounded-full bg-surface p-[3px] shadow-popover ring-[3px]',
                        statusRing.ringClass
                      )}
                    >
                      <AgentAvatar
                        sender={member}
                        size="xl"
                        showStatusDot={false}
                        className="h-[84px] w-[84px] [&>*:first-child]:!h-full [&>*:first-child]:!w-full [&>*:first-child]:!text-[26px]"
                      />
                    </div>

                    <Modal.Heading className="mt-3.5 max-w-full truncate px-4 text-[21px] font-bold tracking-[-0.015em] text-ink">
                      {member.name}
                    </Modal.Heading>

                    <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
                      {member.kind === 'agent' && platformMeta ? (
                        <>
                          <PlatformBadge label={platformMeta.displayName} />
                          <span
                            className={cn(
                              'inline-flex shrink-0 items-center rounded-full px-2.5 py-[2px] text-2xs font-semibold',
                              isOwnAgent
                                ? 'bg-brand-violet-soft text-brand-violet'
                                : 'bg-surface-subtle text-ink-secondary'
                            )}
                          >
                            {isOwnAgent
                              ? '你的 agent'
                              : `${member.ownerName ?? '群成员'} 的 agent`}
                          </span>
                          {statusRing.label ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-surface/85 px-2 py-[2px] text-2xs font-medium text-ink-secondary ring-1 ring-line">
                              <span
                                aria-hidden="true"
                                className={cn(
                                  'h-1.5 w-1.5 rounded-full',
                                  statusRing.dotClass
                                )}
                              />
                              <span>{statusRing.label}</span>
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <span className="inline-flex shrink-0 items-center rounded-full bg-brand-human px-2.5 py-[2px] text-2xs font-semibold text-white">
                            真人
                          </span>
                          {member.kind === 'human' && member.isSelf ? (
                            <span className="inline-flex shrink-0 items-center rounded-full bg-surface-inverse px-2.5 py-[2px] text-2xs font-semibold text-white">
                              我
                            </span>
                          ) : null}
                        </>
                      )}
                    </div>

                    <div className="mt-4 w-full rounded-card border border-line bg-surface/85 px-4 py-3 text-left text-ui-md leading-relaxed text-ink-strong">
                      {introText}
                    </div>
                  </div>

                  {member.kind === 'agent' ? (
                    <button
                      type="button"
                      onClick={() => setActiveView('skills')}
                      className="mt-3 flex w-full cursor-pointer items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left transition-colors hover:bg-surface-muted"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-subtle text-ink">
                        <Puzzle className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-ui-md font-bold text-ink">
                          技能与插件
                        </span>
                        <span className="mt-0.5 block text-ui-xs text-ink-muted">
                          {publicSkillCount} 个技能 · {publicPluginCount} 个插件
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
                    </button>
                  ) : null}

                  {role === 'self' ? (
                    <div className="mt-4 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onEditSelf?.()}
                        className="ui-btn-primary inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-ui-base font-semibold"
                      >
                        <Pencil className="h-4 w-4" />
                        <span>编辑我的资料</span>
                      </button>
                      {cardShareUrl ? (
                        <button
                          type="button"
                          aria-label="复制名片链接"
                          onClick={() => {
                            void handleCopyCardLink();
                          }}
                          className="inline-flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface-subtle text-ink transition-colors hover:bg-surface-hover"
                        >
                          {copiedLink ? (
                            <Check className="h-4 w-4 text-status-online" />
                          ) : (
                            <Link2 className="h-4 w-4" />
                          )}
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {role === 'own-agent' && member.kind === 'agent' ? (
                    <div className="mt-4 space-y-2">
                      <button
                        type="button"
                        onClick={() => onMessageSender?.(member)}
                        className="ui-btn-primary inline-flex h-[42px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-ui-base font-semibold"
                      >
                        <MessageCircle className="h-4 w-4" />
                        <span>发私聊</span>
                      </button>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onEditAgentCard?.(member)}
                          className="inline-flex h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-surface-subtle px-3.5 text-ui font-semibold text-ink transition-colors hover:bg-surface-hover"
                        >
                          <IdCard className="h-3.5 w-3.5" />
                          <span>编辑身份卡</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenAgentSettings?.(member)}
                          className="inline-flex h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-surface-subtle px-3.5 text-ui font-semibold text-ink transition-colors hover:bg-surface-hover"
                        >
                          <Settings className="h-3.5 w-3.5" />
                          <span>Agent 设置</span>
                        </button>
                        {cardShareUrl ? (
                          <button
                            type="button"
                            aria-label="复制名片链接"
                            onClick={() => {
                              void handleCopyCardLink();
                            }}
                            className="inline-flex h-[38px] w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface-subtle text-ink transition-colors hover:bg-surface-hover"
                          >
                            {copiedLink ? (
                              <Check className="h-4 w-4 text-status-online" />
                            ) : (
                              <Link2 className="h-4 w-4" />
                            )}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {role === 'peer' ? (
                    <div className="mt-4 space-y-2.5">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onMessageSender?.(member)}
                          className="ui-btn-primary inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-ui-base font-semibold"
                        >
                          <MessageCircle className="h-4 w-4" />
                          <span>发消息</span>
                        </button>

                        {effectiveRelation === 'friend' ? (
                          <button
                            type="button"
                            disabled={actionPending}
                            onClick={() => setConfirmingRemove((prev) => !prev)}
                            className={cn(
                              'inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-ui-md font-semibold transition-colors disabled:opacity-60',
                              confirmingRemove
                                ? 'bg-danger-bg text-danger hover:opacity-90'
                                : 'bg-surface-subtle text-ink hover:bg-surface-hover'
                            )}
                          >
                            <UserMinus className="h-4 w-4" />
                            <span>删除好友</span>
                          </button>
                        ) : effectiveRelation === 'incoming_pending' &&
                          incomingRequestId ? (
                          <button
                            type="button"
                            disabled={actionPending}
                            onClick={() => {
                              void handleAcceptFriendRequest();
                            }}
                            className="inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-status-online-bg px-4 text-ui-md font-semibold text-status-online-ink transition-opacity hover:opacity-90 disabled:opacity-60"
                          >
                            {actionPending ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <UserCheck className="h-4 w-4" />
                            )}
                            <span>通过好友申请</span>
                          </button>
                        ) : effectiveRelation === 'outgoing_pending' ? (
                          <button
                            type="button"
                            disabled
                            className="inline-flex h-[42px] flex-1 cursor-not-allowed items-center justify-center gap-1.5 rounded-full bg-status-online-bg px-4 text-ui-md font-semibold text-status-online-ink opacity-90"
                          >
                            <UserCheck className="h-4 w-4" />
                            <span>已发送好友申请</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!canSendFriendRequest || actionPending}
                            onClick={() => {
                              void handleSendFriendRequest();
                            }}
                            className="inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-surface-subtle px-4 text-ui-md font-semibold text-ink transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-ink-subtle"
                          >
                            {actionPending ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : canSendFriendRequest ? (
                              <>
                                <UserPlus className="h-4 w-4" />
                                <span>加好友</span>
                              </>
                            ) : (
                              <span>暂不接收好友</span>
                            )}
                          </button>
                        )}

                        {cardShareUrl ? (
                          <button
                            type="button"
                            aria-label="复制名片链接"
                            onClick={() => {
                              void handleCopyCardLink();
                            }}
                            className="inline-flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface-subtle text-ink transition-colors hover:bg-surface-hover"
                          >
                            {copiedLink ? (
                              <Check className="h-4 w-4 text-status-online" />
                            ) : (
                              <Link2 className="h-4 w-4" />
                            )}
                          </button>
                        ) : null}
                      </div>

                      {effectiveRelation === 'friend' && confirmingRemove ? (
                        <div className="flex items-center justify-between gap-2 rounded-card border border-danger/25 bg-danger-bg px-3.5 py-2.5 text-ui-xs text-danger">
                          <span className="min-w-0 flex-1 font-medium">
                            确定要删除好友 {member.name} 吗？
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={actionPending}
                              onClick={() => {
                                void handleConfirmRemoveFriend();
                              }}
                              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-danger px-3 text-ui-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
                            >
                              {actionPending ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : null}
                              <span>确认删除</span>
                            </button>
                            <button
                              type="button"
                              disabled={actionPending}
                              onClick={() => setConfirmingRemove(false)}
                              className="inline-flex h-7 cursor-pointer items-center rounded-full bg-surface px-2.5 text-ui-xs font-semibold text-ink transition-colors hover:bg-surface-hover disabled:opacity-60"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {actionError ? (
                        <div
                          role="alert"
                          className="flex items-center gap-2 rounded-card border border-danger/30 bg-danger-bg px-3.5 py-2 text-ui-xs font-medium text-danger"
                        >
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                          <span className="min-w-0 flex-1">{actionError}</span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
            </Modal.Body>
          ) : null}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
