import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type { Sender } from '@chatbot/shared-util-domain';
import { Modal } from '@chatbot/shared-ui';
import { ArrowLeft } from 'lucide-react';
import { InviteContactsStep } from './invite-contacts-step';
import { InviteEmailStep, type EmailMatchState } from './invite-email-step';
import {
  buildDeterministicToken,
  deriveUserFromEmail,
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
  readonly candidates: readonly Sender[];
  readonly onAddMember: (member: Sender) => Promise<void>;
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
  const [emailMatch, setEmailMatch] = useState<EmailMatchState | null>(null);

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
                onEmailInputChange={(value) => {
                  setEmailInput(value);
                  setEmailError(null);
                }}
                onSubmitLookup={handleLookupEmail}
                onSendEmailInvite={handleSendEmailInvite}
              />
            ) : null}

            {step.kind === 'link' ? (
              <InviteLinkStep
                groupName={groupName}
                inviteUrl={inviteUrl}
                copiedLink={copiedLink}
                onCopyInviteLink={handleCopyInviteLink}
                onResetLink={handleResetLink}
              />
            ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
