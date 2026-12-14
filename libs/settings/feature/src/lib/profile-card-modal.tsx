import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  buildCardShareUrl,
  formatShareUrlDisplay,
  type HumanSender,
  type UserProfilePatch,
} from '@chatbot/shared-util-domain';
import { Modal, SELF_AVATAR_TONE, ToggleSwitch, cn } from '@chatbot/shared-ui';
import {
  ArrowLeft,
  Camera,
  Check,
  Copy,
  Pencil,
  Share,
  Trash2,
  Upload,
} from 'lucide-react';

export type ProfileView = 'edit' | 'share';

export interface ProfileCardModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly user?: HumanSender | null;
  readonly onSaveProfile?: (patch: UserProfilePatch) => void;
}

function initialsForProfile(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return '?';
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function ProfileCardModal({
  isOpen,
  onOpenChange,
  user: userProp,
  onSaveProfile: onSaveProfileProp,
}: ProfileCardModalProps) {
  const storeCurrentUser = useSettingsStore((s) => s.currentUser);
  const storeUpdateUserProfile = useSettingsStore((s) => s.updateUserProfile);

  const user = userProp !== undefined ? userProp : storeCurrentUser;
  const onSaveProfile = onSaveProfileProp ?? storeUpdateUserProfile;

  const [view, setView] = useState<ProfileView>('edit');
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
    if (isOpen && user) {
      setDraftName(user.name);
      setDraftIntro(user.intro ?? '');
      setDraftAvatar(user.avatar);
      setDraftAcceptFriendRequests(user.acceptFriendRequests ?? true);
    }
  }, [isOpen, user]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const initialName = user?.name ?? '';
  const initialIntro = user?.intro ?? '';
  const initialAvatar = user?.avatar;
  const initialAcceptFriendRequests = user?.acceptFriendRequests ?? true;

  const trimmedName = draftName.trim();
  const trimmedIntro = draftIntro.trim();
  const isDirty =
    trimmedName !== initialName ||
    trimmedIntro !== initialIntro.trim() ||
    draftAvatar !== initialAvatar ||
    draftAcceptFriendRequests !== initialAcceptFriendRequests;
  const canSave = isDirty && trimmedName.length > 0;

  const cardCode = user?.cardCode?.trim() || null;
  const cardShareUrl = cardCode ? buildCardShareUrl(cardCode) : '';
  const cardLinkDisplay = cardShareUrl
    ? formatShareUrlDisplay(cardShareUrl)
    : '';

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
    if (!canSave) {
      return;
    }
    const patch: UserProfilePatch = {
      name: trimmedName,
      avatar: draftAvatar,
      intro: trimmedIntro,
      acceptFriendRequests: draftAcceptFriendRequests,
    };
    onSaveProfile(patch);
    onOpenChange(false);
  };

  const handleCopyLink = async () => {
    if (!cardShareUrl) {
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

  const displayName = trimmedName || user?.name || '';
  const displayIntro = trimmedIntro || '暂未填写个人简介';

  return (
    <Modal.Backdrop
      isOpen={isOpen && user !== null}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(400px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          {user && view === 'share' ? (
            <button
              type="button"
              aria-label="返回你的资料"
              onClick={() => setView('edit')}
              className="ui-modal-close absolute top-6 left-6 z-10 h-9 w-9 cursor-pointer backdrop-blur-xs"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}

          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-6 right-6 z-10 h-9 w-9 backdrop-blur-xs"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 text-inherit">
            {user && view === 'edit' ? (
            <div>
              <div className="pr-11">
                <Modal.Heading className="text-[18px] font-bold tracking-[-0.015em] text-ink">
                  你的资料
                </Modal.Heading>
                <p className="mt-0.5 text-ui text-ink-muted">
                  展示在群聊和个人名片上的样子
                </p>
              </div>

              <div className="mt-4 flex flex-col items-center gap-2 rounded-panel border border-line bg-surface-tint bg-[radial-gradient(80%_90%_at_0_0,#fce4ef_0%,transparent_65%),radial-gradient(80%_90%_at_100%_0,#e4ecff_0%,transparent_65%)] px-4 pt-[18px] pb-3">
                <div className="relative">
                  <div className="rounded-full bg-surface/55 p-1.5 shadow-[0_0_0_1px_rgba(255,255,255,0.85),0_10px_30px_rgba(20,16,40,0.1)]">
                    <div
                      className={cn(
                        'flex h-[72px] w-[72px] items-center justify-center overflow-hidden rounded-full text-[22px] font-semibold tracking-tight select-none',
                        draftAvatar ? 'bg-surface' : SELF_AVATAR_TONE
                      )}
                    >
                      {draftAvatar ? (
                        <img
                          src={draftAvatar}
                          alt={displayName}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span>{initialsForProfile(displayName)}</span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    aria-label={draftAvatar ? '编辑头像照片' : '上传头像照片'}
                    aria-expanded={draftAvatar ? photoMenuOpen : undefined}
                    onClick={handleCameraClick}
                    className="absolute right-0.5 bottom-0.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-surface-inverse text-white shadow-card ring-2 ring-surface transition-transform hover:scale-105"
                  >
                    <Camera className="h-3.5 w-3.5" />
                  </button>

                  {draftAvatar && photoMenuOpen ? (
                    <div
                      role="menu"
                      aria-label="头像操作"
                      className="absolute top-full right-0 z-20 mt-1.5 min-w-[120px] overflow-hidden rounded-control border border-line bg-surface p-1 shadow-popover"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setPhotoMenuOpen(false);
                          fileInputRef.current?.click();
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-chip px-2.5 py-1.5 text-left text-ui-sm font-medium text-ink transition-colors hover:bg-surface-muted"
                      >
                        <Upload className="h-3.5 w-3.5 text-ink-muted" />
                        <span>更换照片</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDraftAvatar(undefined);
                          setPhotoMenuOpen(false);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-chip px-2.5 py-1.5 text-left text-ui-sm font-medium text-danger transition-colors hover:bg-danger-bg"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>移除照片</span>
                      </button>
                    </div>
                  ) : null}

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    aria-label="选择头像文件"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </div>

                <div className="mt-1 flex max-w-full items-center justify-center gap-1.5">
                  <input
                    type="text"
                    aria-label="昵称"
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    placeholder="输入你的名字"
                    maxLength={32}
                    className="w-[140px] border-b-[1.5px] border-dashed border-ink/30 bg-transparent pb-0.5 text-center text-[18px] font-bold text-ink outline-none transition-colors focus:border-solid focus:border-line-ink"
                  />
                  <span className="inline-flex shrink-0 items-center rounded-full bg-brand-human px-[7px] text-2xs leading-[18px] font-semibold text-white">
                    真人
                  </span>
                </div>

                <div className="relative mt-1 w-full">
                  <textarea
                    aria-label="个人简介"
                    value={draftIntro}
                    onChange={(event) => setDraftIntro(event.target.value)}
                    placeholder="写一句话介绍你自己…"
                    rows={3}
                    maxLength={160}
                    className="min-h-[84px] w-full resize-none rounded-control border-[1.5px] border-dashed border-ink/22 bg-surface/80 py-2.5 pr-8 pl-3 text-ui-md leading-relaxed text-ink-strong outline-none transition-colors focus:border-solid focus:border-line-ink"
                  />
                  <Pencil
                    aria-hidden="true"
                    className="pointer-events-none absolute right-2.5 bottom-3 h-3.5 w-3.5 text-ink-subtle"
                  />
                </div>

                <p className="text-center text-ui-xs text-ink-muted">
                  你的名字和简介会展示在群聊与名片页上
                </p>
              </div>

              <ToggleSwitch
                title="接收好友申请"
                description="允许其他人通过你的名片链接发送好友申请"
                checked={draftAcceptFriendRequests}
                onChange={setDraftAcceptFriendRequests}
                className="mt-3.5"
              />

              <div className="mt-3 flex items-center gap-2 rounded-control bg-surface-subtle py-1.5 pr-1.5 pl-3.5 text-ui-md text-ink-strong">
                {cardLinkDisplay ? (
                  <span className="min-w-0 flex-1 truncate font-mono text-ui text-ink-strong">
                    {cardLinkDisplay}
                  </span>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-ui-xs text-ink-muted">
                    名片码暂不可用
                  </span>
                )}
                <button
                  type="button"
                  disabled={!cardCode}
                  onClick={() => setView('share')}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-surface px-3 text-ui font-semibold text-ink shadow-card transition-colors hover:bg-surface-tint disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Share className="h-3.5 w-3.5" />
                  <span>分享</span>
                </button>
              </div>

              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="ui-btn-secondary h-[38px] cursor-pointer rounded-full px-[18px] text-ui-base font-semibold"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!canSave}
                  onClick={handleSave}
                  className="ui-btn-primary h-[38px] cursor-pointer rounded-full px-[18px] text-ui-base font-semibold disabled:cursor-not-allowed disabled:bg-surface-active disabled:text-ink-subtle"
                >
                  保存
                </button>
              </div>
            </div>
          ) : null}

          {user && view === 'share' ? (
            <div>
              <div className="mb-4 flex min-h-9 items-center justify-center px-11">
                <Modal.Heading className="truncate text-center text-[18px] font-bold tracking-[-0.015em] text-ink">
                  分享名片
                </Modal.Heading>
              </div>

              <div className="flex flex-col items-center gap-2.5 rounded-panel border border-line bg-surface-tint bg-[radial-gradient(80%_90%_at_0_0,#fce4ef_0%,transparent_65%),radial-gradient(80%_90%_at_100%_0,#e4ecff_0%,transparent_65%)] px-5 py-6 text-center">
                <div className="rounded-full bg-surface/55 p-1.5 shadow-[0_0_0_1px_rgba(255,255,255,0.85),0_10px_30px_rgba(20,16,40,0.1)]">
                  <div
                    className={cn(
                      'flex h-[72px] w-[72px] items-center justify-center overflow-hidden rounded-full text-[22px] font-semibold tracking-tight select-none',
                      draftAvatar ? 'bg-surface' : SELF_AVATAR_TONE
                    )}
                  >
                    {draftAvatar ? (
                      <img
                        src={draftAvatar}
                        alt={displayName}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span>{initialsForProfile(displayName)}</span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-center gap-1.5">
                  <span className="text-[19px] font-bold text-ink">
                    {displayName}
                  </span>
                  <span className="inline-flex shrink-0 items-center rounded-full bg-brand-human px-[7px] text-2xs leading-[18px] font-semibold text-white">
                    真人
                  </span>
                </div>

                <p className="max-w-[290px] text-ui-md leading-relaxed text-ink-strong">
                  {displayIntro}
                </p>

                <div className="mt-1 inline-flex items-center rounded-full bg-surface/80 px-3 py-1 text-[11.5px] font-medium text-ink-muted ring-1 ring-line">
                  {draftAcceptFriendRequests
                    ? '已开启通过名片接收好友申请'
                    : '暂不接收来自名片的好友申请'}
                </div>
              </div>

              <div className="mt-3.5 flex items-center gap-2 rounded-control bg-surface-subtle py-1.5 pr-1.5 pl-3.5">
                {cardLinkDisplay ? (
                  <span className="min-w-0 flex-1 truncate font-mono text-ui text-ink-strong">
                    {cardLinkDisplay}
                  </span>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-ui-xs text-ink-muted">
                    名片码暂不可用
                  </span>
                )}
                <button
                  type="button"
                  disabled={!cardShareUrl}
                  onClick={() => {
                    void handleCopyLink();
                  }}
                  className="ui-btn-primary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {copiedLink ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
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
            </div>
          ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
