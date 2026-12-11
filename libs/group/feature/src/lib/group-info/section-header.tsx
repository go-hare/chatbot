import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

export interface SectionHeaderProps {
  readonly title: string;
  readonly right?: ReactNode;
}

export function SectionHeader({ title, right }: SectionHeaderProps) {
  return (
    <div className="flex items-center justify-between px-5 pt-4 pb-2">
      <span className="text-ui-sm font-semibold text-ink-muted">{title}</span>
      {right}
    </div>
  );
}

export interface InfoDrawerShellProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function InfoDrawerShell({ title, onClose, children }: InfoDrawerShellProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  return (
    <aside
      aria-label={title}
      className="ui-list-gradient flex h-full w-[300px] shrink-0 flex-col overflow-hidden border-l border-line shadow-popover"
    >
      <div className="desktop-drag-region ui-header-gradient flex h-[56px] shrink-0 items-center justify-between border-b border-line px-5">
        <h2 className="text-ui-lg font-bold text-ink">{title}</h2>
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="desktop-no-drag ui-modal-close cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}

export interface InlineDangerConfirmProps {
  readonly isConfirming: boolean;
  readonly triggerLabel: string;
  readonly prompt: string;
  readonly confirmLabel: string;
  readonly onRequestConfirm: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

export function InlineDangerConfirm({
  isConfirming,
  triggerLabel,
  prompt,
  confirmLabel,
  onRequestConfirm,
  onCancel,
  onConfirm,
}: InlineDangerConfirmProps) {
  if (!isConfirming) {
    return (
      <button
        type="button"
        onClick={onRequestConfirm}
        className="flex w-full cursor-pointer items-center justify-center rounded-item bg-surface-subtle py-2.5 text-ui-base font-semibold text-danger transition-colors hover:bg-danger-bg"
      >
        {triggerLabel}
      </button>
    );
  }
  return (
    <div className="space-y-2 rounded-control bg-danger-bg p-3">
      <p className="text-ui font-medium text-danger">{prompt}</p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onConfirm}
          className="flex-1 cursor-pointer rounded-chip bg-danger py-2 text-ui font-semibold text-white transition-colors hover:bg-danger/90"
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 cursor-pointer rounded-chip bg-surface py-2 text-ui font-semibold text-ink transition-colors hover:bg-surface-subtle"
        >
          取消
        </button>
      </div>
    </div>
  );
}
