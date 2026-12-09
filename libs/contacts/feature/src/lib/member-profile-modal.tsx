import { useEffect, useRef, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  resolveAgentPlatformMeta,
  resolveAgentWakeMode,
  type AgentSender,
  type Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, PlatformBadge, cn } from '@chatbot/shared-ui';
import {
  Check,
  IdCard,
  Link2,
  MessageCircle,
  Pencil,
  Settings,
  UserCheck,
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
  onMessageSender,
  onEditSelf,
  onEditAgentCard,
  onOpenAgentSettings,
}: MemberProfileModalProps) {
  const [friendRequestSent, setFriendRequestSent] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setFriendRequestSent(false);
    setCopiedLink(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [isOpen, member?.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isAgent = member?.kind === 'agent';
  const platformMeta =
    member && member.kind === 'agent' ? resolveAgentPlatformMeta(member) : null;
  const statusRing = member ? resolveStatusRing(member) : null;
  const role = member ? resolveMemberRole(member, isOwnAgent) : null;

  const cardCode = member?.cardCode ?? member?.id ?? '';
  const cardShareUrl = `https://chatbot.local/c/${cardCode}`;
  const introText = member?.intro?.trim()
    ? member.intro.trim()
    : isAgent
      ? '这位 Agent 还没有填写简介。'
      : '这个人很低调，还没有写个人简介。';

  const canSendFriendRequest = member?.acceptFriendRequests !== false;

  const handleCopyCardLink = async () => {
    if (!member) {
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
                  </div>
                </div>
              ) : null}

              {role === 'peer' ? (
                <div className="mt-4 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onMessageSender?.(member)}
                    className="ui-btn-primary inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-ui-base font-semibold"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>发消息</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canSendFriendRequest}
                    aria-pressed={friendRequestSent}
                    onClick={() => setFriendRequestSent((prev) => !prev)}
                    className={cn(
                      'inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-ui-md font-semibold transition-colors disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-ink-subtle',
                      friendRequestSent
                        ? 'bg-status-online-bg text-status-online-ink hover:opacity-90'
                        : 'bg-surface-subtle text-ink hover:bg-surface-hover'
                    )}
                  >
                    {friendRequestSent ? (
                      <>
                        <UserCheck className="h-4 w-4" />
                        <span>已发送好友申请</span>
                      </>
                    ) : canSendFriendRequest ? (
                      <>
                        <UserPlus className="h-4 w-4" />
                        <span>加好友</span>
                      </>
                    ) : (
                      <span>暂不接收好友</span>
                    )}
                  </button>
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
                </div>
              ) : null}
            </Modal.Body>
          ) : null}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
