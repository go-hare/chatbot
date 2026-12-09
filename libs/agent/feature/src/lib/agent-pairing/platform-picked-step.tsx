import type {
  CreatedPersonalAccessToken,
  DaemonRuntimeStatus,
  PairingCode,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal } from '@chatbot/shared-ui';
import { Check, Copy, KeyRound, ShieldAlert, Terminal } from 'lucide-react';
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
  readonly daemonRuntimes: readonly DaemonRuntimeStatus[];
  readonly daemonToken: CreatedPersonalAccessToken | null;
  readonly daemonTokenLoading: boolean;
  readonly daemonTokenError: string | null;
  readonly daemonCopied: boolean;
  readonly daemonCommands: string;
  readonly onCopyPrompt: (platform: AgentPlatformOption) => Promise<void>;
  readonly onGenerateDaemonToken: (
    platform: AgentPlatformOption
  ) => Promise<void>;
  readonly onCopyDaemonCommands: (
    platform: AgentPlatformOption
  ) => Promise<void>;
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
  daemonRuntimes,
  daemonToken,
  daemonTokenLoading,
  daemonTokenError,
  daemonCopied,
  daemonCommands,
  onCopyPrompt,
  onGenerateDaemonToken,
  onCopyDaemonCommands,
  onToggleHelp,
  onTogglePrompt,
  onMockComplete,
  onBackToPick,
}: PlatformPickedStepProps) {
  const isPlatformOnlineInDaemon = daemonRuntimes.some(
    (runtime) =>
      runtime.online &&
      (runtime.platform.toLowerCase() === platform.id.toLowerCase() ||
        runtime.platform.toLowerCase() === platform.platform.toLowerCase())
  );

  return (
    <div className="flex flex-col items-center pt-3 text-center">
      <AgentAvatar
        sender={toPlatformSender(platform)}
        size="xl"
        showStatusDot={false}
      />

      <Modal.Heading className="mt-4 text-[24px] font-bold leading-[1.25] tracking-[-0.02em] text-ink">
        把这句话发给 {platform.label}
      </Modal.Heading>

      {isPlatformOnlineInDaemon ? (
        <div
          data-testid="daemon-platform-online-badge"
          className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-status-online/25 bg-status-online-bg px-3 py-1 text-ui-xs font-semibold text-status-online-ink"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-status-online"
          />
          <span>本机 {platform.label} 已在线运行中</span>
        </div>
      ) : null}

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

      <section
        aria-label="通过本机 pachat-daemon 真实接入"
        className="mt-5 w-full rounded-card border border-line bg-surface-muted/80 p-3.5 text-left"
      >
        <div className="flex items-center gap-2 text-ui font-semibold text-ink">
          <Terminal className="h-4 w-4 shrink-0 text-brand-violet" />
          <span>通过本机 pachat-daemon 真实接入</span>
        </div>

        <p className="mt-1 text-ui-xs leading-relaxed text-ink-secondary">
          在开发机终端登录并启动本地 Daemon，即可把本机 {platform.label} CLI
          接入当前账号并自动响应群聊消息。
        </p>

        {daemonTokenError ? (
          <div
            role="alert"
            className="mt-2.5 rounded-item border border-danger/20 bg-danger-bg px-3 py-2 text-ui-xs text-danger"
          >
            {daemonTokenError}
          </div>
        ) : null}

        {daemonToken ? (
          <div className="mt-3 space-y-2.5">
            <pre
              data-testid="daemon-cli-commands"
              className="overflow-x-auto rounded-item border border-line bg-surface p-3 font-mono text-2xs leading-relaxed text-ink-strong select-all"
            >
              {daemonCommands}
            </pre>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void onCopyDaemonCommands(platform);
                }}
                className="ui-btn-primary inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3.5 text-ui-xs font-semibold"
              >
                {daemonCopied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-status-online" />
                    <span>已复制命令</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>复制命令</span>
                  </>
                )}
              </button>
            </div>

            <div className="flex items-start gap-1.5 rounded-item border border-status-warn/25 bg-status-warn-bg px-2.5 py-2 text-2xs leading-relaxed text-status-warn-ink">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                此个人访问令牌（PAT）仅展示一次，请立即在终端运行；如需吊销可前往「设置
                → 个人访问令牌」。
              </span>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={daemonTokenLoading}
            onClick={() => {
              void onGenerateDaemonToken(platform);
            }}
            className="ui-btn-secondary mt-3 inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-full px-4 text-ui-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
          >
            <KeyRound className="h-3.5 w-3.5 text-brand-violet" />
            <span>
              {daemonTokenLoading
                ? '正在签发 PAT 并生成命令…'
                : '生成 Daemon 登录命令（自动签发 PAT）'}
            </span>
          </button>
        )}
      </section>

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
