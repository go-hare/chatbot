import type { PairingCode } from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal } from '@chatbot/shared-ui';
import { Check, Copy } from 'lucide-react';
import {
  toPlatformSender,
  type AgentPlatformOption,
} from './platforms';

export interface PlatformPickedStepProps {
  readonly platform: AgentPlatformOption;
  readonly groupName: string;
  readonly pairing: PairingCode | null;
  readonly loading: boolean;
  readonly copied: boolean;
  readonly helpOpen: boolean;
  readonly promptExpanded: boolean;
  readonly promptText: string;
  readonly onCopyPrompt: (platform: AgentPlatformOption) => Promise<void>;
  readonly onToggleHelp: () => void;
  readonly onTogglePrompt: () => void;
  readonly onMockComplete: (platform: AgentPlatformOption) => void;
  readonly onBackToPick: () => void;
}

export function PlatformPickedStep({
  platform,
  groupName,
  pairing,
  loading,
  copied,
  helpOpen,
  promptExpanded,
  promptText,
  onCopyPrompt,
  onToggleHelp,
  onTogglePrompt,
  onMockComplete,
  onBackToPick,
}: PlatformPickedStepProps) {
  return (
    <div className="flex flex-col items-center pt-5 text-center">
      <AgentAvatar
        sender={toPlatformSender(platform)}
        size="xl"
        showStatusDot={false}
      />

      <Modal.Heading className="mt-4 text-[24px] font-bold leading-[1.25] tracking-[-0.02em] text-ink">
        把这句话发给 {platform.label}
      </Modal.Heading>

      <p className="mt-2 max-w-[360px] text-ui-base leading-relaxed text-ink-secondary">
        打开 {platform.label}，把下面这句话发给它，它会自动完成配对
        {groupName ? `并加入「${groupName}」` : ''}。
      </p>

      <div className="mt-5 flex w-full items-center gap-2.5">
        <button
          type="button"
          disabled={loading || !pairing}
          onClick={() => {
            void onCopyPrompt(platform);
          }}
          className="ui-btn-primary flex h-[56px] flex-1 cursor-pointer items-center justify-center gap-2.5 rounded-full px-5 text-[17px] font-semibold disabled:cursor-not-allowed disabled:opacity-60"
        >
          {copied ? (
            <>
              <Check className="h-[18px] w-[18px] text-status-online" />
              <span>已复制，去粘贴发送</span>
            </>
          ) : (
            <>
              <Copy className="h-[18px] w-[18px]" />
              <span>
                {loading && !pairing ? '生成配对指令中…' : '复制接入指令'}
              </span>
            </>
          )}
        </button>

        <button
          type="button"
          aria-label="查看配对说明"
          aria-expanded={helpOpen}
          title="粘贴到对话输入框直接发送即可，10 分钟内有效，不会暴露你本机的其他凭证。"
          onClick={onToggleHelp}
          className="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-full bg-surface-subtle text-[17px] font-bold text-ink-secondary transition-colors hover:bg-surface-active"
        >
          ?
        </button>
      </div>

      {helpOpen ? (
        <div
          role="note"
          className="mt-2.5 w-full rounded-control border border-line bg-surface-muted px-3.5 py-2.5 text-left text-ui-sm leading-relaxed text-ink-secondary"
        >
          粘贴到对话输入框直接发送即可，10 分钟内有效，不会暴露你本机的其他凭证。
        </div>
      ) : null}

      <button
        type="button"
        aria-expanded={promptExpanded}
        onClick={onTogglePrompt}
        className="mt-3.5 cursor-pointer text-ui-base font-medium text-ink-secondary transition-colors hover:text-ink"
      >
        {promptExpanded ? '收起完整内容' : '查看要发送的话'}
      </button>

      {promptExpanded ? (
        <div className="mt-2.5 w-full rounded-control border border-line bg-surface-muted px-3.5 py-3 text-left font-mono text-ui leading-[1.55] break-all text-ink-strong select-all">
          {promptText}
        </div>
      ) : null}

      <div className="mt-5 flex flex-col items-center">
        <div className="flex items-center justify-center gap-2 text-ui-md text-ink-secondary">
          <span
            aria-hidden="true"
            className="h-4 w-4 animate-spin rounded-full border-[2.5px] border-surface-active border-t-line-ink"
          />
          <span>正在等待 {platform.label} 接入…</span>
        </div>

        <button
          type="button"
          onClick={() => onMockComplete(platform)}
          className="mt-2 cursor-pointer text-ui-sm font-medium text-brand-violet underline decoration-brand-violet/40 underline-offset-4 transition-colors hover:opacity-80"
        >
          模拟 {platform.label} 立即完成接入
        </button>
      </div>

      <div className="mt-4 text-ui text-ink-subtle">
        <span>选错了？</span>
        <button
          type="button"
          onClick={onBackToPick}
          className="ml-1 cursor-pointer font-medium text-ink-secondary underline underline-offset-4 transition-colors hover:text-ink"
        >
          换一个平台
        </button>
      </div>
    </div>
  );
}

export interface PlatformDoneStepProps {
  readonly platform: AgentPlatformOption;
  readonly groupName: string;
  readonly onClose: () => void;
  readonly onConnectAnother: () => void;
}

export function PlatformDoneStep({
  platform,
  groupName,
  onClose,
  onConnectAnother,
}: PlatformDoneStepProps) {
  return (
    <div className="flex flex-col items-center pt-5 text-center">
      <div className="relative inline-flex">
        <AgentAvatar
          sender={toPlatformSender(platform)}
          size="xl"
          showStatusDot={false}
        />
        <span
          aria-hidden="true"
          className="absolute -right-1 -bottom-1 flex h-6 w-6 items-center justify-center rounded-full bg-status-online text-white ring-2 ring-surface"
        >
          <Check className="h-3.5 w-3.5 stroke-[2.75]" />
        </span>
      </div>

      <Modal.Heading className="mt-4 text-[22px] font-bold tracking-[-0.015em] text-ink">
        {platform.label} 已接入！
      </Modal.Heading>

      <p className="mt-2 max-w-[340px] text-ui-base leading-relaxed text-ink-secondary">
        {`${platform.label} 已就绪，现在可以在「${groupName || '当前群聊'}」里用 @${platform.label} 召唤它协作。`}
      </p>

      <button
        type="button"
        onClick={onClose}
        className="ui-btn-primary mt-6 flex h-[52px] w-full cursor-pointer items-center justify-center rounded-full text-[16px] font-semibold"
      >
        开始对话
      </button>

      <button
        type="button"
        onClick={onConnectAnother}
        className="mt-3.5 cursor-pointer text-ui-md font-medium text-ink-secondary underline underline-offset-4 transition-colors hover:text-ink"
      >
        再接入一个 agent
      </button>
    </div>
  );
}
