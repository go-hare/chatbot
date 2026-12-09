import { useCallback, useEffect, useRef, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import type { AgentSender, PairingCode } from '@chatbot/shared-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/ui';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Plus,
  Terminal,
} from 'lucide-react';

export interface AgentPlatformOption {
  readonly id: string;
  readonly label: string;
  readonly platform: string;
  readonly badge: string;
}

export type ConnectStep =
  | { readonly kind: 'list' }
  | { readonly kind: 'pick' }
  | { readonly kind: 'picked'; readonly platform: AgentPlatformOption }
  | { readonly kind: 'done'; readonly platform: AgentPlatformOption };

export const PRIMARY_PLATFORMS: readonly AgentPlatformOption[] = [
  { id: 'claude', label: 'Claude Code', platform: 'claude', badge: 'Claude' },
  { id: 'codex', label: 'Codex', platform: 'codex', badge: 'Codex' },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    platform: 'deepseek',
    badge: 'DeepSeek',
  },
  { id: 'gemini', label: 'Gemini', platform: 'gemini', badge: 'Gemini' },
  { id: 'cursor', label: 'Cursor', platform: 'cursor', badge: 'Cursor' },
  { id: 'kimi', label: 'Kimi', platform: 'kimi', badge: 'Kimi' },
  { id: 'qwen', label: 'Qwen', platform: 'qwen', badge: 'Qwen' },
  {
    id: 'openclaw',
    label: 'OpenClaw',
    platform: 'openclaw',
    badge: 'OpenClaw',
  },
];

export const MORE_PLATFORMS: readonly AgentPlatformOption[] = [
  { id: 'glm', label: 'GLM', platform: 'glm', badge: 'GLM' },
  { id: 'grok', label: 'Grok', platform: 'grok', badge: 'Grok' },
  { id: 'doubao', label: '豆包', platform: 'doubao', badge: '豆包' },
  { id: 'minimax', label: 'MiniMax', platform: 'minimax', badge: 'MiniMax' },
];

export const CUSTOM_PLATFORM: AgentPlatformOption = {
  id: 'custom',
  label: '自定义 Agent',
  platform: 'custom',
  badge: 'CLI',
};

const ALL_PLATFORMS: readonly AgentPlatformOption[] = [
  ...PRIMARY_PLATFORMS,
  ...MORE_PLATFORMS,
  CUSTOM_PLATFORM,
];

function findPlatformOption(
  platformKey: string | null | undefined
): AgentPlatformOption | null {
  if (!platformKey) {
    return null;
  }
  const normalized = platformKey.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return (
    ALL_PLATFORMS.find(
      (option) =>
        option.id.toLowerCase() === normalized ||
        option.platform.toLowerCase() === normalized ||
        option.badge.toLowerCase() === normalized ||
        normalized.includes(option.id.toLowerCase())
    ) ?? null
  );
}

function toPlatformSender(option: AgentPlatformOption): AgentSender {
  return {
    kind: 'agent',
    id: `platform-${option.id}`,
    name: option.label,
    platform: option.platform,
    badge: option.badge,
    wakeState: 'online',
  };
}

export function buildPairingPrompt(
  platform: AgentPlatformOption,
  pairing: PairingCode | null,
  groupName: string
): string {
  const code = pairing?.code ?? '•••-•••';
  const groupSegment = groupName ? `群聊「${groupName}」` : '当前群聊';
  return `请帮我接入 Chatbot ${groupSegment}，执行：chatbot pair ${code} --platform ${platform.id} --name "${platform.label}"`;
}

export interface AgentPairingModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly groupId: string | null;
  readonly groupName: string;
  readonly initialMode?: 'own-list' | 'pick';
  readonly initialPlatformId?: string | null;
  readonly ownAgentsNotInGroup?: readonly AgentSender[];
  readonly onAddOwnAgent?: (agent: AgentSender) => Promise<void>;
  readonly onGenerateCode: (groupId: string) => Promise<PairingCode>;
  readonly onMockConnected?: (platform: AgentPlatformOption) => void;
}

export function AgentPairingModal({
  isOpen,
  onOpenChange,
  groupId,
  groupName,
  initialMode = 'pick',
  initialPlatformId = null,
  ownAgentsNotInGroup = [],
  onAddOwnAgent,
  onGenerateCode,
  onMockConnected,
}: AgentPairingModalProps) {
  const [step, setStep] = useState<ConnectStep>(() => {
    const initialPlatform = findPlatformOption(initialPlatformId);
    if (initialPlatform) {
      return { kind: 'picked', platform: initialPlatform };
    }
    return initialMode === 'own-list' && ownAgentsNotInGroup.length > 0
      ? { kind: 'list' }
      : { kind: 'pick' };
  });
  const [listSnapshot, setListSnapshot] = useState<readonly AgentSender[]>(
    () => (initialMode === 'own-list' ? ownAgentsNotInGroup : [])
  );
  const [joinedIds, setJoinedIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const ownAgentsRef = useRef(ownAgentsNotInGroup);
  ownAgentsRef.current = ownAgentsNotInGroup;

  const canReturnToList = initialMode === 'own-list' && listSnapshot.length > 0;

  const clearCopyState = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopied(false);
  }, []);

  const loadCode = useCallback(async () => {
    if (!groupId) {
      return;
    }
    setLoading(true);
    try {
      const next = await onGenerateCode(groupId);
      setPairing(next);
    } finally {
      setLoading(false);
    }
  }, [groupId, onGenerateCode]);

  useEffect(() => {
    const snapshot =
      initialMode === 'own-list' ? [...ownAgentsRef.current] : [];
    const initialPlatform = findPlatformOption(initialPlatformId);
    setListSnapshot(snapshot);
    setJoinedIds(new Set());
    setJoiningId(null);
    setStep(
      initialPlatform
        ? { kind: 'picked', platform: initialPlatform }
        : initialMode === 'own-list' && snapshot.length > 0
          ? { kind: 'list' }
          : { kind: 'pick' }
    );
    setMoreExpanded(false);
    setPromptExpanded(false);
    setHelpOpen(false);
    clearCopyState();

    if (!isOpen || !groupId) {
      return;
    }

    let cancelled = false;
    setLoading(true);
    void onGenerateCode(groupId)
      .then((next) => {
        if (!cancelled) {
          setPairing(next);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    groupId,
    initialMode,
    initialPlatformId,
    onGenerateCode,
    clearCopyState,
  ]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleJoinOwnAgent = async (agent: AgentSender) => {
    if (!onAddOwnAgent || joiningId || joinedIds.has(agent.id)) {
      return;
    }
    setJoiningId(agent.id);
    try {
      await onAddOwnAgent(agent);
      setJoinedIds((prev) => {
        const next = new Set(prev);
        next.add(agent.id);
        return next;
      });
    } finally {
      setJoiningId(null);
    }
  };

  const handleSelectPlatform = (platform: AgentPlatformOption) => {
    clearCopyState();
    setPromptExpanded(false);
    setHelpOpen(false);
    setStep({ kind: 'picked', platform });
    if (!pairing && groupId && !loading) {
      void loadCode();
    }
  };

  const handleBackToPick = () => {
    clearCopyState();
    setPromptExpanded(false);
    setHelpOpen(false);
    setStep({ kind: 'pick' });
  };

  const handleBackToList = () => {
    clearCopyState();
    setMoreExpanded(false);
    setPromptExpanded(false);
    setHelpOpen(false);
    setStep({ kind: 'list' });
  };

  const handleConnectAnother = () => {
    handleBackToPick();
    setMoreExpanded(false);
    if (groupId) {
      void loadCode();
    }
  };

  const handleCopyPrompt = async (platform: AgentPlatformOption) => {
    if (!pairing) {
      return;
    }
    const promptText = buildPairingPrompt(platform, pairing, groupName);
    const ok = await getDesktopBridge().copyText(promptText);
    if (ok) {
      clearCopyState();
      setCopied(true);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  };

  const handleMockComplete = (platform: AgentPlatformOption) => {
    clearCopyState();
    setHelpOpen(false);
    onMockConnected?.(platform);
    setStep({ kind: 'done', platform });
  };

  const promptText =
    step.kind === 'picked'
      ? buildPairingPrompt(step.platform, pairing, groupName)
      : '';

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="lg" className="p-4">
        <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(480px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          {step.kind === 'picked' ? (
            <button
              type="button"
              aria-label="返回选择平台"
              onClick={handleBackToPick}
              className="absolute top-[18px] left-[18px] z-10 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[#f4f4f6]/90 text-[#141414]/80 backdrop-blur-xs transition-colors hover:bg-[#eaeaee] hover:text-[#141414]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : step.kind === 'pick' && canReturnToList ? (
            <button
              type="button"
              aria-label="返回已有 agent 列表"
              onClick={handleBackToList}
              className="absolute top-[18px] left-[18px] z-10 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[#f4f4f6]/90 text-[#141414]/80 backdrop-blur-xs transition-colors hover:bg-[#eaeaee] hover:text-[#141414]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}

          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-[18px] right-[18px] z-10 flex h-9 w-9 items-center justify-center rounded-full bg-[#f4f4f6]/90 text-[#141414]/80 backdrop-blur-xs transition-colors hover:bg-[#eaeaee] hover:text-[#141414]"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-[28px] py-[26px] text-inherit">
            {step.kind === 'list' ? (
            <div className="pt-1">
              <div className="px-9 text-center">
                <Modal.Heading className="text-[22px] font-semibold tracking-[-0.015em] text-[#141414]">
                  拉自己的 agent 进群
                </Modal.Heading>
                <p className="mt-1.5 text-[14px] leading-relaxed text-[#5f5f64]">
                  把你已接入的 agent 直接加入「{groupName || '当前群聊'}」，或接入新的 agent。
                </p>
              </div>

              <div className="mt-5 space-y-2">
                {listSnapshot.map((agent) => {
                  const isJoined = joinedIds.has(agent.id);
                  const isJoining = joiningId === agent.id;
                  return (
                    <div
                      key={agent.id}
                      className="flex min-h-[56px] items-center gap-3 rounded-[16px] bg-[#f5f5f7] px-3 py-2"
                    >
                      <AgentAvatar
                        sender={agent}
                        size="md"
                        showStatusDot={false}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-semibold text-[#141414]">
                          {agent.name}
                        </div>
                        <div className="truncate text-[12px] text-[#6e6e73]">
                          {agent.badge} · {agent.platform}
                        </div>
                      </div>
                      {isJoined ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#e6f9ef] px-3 py-1.5 text-[12.5px] font-semibold text-[#15803d]">
                          <Check className="h-3.5 w-3.5" />
                          <span>已加入</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={isJoining}
                          onClick={() => {
                            void handleJoinOwnAgent(agent);
                          }}
                          className="shrink-0 cursor-pointer rounded-full bg-[#141414] px-3.5 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:opacity-60"
                        >
                          {isJoining ? '加入中…' : '加入群聊'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 border-t border-[#0000000f] pt-3">
                <button
                  type="button"
                  onClick={() => setStep({ kind: 'pick' })}
                  className="flex min-h-[48px] w-full cursor-pointer items-center justify-between rounded-[14px] px-3 text-[14px] font-semibold text-[#141414] transition-colors hover:bg-[#f5f5f7]"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#f5f5f7] text-[#141414]">
                      <Plus className="h-4 w-4" />
                    </span>
                    <span>接入新 agent</span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-[#8e8e93]" />
                </button>
              </div>
            </div>
          ) : null}

          {step.kind === 'pick' ? (
            <div className="pt-1">
              <div className="px-9 text-center">
                <Modal.Heading className="text-[22px] font-semibold tracking-[-0.015em] text-[#141414]">
                  接入新 agent
                </Modal.Heading>
                <p className="mt-1.5 text-[14px] leading-relaxed text-[#5f5f64]">
                  选择你正在用的 agent 平台，复制一句话发给它即可完成接入。
                </p>
              </div>

              <div className="mt-5 grid grid-cols-4 gap-[10px]">
                {PRIMARY_PLATFORMS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => handleSelectPlatform(option)}
                    className="flex h-[88px] cursor-pointer flex-col items-center justify-center gap-2 rounded-[16px] border border-[#00000017] bg-white px-1.5 transition-all hover:border-[#00000024] hover:bg-[#f5f5f7] active:scale-[0.98]"
                  >
                    <span aria-hidden="true" className="inline-flex">
                      <AgentAvatar
                        sender={toPlatformSender(option)}
                        size="lg"
                        showStatusDot={false}
                      />
                    </span>
                    <span className="max-w-full truncate text-[12px] font-medium leading-tight text-[#141414]">
                      {option.label}
                    </span>
                  </button>
                ))}
              </div>

              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  aria-expanded={moreExpanded}
                  onClick={() => setMoreExpanded((prev) => !prev)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#f5f5f7] px-3.5 py-1.5 text-[13px] font-medium text-[#5f5f64] transition-colors hover:bg-[#ececf0] hover:text-[#141414]"
                >
                  <span>更多平台</span>
                  <ChevronDown
                    className={cn(
                      'h-3.5 w-3.5 transition-transform duration-200',
                      moreExpanded && 'rotate-180'
                    )}
                  />
                </button>
              </div>

              {moreExpanded ? (
                <div className="mt-2.5 space-y-2.5 rounded-[16px] bg-[#f6f6f8] p-3">
                  <div className="grid grid-cols-4 gap-2">
                    {MORE_PLATFORMS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => handleSelectPlatform(option)}
                        className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[12px] border border-[#0000000d] bg-white px-1.5 py-2.5 transition-all hover:border-[#0000001f] hover:bg-[#fafafa] active:scale-[0.98]"
                      >
                        <span aria-hidden="true" className="inline-flex">
                          <AgentAvatar
                            sender={toPlatformSender(option)}
                            size="md"
                            showStatusDot={false}
                          />
                        </span>
                        <span className="max-w-full truncate text-[12px] font-medium leading-tight text-[#141414]">
                          {option.label}
                        </span>
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => handleSelectPlatform(CUSTOM_PLATFORM)}
                    className="flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-[12px] border-[1.5px] border-dashed border-[#bdbdc5] bg-transparent px-3 text-[13.5px] font-semibold text-[#3a3a3e] transition-colors hover:bg-white"
                  >
                    <Terminal className="h-4 w-4 text-[#5f5f64]" />
                    <span>没有我的平台 · 通用命令行接入</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {step.kind === 'picked' ? (
            <div className="flex flex-col items-center pt-5 text-center">
              <AgentAvatar
                sender={toPlatformSender(step.platform)}
                size="xl"
                showStatusDot={false}
              />

              <Modal.Heading className="mt-4 text-[24px] font-bold leading-[1.25] tracking-[-0.02em] text-[#141414]">
                把这句话发给 {step.platform.label}
              </Modal.Heading>

              <p className="mt-2 max-w-[360px] text-[14px] leading-relaxed text-[#5f5f64]">
                打开 {step.platform.label}，把下面这句话发给它，它会自动完成配对
                {groupName ? `并加入「${groupName}」` : ''}。
              </p>

              <div className="mt-5 flex w-full items-center gap-2.5">
                <button
                  type="button"
                  disabled={loading || !pairing}
                  onClick={() => {
                    void handleCopyPrompt(step.platform);
                  }}
                  className="flex h-[56px] flex-1 cursor-pointer items-center justify-center gap-2.5 rounded-full bg-[#141414] px-5 text-[17px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {copied ? (
                    <>
                      <Check className="h-[18px] w-[18px] text-[#7ee2a8]" />
                      <span>已复制，去粘贴发送</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-[18px] w-[18px]" />
                      <span>
                        {loading && !pairing
                          ? '生成配对指令中…'
                          : '复制接入指令'}
                      </span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  aria-label="查看配对说明"
                  aria-expanded={helpOpen}
                  title="粘贴到对话输入框直接发送即可，10 分钟内有效，不会暴露你本机的其他凭证。"
                  onClick={() => setHelpOpen((prev) => !prev)}
                  className="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#f1f1f4] text-[17px] font-bold text-[#55555a] transition-colors hover:bg-[#e5e5ea]"
                >
                  ?
                </button>
              </div>

              {helpOpen ? (
                <div
                  role="note"
                  className="mt-2.5 w-full rounded-[14px] border border-[#0000000f] bg-[#f8f8fa] px-3.5 py-2.5 text-left text-[12.5px] leading-relaxed text-[#55555a]"
                >
                  粘贴到对话输入框直接发送即可，10 分钟内有效，不会暴露你本机的其他凭证。
                </div>
              ) : null}

              <button
                type="button"
                aria-expanded={promptExpanded}
                onClick={() => setPromptExpanded((prev) => !prev)}
                className="mt-3.5 cursor-pointer text-[14px] font-medium text-[#5f5f64] transition-colors hover:text-[#141414]"
              >
                {promptExpanded ? '收起完整内容' : '查看要发送的话'}
              </button>

              {promptExpanded ? (
                <div className="mt-2.5 w-full rounded-[14px] border border-[#0000000f] bg-[#f5f5f7] px-3.5 py-3 text-left font-mono text-[13px] leading-[1.55] break-all text-[#2b2b30] select-all">
                  {promptText}
                </div>
              ) : null}

              <div className="mt-5 flex flex-col items-center">
                <div className="flex items-center justify-center gap-2 text-[13.5px] text-[#5f5f64]">
                  <span
                    aria-hidden="true"
                    className="h-4 w-4 animate-spin rounded-full border-[2.5px] border-[#e2e2e8] border-t-[#141414]"
                  />
                  <span>正在等待 {step.platform.label} 接入…</span>
                </div>

                <button
                  type="button"
                  onClick={() => handleMockComplete(step.platform)}
                  className="mt-2 cursor-pointer text-[12.5px] font-medium text-[#5b4ce6] underline decoration-[#5b4ce6]/40 underline-offset-4 transition-colors hover:text-[#4338ca] hover:decoration-[#4338ca]"
                >
                  模拟 {step.platform.label} 立即完成接入
                </button>
              </div>

              <div className="mt-4 text-[13px] text-[#8a8a92]">
                <span>选错了？</span>
                <button
                  type="button"
                  onClick={handleBackToPick}
                  className="ml-1 cursor-pointer font-medium text-[#5f5f64] underline underline-offset-4 transition-colors hover:text-[#141414]"
                >
                  换一个平台
                </button>
              </div>
            </div>
          ) : null}

          {step.kind === 'done' ? (
            <div className="flex flex-col items-center pt-5 text-center">
              <div className="relative inline-flex">
                <AgentAvatar
                  sender={toPlatformSender(step.platform)}
                  size="xl"
                  showStatusDot={false}
                />
                <span
                  aria-hidden="true"
                  className="absolute -right-1 -bottom-1 flex h-6 w-6 items-center justify-center rounded-full bg-[#22a25a] text-white ring-2 ring-white"
                >
                  <Check className="h-3.5 w-3.5 stroke-[2.75]" />
                </span>
              </div>

              <Modal.Heading className="mt-4 text-[22px] font-bold tracking-[-0.015em] text-[#141414]">
                {step.platform.label} 已接入！
              </Modal.Heading>

              <p className="mt-2 max-w-[340px] text-[14px] leading-relaxed text-[#5f5f64]">
                {`${step.platform.label} 已就绪，现在可以在「${groupName || '当前群聊'}」里用 @${step.platform.label} 召唤它协作。`}
              </p>

              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="mt-6 flex h-[52px] w-full cursor-pointer items-center justify-center rounded-full bg-[#141414] text-[16px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
              >
                开始对话
              </button>

              <button
                type="button"
                onClick={handleConnectAnother}
                className="mt-3.5 cursor-pointer text-[13.5px] font-medium text-[#5f5f64] underline underline-offset-4 transition-colors hover:text-[#141414]"
              >
                再接入一个 agent
              </button>
            </div>
          ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
