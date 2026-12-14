import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useContactsStore } from '@chatbot/contacts-data-access';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  buildGroupInviteUrl,
  type ContactSearchResult,
  type GroupInvite,
  type Sender,
} from '@chatbot/shared-util-domain';
import { Modal } from '@chatbot/shared-ui';
import { ArrowLeft } from 'lucide-react';
import { InviteContactsStep } from './invite-contacts-step';
import { InviteEmailStep, type EmailMatchState } from './invite-email-step';
import {
  buildDeterministicToken,
  type InviteOthersStep,
} from './invite-helpers';
import { InviteLinkStep } from './invite-link-step';
import { InviteWaysStep } from './invite-ways-step';

export type { InviteOthersStep } from './invite-helpers';

export interface InviteOthersModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly groupId: string | null;
  readonly groupName: string;
  readonly currentUserId?: string;
  readonly candidates: readonly Sender[];
  readonly onAddMember: (member: Sender) => Promise<void>;
  readonly onSearchContacts?: (
    query: string
  ) => Promise<readonly ContactSearchResult[]>;
  readonly onCreateGroupInvite?: (
    groupId: string,
    reset?: boolean
  ) => Promise<GroupInvite>;
}

export function InviteOthersModal({
  isOpen,
  onOpenChange,
  groupId,
  groupName,
  currentUserId,
  candidates,
  onAddMember,
  onSearchContacts,
  onCreateGroupInvite,
}: InviteOthersModalProps) {
  const storeSearchContacts = useContactsStore((s) => s.searchContacts);
  const searchContacts = onSearchContacts ?? storeSearchContacts;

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
  const [emailMatch, setEmailMatch] = useState<EmailMatchState | null>(null);
  const [emailNotFound, setEmailNotFound] = useState(false);
  const [emailSearching, setEmailSearching] = useState(false);
  const [emailSending, setEmailSending] = useState(false);

  const [linkRevision, setLinkRevision] = useState(0);
  const [groupInvite, setGroupInvite] = useState<GroupInvite | null>(null);
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const linkRequestSeqRef = useRef(0);
  const lookupRequestSeqRef = useRef(0);
  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;

  const clearCopiedState = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedLink(false);
  }, []);

  const loadGroupInvite = useCallback(
    async (reset = false) => {
      if (!onCreateGroupInvite || !groupId) {
        return;
      }
      const seq = ++linkRequestSeqRef.current;
      setLinkLoading(true);
      setLinkError(null);
      try {
        const created = await onCreateGroupInvite(groupId, reset);
        if (linkRequestSeqRef.current !== seq) {
          return;
        }
        setGroupInvite(created);
      } catch (err) {
        if (linkRequestSeqRef.current !== seq) {
          return;
        }
        setGroupInvite(null);
        setLinkError(
          err instanceof Error && err.message
            ? err.message
            : '生成群邀请链接失败，请稍后重试'
        );
      } finally {
        if (linkRequestSeqRef.current === seq) {
          setLinkLoading(false);
        }
      }
    },
    [onCreateGroupInvite, groupId]
  );

  useEffect(() => {
    linkRequestSeqRef.current += 1;
    lookupRequestSeqRef.current += 1;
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
    setEmailNotFound(false);
    setEmailSearching(false);
    setEmailSending(false);
    setLinkRevision(0);
    setGroupInvite(null);
    setLinkLoading(false);
    setLinkError(null);
    clearCopiedState();
  }, [isOpen, groupId, clearCopiedState]);

  useEffect(() => {
    if (!isOpen || step.kind !== 'link') {
      return;
    }
    if (onCreateGroupInvite && groupId && !groupInvite && !linkLoading && !linkError) {
      void loadGroupInvite(false);
    }
  }, [
    isOpen,
    step.kind,
    onCreateGroupInvite,
    groupId,
    groupInvite,
    linkLoading,
    linkError,
    loadGroupInvite,
  ]);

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

  const fallbackToken = useMemo(
    () => buildDeterministicToken(groupId, linkRevision),
    [groupId, linkRevision]
  );

  const activeInviteCode = onCreateGroupInvite
    ? (groupInvite?.code ?? null)
    : fallbackToken;

  const inviteUrl = activeInviteCode ? buildGroupInviteUrl(activeInviteCode) : '';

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

  const handleLookupEmail = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = emailInput.trim();
    if (!trimmed) {
      setEmailError('请输入对方邮箱、昵称或名片码');
      setEmailMatch(null);
      setEmailNotFound(false);
      return;
    }

    const seq = ++lookupRequestSeqRef.current;
    setEmailError(null);
    setEmailMatch(null);
    setEmailNotFound(false);
    setEmailSearching(true);

    try {
      const results = await searchContacts(trimmed);
      if (lookupRequestSeqRef.current !== seq) {
        return;
      }
      const eligible = results.filter((entry) => {
        if (currentUserId && entry.sender.id === currentUserId) {
          return false;
        }
        if (entry.sender.kind === 'human' && entry.sender.isSelf) {
          return false;
        }
        return true;
      });
      const matched =
        eligible.find((entry) => entry.sender.kind === 'human') ?? eligible[0];

      if (!matched) {
        setEmailNotFound(true);
        return;
      }
      setEmailMatch({
        query: trimmed,
        user: matched.sender,
        sent: false,
      });
    } catch (err) {
      if (lookupRequestSeqRef.current !== seq) {
        return;
      }
      setEmailError(
        err instanceof Error && err.message
          ? err.message
          : '查找账号失败，请稍后重试'
      );
    } finally {
      if (lookupRequestSeqRef.current === seq) {
        setEmailSearching(false);
      }
    }
  };

  const handleSendEmailInvite = async () => {
    if (!emailMatch || emailMatch.sent || emailSending) {
      return;
    }
    setEmailSending(true);
    setEmailError(null);
    try {
      await onAddMember(emailMatch.user);
      setEmailMatch((prev) => (prev ? { ...prev, sent: true } : null));
    } catch (err) {
      setEmailError(
        err instanceof Error && err.message
          ? err.message
          : '添加到群聊失败，请稍后重试'
      );
    } finally {
      setEmailSending(false);
    }
  };

  const handleCopyInviteLink = async () => {
    if (!inviteUrl) {
      return;
    }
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
    if (onCreateGroupInvite && groupId) {
      void loadGroupInvite(true);
      return;
    }
    setLinkRevision((prev) => prev + 1);
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="lg" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(480px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          {step.kind !== 'ways' ? (
            <button
              type="button"
              aria-label="返回邀请方式"
              onClick={() => setStep({ kind: 'ways' })}
              className="ui-modal-close absolute top-[18px] left-[18px] z-10 h-9 w-9 cursor-pointer bg-surface/90 shadow-card backdrop-blur-xs hover:bg-surface"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}

          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-[18px] right-[18px] z-10 h-9 w-9 bg-surface/90 shadow-card backdrop-blur-xs hover:bg-surface"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            {step.kind === 'ways' ? (
              <InviteWaysStep
                hasCandidates={candidateSnapshot.length > 0}
                onPickLink={() => setStep({ kind: 'link' })}
                onPickEmail={() => setStep({ kind: 'email' })}
                onPickContacts={() => setStep({ kind: 'contacts' })}
              />
            ) : null}

            {step.kind === 'contacts' ? (
              <InviteContactsStep
                groupName={groupName}
                searchQuery={searchQuery}
                totalCandidatesCount={candidateSnapshot.length}
                filteredCandidates={filteredCandidates}
                invitedIds={invitedIds}
                invitingId={invitingId}
                onSearchQueryChange={setSearchQuery}
                onInviteCandidate={handleInviteCandidate}
              />
            ) : null}

            {step.kind === 'email' ? (
              <InviteEmailStep
                emailInput={emailInput}
                emailError={emailError}
                emailMatch={emailMatch}
                emailNotFound={emailNotFound}
                isSearching={emailSearching}
                isSending={emailSending}
                onEmailInputChange={(value) => {
                  setEmailInput(value);
                  setEmailError(null);
                  setEmailNotFound(false);
                }}
                onSubmitLookup={(event) => {
                  void handleLookupEmail(event);
                }}
                onSendEmailInvite={handleSendEmailInvite}
                onOpenInviteLink={() => setStep({ kind: 'link' })}
              />
            ) : null}

            {step.kind === 'link' ? (
              <InviteLinkStep
                groupName={groupName}
                inviteUrl={inviteUrl}
                inviteCode={activeInviteCode}
                copiedLink={copiedLink}
                isLoading={linkLoading}
                error={linkError}
                onCopyInviteLink={handleCopyInviteLink}
                onResetLink={handleResetLink}
                onRetry={
                  onCreateGroupInvite && groupId
                    ? () => {
                        void loadGroupInvite(false);
                      }
                    : undefined
                }
              />
            ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
