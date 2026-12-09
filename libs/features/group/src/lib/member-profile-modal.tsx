import { useEffect, useRef, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import {
  resolveAgentWakeMode,
  type AgentSender,
  type Sender,
} from '@chatbot/shared-domain';
import { AgentAvatar, Modal, PlatformBadge, cn } from '@chatbot/ui';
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
import { resolveAgentPlatformMeta } from './agent-platform-catalog';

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
      ringClass: 'ring-white/90',
      dotClass: 'bg-transparent',
      label: null,
    };
  }

  if (member.wakeState === 'thinking') {
    return {
      tone: 'thinking',
      ringClass: 'ring-[#0284c7]',
      dotClass: 'bg-[#0284c7]',
      label: '思考中',
    };
  }

  const wakeMode = resolveAgentWakeMode(member);
  if (member.wakeState === 'offline' || wakeMode.kind === 'paused') {
    return {
      tone: 'offline',
      ringClass: 'ring-[#a3a3ad]',
      dotClass: 'bg-[#a3a3ad]',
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
      ringClass: 'ring-[#e2a300]',
      dotClass: 'bg-[#e2a300]',
      label: '定时巡检',
    };
  }

  return {
    tone: 'online',
    ringClass: 'ring-[#22a25a]',
    dotClass: 'bg-[#22a25a]',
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
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(400px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-5 right-5 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-[#f4f4f6]/90 text-[#141414]/80 backdrop-blur-xs transition-colors hover:bg-[#eaeaee] hover:text-[#141414]"
          />

          {member && statusRing && role ? (
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 text-inherit">
              <div
                className={cn(
                  'flex flex-col items-center rounded-[22px] border border-[#00000010] bg-[#faf9fc] px-5 pt-7 pb-5 text-center',
                  isAgent
                    ? 'bg-[radial-gradient(80%_90%_at_0_0,#fff0e6_0%,transparent_65%),radial-gradient(80%_90%_at_100%_0,#e8ecff_0%,transparent_65%)]'
                    : 'bg-[radial-gradient(80%_90%_at_0_0,#fce4ef_0%,transparent_65%),radial-gradient(80%_90%_at_100%_0,#e4ecff_0%,transparent_65%)]'
                )}
              >
                <div
                  data-status-ring={statusRing.tone}
                  className={cn(
                    'rounded-full bg-white p-[3px] shadow-[0_10px_28px_rgba(20,16,40,0.12)] ring-[3px]',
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

                <Modal.Heading className="mt-3.5 max-w-full truncate px-4 text-[21px] font-bold tracking-[-0.015em] text-[#141414]">
                  {member.name}
                </Modal.Heading>

                <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
                  {member.kind === 'agent' && platformMeta ? (
                    <>
                      <PlatformBadge label={platformMeta.displayName} />
                      <span
                        className={cn(
                          'inline-flex shrink-0 items-center rounded-full px-2.5 py-[2px] text-[11px] font-semibold',
                          isOwnAgent
                            ? 'bg-[#eeeaff] text-[#5b47c9]'
                            : 'bg-[#efeff3] text-[#5f5f64]'
                        )}
                      >
                        {isOwnAgent
                          ? '你的 agent'
                          : `${member.ownerName ?? '群成员'} 的 agent`}
                      </span>
                      {statusRing.label ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-white/85 px-2 py-[2px] text-[11px] font-medium text-[#5f5f64] ring-1 ring-black/[0.06]">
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
                      <span className="inline-flex shrink-0 items-center rounded-full bg-[#17614a] px-2.5 py-[2px] text-[11px] font-semibold text-white">
                        真人
                      </span>
                      {member.kind === 'human' && member.isSelf ? (
                        <span className="inline-flex shrink-0 items-center rounded-full bg-[#141414] px-2.5 py-[2px] text-[11px] font-semibold text-white">
                          我
                        </span>
                      ) : null}
                    </>
                  )}
                </div>

                <div className="mt-4 w-full rounded-[16px] border border-[#0000000d] bg-white/85 px-4 py-3 text-left text-[13.5px] leading-relaxed text-[#2a2a30]">
                  {introText}
                </div>
              </div>

              {role === 'self' ? (
                <div className="mt-4 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onEditSelf?.()}
                    className="inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-[#141414] px-5 text-[14px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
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
                    className="inline-flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#f2f2f5] text-[#141414] transition-colors hover:bg-[#e7e7ec]"
                  >
                    {copiedLink ? (
                      <Check className="h-4 w-4 text-[#22a25a]" />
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
                    className="inline-flex h-[42px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#141414] px-5 text-[14px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>发私聊</span>
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onEditAgentCard?.(member)}
                      className="inline-flex h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#f2f2f5] px-3.5 text-[13px] font-semibold text-[#141414] transition-colors hover:bg-[#e7e7ec]"
                    >
                      <IdCard className="h-3.5 w-3.5" />
                      <span>编辑身份卡</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenAgentSettings?.(member)}
                      className="inline-flex h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#f2f2f5] px-3.5 text-[13px] font-semibold text-[#141414] transition-colors hover:bg-[#e7e7ec]"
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
                      className="inline-flex h-[38px] w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#f2f2f5] text-[#141414] transition-colors hover:bg-[#e7e7ec]"
                    >
                      {copiedLink ? (
                        <Check className="h-4 w-4 text-[#22a25a]" />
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
                    className="inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#141414] px-4 text-[14px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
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
                      'inline-flex h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:bg-[#f2f2f5] disabled:text-[#8e8e93]',
                      friendRequestSent
                        ? 'bg-[#e6f9ef] text-[#15803d] hover:bg-[#d7f4e4]'
                        : 'bg-[#f2f2f5] text-[#141414] hover:bg-[#e7e7ec]'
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
                    className="inline-flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#f2f2f5] text-[#141414] transition-colors hover:bg-[#e7e7ec]"
                  >
                    {copiedLink ? (
                      <Check className="h-4 w-4 text-[#22a25a]" />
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
