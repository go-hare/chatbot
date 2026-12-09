import { useCallback, useEffect, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import type { PairingCode } from '@chatbot/shared-domain';
import {
  AppModal,
  Button,
  PRIMARY_ACTION_BUTTON_CLASS,
  cn,
} from '@chatbot/ui';
import { Check, Copy, RefreshCw } from 'lucide-react';

export interface AgentPairingModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly groupId: string | null;
  readonly groupName: string;
  readonly onGenerateCode: (groupId: string) => Promise<PairingCode>;
}

export function AgentPairingModal({
  isOpen,
  onOpenChange,
  groupId,
  groupName,
  onGenerateCode,
}: AgentPairingModalProps) {
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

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
    if (isOpen && groupId) {
      void loadCode();
    }
  }, [isOpen, groupId, loadCode]);

  const handleCopyCommand = async () => {
    if (!pairing) {
      return;
    }
    const ok = await getDesktopBridge().copyText(pairing.commandHint);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <AppModal
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title="Agent 配对接入码"
      description={`在本地 CLI 或远端 Agent 节点运行下方命令，即可安全加入「${groupName}」。`}
      size="sm"
      footer={
        <>
          <Button
            variant="ghost"
            isDisabled={loading}
            onPress={() => {
              void loadCode();
            }}
            className="rounded-full px-4 text-[13px]"
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            刷新配对码
          </Button>
          <Button
            variant="primary"
            onPress={() => onOpenChange(false)}
            className={cn(
              'rounded-full px-5 text-[13px]',
              PRIMARY_ACTION_BUTTON_CLASS
            )}
          >
            完成
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-col items-center justify-center rounded-2xl border border-indigo-200/70 bg-gradient-to-br from-indigo-50/80 via-white to-sky-50/80 px-4 py-6">
          <span className="text-[11px] font-medium tracking-wider text-indigo-600/75 uppercase">
            一次性配对码（10 分钟有效）
          </span>
          <div className="mt-2 font-mono text-[30px] font-semibold tracking-[0.18em] text-indigo-950 tabular-nums">
            {loading || !pairing ? '•••-•••' : pairing.code}
          </div>
        </div>

        {pairing ? (
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-slate-600">
              CLI 快捷接入命令
            </div>
            <div className="flex items-center gap-2 rounded-2xl border border-indigo-950/[0.09] bg-white px-3 py-2.5">
              <code className="flex-1 truncate font-mono text-[12px] text-slate-700">
                {pairing.commandHint}
              </code>
              <button
                type="button"
                aria-label="复制接入命令"
                onClick={() => {
                  void handleCopyCommand();
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-indigo-50 px-2.5 py-1 text-[12px] font-medium text-indigo-600 transition-colors hover:bg-indigo-100"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>复制</span>
                  </>
                )}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </AppModal>
  );
}
