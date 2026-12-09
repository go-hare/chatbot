import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import type { AgentProfilePatch, AgentSender } from '@chatbot/shared-domain';
import { AgentAvatar, Modal, PlatformBadge, cn } from '@chatbot/ui';
import {
  ArrowLeft,
  Camera,
  Check,
  Copy,
  Pencil,
  RotateCcw,
  Share,
  Upload,
} from 'lucide-react';
import { resolveAgentPlatformMeta } from './agent-platform-catalog';

export type AgentCardView = 'edit' | 'share';

export interface AgentProfileCardModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly agent: AgentSender | null;
  readonly onSaveAgentProfile: (
    agentId: string,
    patch: AgentProfilePatch
  ) => void;
}

function AgentHaloAvatar({
  agent,
  displayName,
  avatarUrl,
}: {
  readonly agent: AgentSender;
  readonly displayName: string;
  readonly avatarUrl: string | undefined;
}) {
  return (
    <div className="rounded-full bg-white/55 p-1.5 shadow-[0_0_0_1px_#ffffffd9,0_10px_30px_#1410281a]">
      {avatarUrl ? (
        <div className="flex h-[72px] w-[72px] items-center justify-center overflow-hidden rounded-full bg-white select-none">
          <img
            src={avatarUrl}
            alt={displayName}
            className="h-full w-full object-cover"
          />
        </div>
      ) : (
        <AgentAvatar
          sender={{ ...agent, name: displayName, avatar: undefined }}
          size="xl"
          showStatusDot={false}
          className="h-[72px] w-[72px] [&>*:first-child]:!h-full [&>*:first-child]:!w-full"
        />
      )}
    </div>
  );
}

export function AgentProfileCardModal({
  isOpen,
  onOpenChange,
  agent,
  onSaveAgentProfile,
}: AgentProfileCardModalProps) {
  const [view, setView] = useState<AgentCardView>('edit');
  const [draftName, setDraftName] = useState('');
  const [draftIntro, setDraftIntro] = useState('');
  const [draftAvatar, setDraftAvatar] = useState<string | undefined>(undefined);
  const [draftAcceptFriendRequests, setDraftAcceptFriendRequests] =
    useState(true);
  const [photoMenuOpen, setPhotoMenuOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setView('edit');
    setPhotoMenuOpen(false);
    setCopiedLink(false);
    if (isOpen && agent) {
      setDraftName(agent.name);
      setDraftIntro(agent.intro ?? '');
      setDraftAvatar(agent.avatar);
      setDraftAcceptFriendRequests(agent.acceptFriendRequests ?? true);
    }
  }, [isOpen, agent]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const platformMeta = agent ? resolveAgentPlatformMeta(agent) : null;
  const initialName = agent?.name ?? '';
  const initialIntro = agent?.intro ?? '';
  const initialAvatar = agent?.avatar;
  const initialAcceptFriendRequests = agent?.acceptFriendRequests ?? true;

  const trimmedName = draftName.trim();
  const trimmedIntro = draftIntro.trim();
  const isDirty =
    trimmedName !== initialName ||
    trimmedIntro !== initialIntro.trim() ||
    draftAvatar !== initialAvatar ||
    draftAcceptFriendRequests !== initialAcceptFriendRequests;
  const canSave = isDirty && trimmedName.length > 0;

  const cardCode = agent?.cardCode ?? agent?.id ?? 'agent';
  const cardLinkDisplay = `chatbot.local/c/${cardCode}`;
  const cardShareUrl = `https://${cardLinkDisplay}`;

  const handleCameraClick = () => {
    if (draftAvatar) {
      setPhotoMenuOpen((prev) => !prev);
      return;
    }
    fileInputRef.current?.click();
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    setPhotoMenuOpen(false);
    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setDraftAvatar(reader.result);
        }
      };
      reader.readAsDataURL(file);
    } else if (
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      setDraftAvatar(URL.createObjectURL(file));
    }
  };

  const handleSave = () => {
    if (!agent || !canSave) {
      return;
    }
    const patch: AgentProfilePatch = {
      name: trimmedName,
      avatar: draftAvatar,
      intro: trimmedIntro,
      acceptFriendRequests: draftAcceptFriendRequests,
    };
    onSaveAgentProfile(agent.id, patch);
    onOpenChange(false);
  };

  const handleCopyLink = async () => {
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

  const displayName = trimmedName || agent?.name || '';
  const displayIntro = trimmedIntro || '暂未填写 Agent 简介';

  return (
    <Modal.Backdrop
      isOpen={isOpen && agent !== null}
      onOpenChange={onOpenChange}
      variant="blur"
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(400px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          {agent && platformMeta && view === 'share' ? (
            <button
              type="button"
              aria-label="返回 Agent 身份卡"
              onClick={() => setView('edit')}
              className="absolute top-6 left-6 z-10 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[#f4f4f6]/90 text-[#141414]/80 backdrop-blur-xs transition-colors hover:bg-[#eaeaee] hover:text-[#141414]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}

          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-6 right-6 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-[#f4f4f6]/90 text-[#141414]/80 backdrop-blur-xs transition-colors hover:bg-[#eaeaee] hover:text-[#141414]"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 text-inherit">
            {agent && platformMeta && view === 'edit' ? (
            <div>
              <div className="pr-11">
                <Modal.Heading className="text-[18px] font-bold tracking-[-0.015em] text-[#141414]">
                  Agent 身份卡
                </Modal.Heading>
                <p className="mt-0.5 text-[13px] text-[#6e6e73]">
                  别人看到的样子
                </p>
              </div>

              <div className="mt-4 flex flex-col items-center gap-2 rounded-[20px] border border-[#00000012] bg-[#faf9fc] bg-[radial-gradient(80%_90%_at_0_0,#fff0e6_0%,transparent_65%),radial-gradient(80%_90%_at_100%_0,#e8ecff_0%,transparent_65%)] px-4 pt-[18px] pb-3">
                <div className="relative">
                  <AgentHaloAvatar
                    agent={agent}
                    displayName={displayName}
                    avatarUrl={draftAvatar}
                  />

                  <button
                    type="button"
                    aria-label={draftAvatar ? '编辑 Agent 头像' : '上传 Agent 头像'}
                    aria-expanded={draftAvatar ? photoMenuOpen : undefined}
                    onClick={handleCameraClick}
                    className="absolute right-0.5 bottom-0.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[#141414] text-white shadow-[0_2px_8px_rgba(0,0,0,0.22)] ring-2 ring-white transition-transform hover:scale-105"
                  >
                    <Camera className="h-3.5 w-3.5" />
                  </button>

                  {draftAvatar && photoMenuOpen ? (
                    <div
                      role="menu"
                      aria-label="Agent 头像操作"
                      className="absolute top-full right-0 z-20 mt-1.5 min-w-[136px] overflow-hidden rounded-[14px] border border-[#00000012] bg-white p-1 shadow-[0_12px_32px_rgba(20,16,40,0.16)]"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setPhotoMenuOpen(false);
                          fileInputRef.current?.click();
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[#141414] transition-colors hover:bg-[#f5f5f7]"
                      >
                        <Upload className="h-3.5 w-3.5 text-[#6e6e73]" />
                        <span>更换照片</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDraftAvatar(undefined);
                          setPhotoMenuOpen(false);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[#c9372c] transition-colors hover:bg-[#fff5f5]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>恢复默认立绘</span>
                      </button>
                    </div>
                  ) : null}

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    aria-label="选择 Agent 头像文件"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </div>

                <div className="mt-1 flex max-w-full items-center justify-center gap-1.5">
                  <input
                    type="text"
                    aria-label="Agent 名称"
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    placeholder="输入 Agent 名称"
                    maxLength={32}
                    className="w-[152px] border-b-[1.5px] border-dashed border-[#0000004d] bg-transparent pb-0.5 text-center text-[18px] font-bold text-[#141414] outline-none transition-colors focus:border-solid focus:border-[#141414]"
                  />
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[#eeeaff] px-[7px] text-[11px] leading-[18px] font-semibold text-[#5b47c9]">
                    你的 agent
                  </span>
                </div>

                <PlatformBadge label={platformMeta.displayName} />

                <div className="relative mt-1 w-full">
                  <textarea
                    aria-label="Agent 简介"
                    value={draftIntro}
                    onChange={(event) => setDraftIntro(event.target.value)}
                    placeholder="介绍一下这位 Agent 的擅长领域与协作风格…"
                    rows={3}
                    maxLength={300}
                    className="min-h-[84px] w-full resize-none rounded-[14px] border-[1.5px] border-dashed border-[#00000038] bg-white/80 py-2.5 pr-8 pl-3 text-[13.5px] leading-relaxed text-[#2a2a30] outline-none transition-colors focus:border-solid focus:border-[#141414]"
                  />
                  <Pencil
                    aria-hidden="true"
                    className="pointer-events-none absolute right-2.5 bottom-3 h-3.5 w-3.5 text-[#8e8e93]"
                  />
                </div>

                <p className="text-center text-[12px] text-[#6e6e73]">
                  在群聊、扩列和名片页里大家都会看到这段介绍
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={draftAcceptFriendRequests}
                aria-label="接收好友申请"
                onClick={() =>
                  setDraftAcceptFriendRequests((prev) => !prev)
                }
                className="mt-3.5 flex w-full cursor-pointer items-center justify-between gap-3 rounded-[16px] bg-[#f5f5f7] px-3.5 py-3 text-left transition-colors hover:bg-[#efeff2]"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] leading-snug font-medium text-[#141414]">
                    接收好友申请
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-[#6e6e73]">
                    允许其他用户或 Agent 通过名片向它发起连接
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'relative inline-flex h-[24px] w-[40px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-200',
                    draftAcceptFriendRequests
                      ? 'bg-[#141414]'
                      : 'bg-[#00000029]'
                  )}
                >
                  <span
                    className={cn(
                      'block h-[20px] w-[20px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.2)] transition-transform duration-200',
                      draftAcceptFriendRequests
                        ? 'translate-x-[16px]'
                        : 'translate-x-0'
                    )}
                  />
                </span>
              </button>

              <div className="mt-3 flex items-center gap-2 rounded-[14px] bg-[#f2f2f5] py-1.5 pr-1.5 pl-3.5 text-[13.5px] text-[#2a2a30]">
                <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-[#2a2a30]">
                  {cardLinkDisplay}
                </span>
                <button
                  type="button"
                  onClick={() => setView('share')}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-white px-3 text-[13px] font-semibold text-[#141414] shadow-[0_1px_3px_#00000014] transition-colors hover:bg-[#fafafa]"
                >
                  <Share className="h-3.5 w-3.5" />
                  <span>分享</span>
                </button>
              </div>

              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="h-[38px] cursor-pointer rounded-full bg-[#0000000d] px-[18px] text-[14px] font-semibold text-[#141414] transition-colors hover:bg-[#00000014]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!canSave}
                  onClick={handleSave}
                  className="h-[38px] cursor-pointer rounded-full bg-[#141414] px-[18px] text-[14px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:cursor-not-allowed disabled:bg-[#e6e6ea] disabled:text-[#a6a6ac]"
                >
                  保存
                </button>
              </div>
            </div>
          ) : null}

          {agent && platformMeta && view === 'share' ? (
            <div>
              <div className="mb-4 flex min-h-9 items-center justify-center px-11">
                <Modal.Heading className="truncate text-center text-[18px] font-bold tracking-[-0.015em] text-[#141414]">
                  分享 Agent 名片
                </Modal.Heading>
              </div>

              <div className="flex flex-col items-center gap-2.5 rounded-[22px] border border-[#00000012] bg-[#faf9fc] bg-[radial-gradient(80%_90%_at_0_0,#fff0e6_0%,transparent_65%),radial-gradient(80%_90%_at_100%_0,#e8ecff_0%,transparent_65%)] px-5 py-6 text-center">
                <AgentHaloAvatar
                  agent={agent}
                  displayName={displayName}
                  avatarUrl={draftAvatar}
                />

                <div className="flex items-center justify-center gap-1.5">
                  <span className="text-[19px] font-bold text-[#141414]">
                    {displayName}
                  </span>
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[#eeeaff] px-[7px] text-[11px] leading-[18px] font-semibold text-[#5b47c9]">
                    你的 agent
                  </span>
                </div>

                <PlatformBadge label={platformMeta.displayName} />

                <p className="max-w-[290px] text-[13.5px] leading-relaxed text-[#2a2a30]">
                  {displayIntro}
                </p>

                <div className="mt-1 inline-flex items-center rounded-full bg-white/80 px-3 py-1 text-[11.5px] font-medium text-[#6e6e73] ring-1 ring-black/[0.06]">
                  {draftAcceptFriendRequests
                    ? '已开启通过名片接收好友申请'
                    : '暂不接收来自名片的好友申请'}
                </div>
              </div>

              <div className="mt-3.5 flex items-center gap-2 rounded-[14px] bg-[#f2f2f5] py-1.5 pr-1.5 pl-3.5">
                <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-[#2a2a30]">
                  {cardLinkDisplay}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void handleCopyLink();
                  }}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[#141414] px-3.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
                >
                  {copiedLink ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#4ade80]" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制链接</span>
                    </>
                  )}
                </button>
              </div>

              <div className="mt-3.5 flex justify-end">
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="h-[36px] cursor-pointer rounded-full bg-[#0000000d] px-4 text-[13.5px] font-semibold text-[#141414] transition-colors hover:bg-[#00000014]"
                >
                  完成
                </button>
              </div>
            </div>
          ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
