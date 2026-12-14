'use client';

import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface CopyCommandButtonProps {
  readonly command: string;
  readonly label?: string;
  readonly variant?: 'terminal' | 'surface';
}

export function CopyCommandButton({
  command,
  label,
  variant = 'surface',
}: CopyCommandButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  };

  const containerClass =
    variant === 'terminal'
      ? 'border-white/10 bg-white/[0.04] text-[#e6e8f0] hover:border-white/20'
      : 'border-[var(--cb-line)] bg-[var(--cb-surface-muted)] text-[var(--cb-ink)] hover:border-[var(--cb-line-strong)]';

  const buttonClass =
    variant === 'terminal'
      ? 'bg-white/10 text-white/85 hover:bg-white/15'
      : 'bg-[var(--cb-surface-elevated)] text-[var(--cb-ink-secondary)] ring-1 ring-[var(--cb-line)] hover:text-[var(--cb-ink)]';

  return (
    <div
      className={`flex items-center justify-between gap-3 rounded-[14px] border px-3.5 py-2.5 transition ${containerClass}`}
    >
      <div className="min-w-0">
        {label && (
          <div
            className={`mb-0.5 text-[11px] font-medium ${
              variant === 'terminal' ? 'text-white/45' : 'text-[var(--cb-ink-subtle)]'
            }`}
          >
            {label}
          </div>
        )}
        <code className="block truncate font-mono text-[12.5px]">{command}</code>
      </div>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={`复制命令 ${command}`}
        className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition ${buttonClass}`}
      >
        {copied ? (
          <>
            <Check className="h-3.5 w-3.5 text-[#34d37c]" />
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
  );
}
