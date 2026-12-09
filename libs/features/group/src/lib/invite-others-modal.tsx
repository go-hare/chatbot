import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import type { HumanSender, Sender } from '@chatbot/shared-domain';
import { AgentAvatar, Modal } from '@chatbot/ui';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Link2,
  Mail,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';

export type InviteOthersStep =
  | { readonly kind: 'ways' }
  | { readonly kind: 'contacts' }
  | { readonly kind: 'email' }
  | { readonly kind: 'link' };

export interface InviteOthersModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly groupId: string | null;
  readonly groupName: string;
  readonly candidates: readonly Sender[];
  readonly onAddMember: (member: Sender) => Promise<void>;
}

function buildDeterministicToken(groupId: string | null, revision: number): string {
  const seed = `${groupId ?? 'group'}:${revision}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(36).padStart(7, '0');
  return `inv-${hex}${revision > 0 ? `-${revision}` : ''}`;
}

function deriveUserFromEmail(email: string): HumanSender {
  const trimmed = email.trim().toLowerCase();
  const [localPart = ''] = trimmed.split('@');
  const displayName =
    localPart
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ') || trimmed;
  const slug = localPart.replace(/[^a-z0-9]/gi, '') || 'guest';

  return {
    kind: 'human',
    id: `human-email-${slug}`,
    name: displayName,
  };
}

export function InviteOthersModal({
  isOpen,
  onOpenChange,
  groupId,
  groupName,
  candidates,
  onAddMember,
}: InviteOthersModalProps) {
  const [step, setStep] = useState<InviteOthersStep>({ kind: 'ways' });
  const [searchQuery, setSearchQuery] = useState('');
  const [candidateSnapshot, setCandidateSnapshot] = useState<readonly Sender[]>(
    () => candidates
  );
  const [invitedIds, setInvitedIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [invitingId, setInvitingId] = useState<string | null>(null);

  const [emailInput, setEmailInput] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailMatch, setEmailMatch] = useState<{
    readonly email: string;
    readonly user: HumanSender;
    readonly sent: boolean;
  } | null>(null);

  const [linkRevision, setLinkRevision] = useState(0);
  const [copiedLink, setCopiedLink] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;

  const clearCopiedState = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedLink(false);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      clearCopiedState();
      return;
    }
    setStep({ kind: 'ways' });
    setSearchQuery('');
    setCandidateSnapshot([...candidatesRef.current]);
    setInvitedIds(new Set());
    setInvitingId(null);
    setEmailInput('');
    setEmailError(null);
    setEmailMatch(null);
    setLinkRevision(0);
    clearCopiedState();
  }, [isOpen, groupId, clearCopiedState]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const filteredCandidates = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return candidateSnapshot;
    }
    return candidateSnapshot.filter((candidate) => {
      if (candidate.name.toLowerCase().includes(query)) {
        return true;
      }
      if (candidate.kind === 'agent') {
        return (
          candidate.badge.toLowerCase().includes(query) ||
          candidate.platform.toLowerCase().includes(query)
        );
      }
      return false;
    });
  }, [candidateSnapshot, searchQuery]);

  const inviteToken = useMemo(
    () => buildDeterministicToken(groupId, linkRevision),
    [groupId, linkRevision]
  );

  const inviteUrl = `https://chatbot.local/join/${groupId ?? 'group'}?invite=${inviteToken}`;

  const handleInviteCandidate = async (member: Sender) => {
    if (invitingId || invitedIds.has(member.id)) {
      return;
    }
    setInvitingId(member.id);
    try {
      await onAddMember(member);
      setInvitedIds((prev) => {
        const next = new Set(prev);
        next.add(member.id);
        return next;
      });
    } finally {
      setInvitingId(null);
    }
  };

  const handleLookupEmail = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = emailInput.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailError('请输入有效的邮箱地址，例如 alex@team.dev');
      setEmailMatch(null);
      return;
    }
    setEmailError(null);
    setEmailMatch({
      email: trimmed,
      user: deriveUserFromEmail(trimmed),
      sent: false,
    });
  };

  const handleSendEmailInvite = async () => {
    if (!emailMatch || emailMatch.sent) {
      return;
    }
    await onAddMember(emailMatch.user);
    setEmailMatch((prev) => (prev ? { ...prev, sent: true } : null));
  };

  const handleCopyInviteLink = async () => {
    const ok = await getDesktopBridge().copyText(inviteUrl);
    if (ok) {
      clearCopiedState();
      setCopiedLink(true);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedLink(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  };

  const handleResetLink = () => {
    clearCopiedState();
    setLinkRevision((prev) => prev + 1);
  };

  const isLinkStep = step.kind === 'link';

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="lg" className="p-4">
        <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(480px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          {step.kind !== 'ways' ? (
            <button
              type="button"
              aria-label="返回邀请方式"
              onClick={() => setStep({ kind: 'ways' })}
              className="absolute top-[18px] left-[18px] z-10 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-white/90 text-[#141414]/80 shadow-[0_1px_4px_#00000012] backdrop-blur-xs transition-colors hover:bg-white hover:text-[#141414]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}

          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-[18px] right-[18px] z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-[#141414]/80 shadow-[0_1px_4px_#00000012] backdrop-blur-xs transition-colors hover:bg-white hover:text-[#141414]"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            {step.kind === 'ways' ? (
            <div className="px-[28px] py-[26px]">
              <div className="px-9 text-center">
                <Modal.Heading className="text-[22px] font-semibold tracking-[-0.015em] text-[#141414]">
                  邀请其他人
                </Modal.Heading>
                <p className="mt-1.5 text-[14px] leading-relaxed text-[#5f5f64]">
                  选择方式，邀请伙伴加入「{groupName || '当前群聊'}」一起协作。
                </p>
              </div>

              <div className="mt-5 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setStep({ kind: 'contacts' })}
                  className="flex w-full cursor-pointer items-center gap-3.5 rounded-[18px] border border-[#00000010] bg-[#fafafa] px-4 py-3.5 text-left transition-all hover:border-[#00000022] hover:bg-[#f4f4f6] active:scale-[0.99]"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-[#fff1e6] text-[#ea580c]">
                    <Users className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-[#141414]">
                      从通讯录拉人
                    </span>
                    <span className="mt-0.5 block text-[12.5px] text-[#6e6e73]">
                      从已有联系人与未进群成员中直接邀请
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#8e8e93]" />
                </button>

                <button
                  type="button"
                  onClick={() => setStep({ kind: 'email' })}
                  className="flex w-full cursor-pointer items-center gap-3.5 rounded-[18px] border border-[#00000010] bg-[#fafafa] px-4 py-3.5 text-left transition-all hover:border-[#00000022] hover:bg-[#f4f4f6] active:scale-[0.99]"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-[#edf2ff] text-[#4f46e5]">
                    <Mail className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-[#141414]">
                      通过邮箱查找邀请
                    </span>
                    <span className="mt-0.5 block text-[12.5px] text-[#6e6e73]">
                      输入对方邮箱查找账号并发送入群邀请
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#8e8e93]" />
                </button>

                <button
                  type="button"
                  onClick={() => setStep({ kind: 'link' })}
                  className="flex w-full cursor-pointer items-center gap-3.5 rounded-[18px] border border-[#00000010] bg-[#fafafa] px-4 py-3.5 text-left transition-all hover:border-[#00000022] hover:bg-[#f4f4f6] active:scale-[0.99]"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-[#e6f9ef] text-[#15803d]">
                    <Link2 className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-[#141414]">
                      复制群邀请链接
                    </span>
                    <span className="mt-0.5 block text-[12.5px] text-[#6e6e73]">
                      生成专属群聊链接，发送给好友即可快速加入
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#8e8e93]" />
                </button>
              </div>
            </div>
          ) : null}

          {step.kind === 'contacts' ? (
            <div className="px-[28px] py-[26px]">
              <div className="px-9 text-center">
                <Modal.Heading className="text-[20px] font-semibold tracking-[-0.015em] text-[#141414]">
                  从通讯录拉人
                </Modal.Heading>
                <p className="mt-1 text-[13.5px] text-[#5f5f64]">
                  选择成员一键邀请进入「{groupName || '当前群聊'}」
                </p>
              </div>

              <div className="relative mt-4">
                <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#8e8e93]" />
                <input
                  type="search"
                  aria-label="搜索联系人"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="搜索姓名或 Agent…"
                  className="w-full rounded-[14px] bg-[#f5f5f7] py-2.5 pr-3.5 pl-10 text-[14px] text-[#141414] placeholder:text-[#8e8e93] focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
                />
              </div>

              <div className="mt-4 max-h-[290px] space-y-2 overflow-y-auto pr-0.5">
                {filteredCandidates.length === 0 ? (
                  <div className="rounded-[16px] bg-[#f5f5f7] px-4 py-8 text-center text-[13.5px] text-[#6e6e73]">
                    {candidateSnapshot.length === 0
                      ? '通讯录成员都已在当前群聊中'
                      : '未找到匹配的联系人'}
                  </div>
                ) : (
                  filteredCandidates.map((member) => {
                    const isInvited = invitedIds.has(member.id);
                    const isInviting = invitingId === member.id;
                    return (
                      <div
                        key={member.id}
                        className="flex min-h-[56px] items-center gap-3 rounded-[16px] bg-[#f5f5f7] px-3 py-2"
                      >
                        <AgentAvatar
                          sender={member}
                          size="md"
                          showStatusDot={false}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-semibold text-[#141414]">
                            {member.name}
                          </div>
                          <div className="truncate text-[12px] text-[#6e6e73]">
                            {member.kind === 'agent'
                              ? `${member.badge} · AI Agent`
                              : '人类协作者'}
                          </div>
                        </div>
                        {isInvited ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#e6f9ef] px-3 py-1.5 text-[12.5px] font-semibold text-[#15803d]">
                            <Check className="h-3.5 w-3.5" />
                            <span>已邀请</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={isInviting}
                            onClick={() => {
                              void handleInviteCandidate(member);
                            }}
                            className="shrink-0 cursor-pointer rounded-full bg-[#141414] px-3.5 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:opacity-60"
                          >
                            {isInviting ? '邀请中…' : '邀请入群'}
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : null}

          {step.kind === 'email' ? (
            <div className="px-[28px] py-[26px]">
              <div className="px-9 text-center">
                <Modal.Heading className="text-[20px] font-semibold tracking-[-0.015em] text-[#141414]">
                  通过邮箱查找邀请
                </Modal.Heading>
                <p className="mt-1 text-[13.5px] text-[#5f5f64]">
                  输入对方注册邮箱，查找到用户后发送入群邀请。
                </p>
              </div>

              <form onSubmit={handleLookupEmail} className="mt-5 flex gap-2">
                <input
                  type="email"
                  aria-label="邮箱地址"
                  value={emailInput}
                  onChange={(event) => {
                    setEmailInput(event.target.value);
                    setEmailError(null);
                  }}
                  placeholder="name@example.com"
                  className="min-w-0 flex-1 rounded-[14px] bg-[#f5f5f7] px-3.5 py-2.5 text-[14px] text-[#141414] placeholder:text-[#8e8e93] focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
                />
                <button
                  type="submit"
                  className="shrink-0 cursor-pointer rounded-[14px] bg-[#141414] px-4 py-2.5 text-[14px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
                >
                  查找
                </button>
              </form>

              {emailError ? (
                <p className="mt-2 text-[12.5px] text-rose-600">{emailError}</p>
              ) : null}

              {emailMatch ? (
                <div className="mt-4 flex items-center gap-3 rounded-[18px] border border-[#00000010] bg-[#f5f5f7] p-3.5">
                  <AgentAvatar
                    sender={emailMatch.user}
                    size="md"
                    showStatusDot={false}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14.5px] font-semibold text-[#141414]">
                      {emailMatch.user.name}
                    </div>
                    <div className="truncate text-[12.5px] text-[#6e6e73]">
                      {emailMatch.email}
                    </div>
                  </div>
                  {emailMatch.sent ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#e6f9ef] px-3.5 py-1.5 text-[12.5px] font-semibold text-[#15803d]">
                      <Check className="h-3.5 w-3.5" />
                      <span>已发送邀请</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        void handleSendEmailInvite();
                      }}
                      className="shrink-0 cursor-pointer rounded-full bg-[#141414] px-4 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
                    >
                      发送邀请
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {isLinkStep ? (
            <div>
              <div className="bg-[radial-gradient(70%_90%_at_0_0,#ffd5be99,transparent_70%),radial-gradient(70%_90%_at_100%_0,#c4daffa6,transparent_70%)] px-7 pt-10 pb-5 text-center">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-white text-[#141414] shadow-[0_8px_24px_rgba(0,0,0,0.08)]">
                  <Link2 className="h-6 w-6" />
                </div>
                <Modal.Heading className="mt-3 text-[21px] font-bold tracking-[-0.015em] text-[#141414]">
                  复制群邀请链接
                </Modal.Heading>
                <p className="mt-1 text-[13.5px] text-[#5f5f64]">
                  把链接发给好友，对方打开后即可加入「{groupName || '当前群聊'}」
                </p>
              </div>

              <div className="space-y-3.5 px-6 pt-4 pb-6">
                <div
                  data-testid="group-invite-link"
                  className="rounded-[16px] border border-[#00000010] bg-[#f5f5f7] px-3.5 py-3 font-mono text-[13px] leading-relaxed break-all text-[#2b2b30] select-all"
                >
                  {inviteUrl}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void handleCopyInviteLink();
                  }}
                  className="flex h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#141414] text-[15.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
                >
                  {copiedLink ? (
                    <>
                      <Check className="h-4 w-4 text-[#7ee2a8]" />
                      <span>已复制邀请链接</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" />
                      <span>复制邀请链接</span>
                    </>
                  )}
                </button>

                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={handleResetLink}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-[#5f5f64] transition-colors hover:bg-black/[0.04] hover:text-[#141414]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>重置链接</span>
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
