import type { ReactNode } from 'react';
import { X } from 'lucide-react';

export interface SectionHeaderProps {
  readonly title: string;
  readonly right?: ReactNode;
}

export function SectionHeader({ title, right }: SectionHeaderProps) {
  return (
    <div className="flex items-center justify-between px-5 pt-4 pb-2">
      <span className="text-[12.5px] font-semibold text-[#6e6e73]">{title}</span>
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
  return (
    <aside
      aria-label={title}
      className="flex h-full w-[300px] shrink-0 flex-col overflow-hidden border-l border-[#00000012] bg-[#fbfbfc] shadow-[-10px_0_30px_#1e144614]"
    >
      <div className="flex h-[56px] shrink-0 items-center justify-between border-b border-[#00000010] px-5">
        <h2 className="text-[15px] font-bold text-[#141414]">{title}</h2>
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[#00000008] text-[#5f5f64] transition-colors hover:bg-[#00000014] hover:text-[#141414]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto">{children}</div>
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
        className="flex w-full cursor-pointer items-center justify-center rounded-[12px] bg-[#f2f2f5] py-2.5 text-[14px] font-semibold text-[#c9372c] transition-colors hover:bg-[#fcebea]"
      >
        {triggerLabel}
      </button>
    );
  }
  return (
    <div className="space-y-2 rounded-[14px] bg-[#fcebea] p-3">
      <p className="text-[13px] font-medium text-[#8f241c]">{prompt}</p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onConfirm}
          className="flex-1 cursor-pointer rounded-[10px] bg-[#c9372c] py-2 text-[13px] font-semibold text-white transition-colors hover:bg-[#b22e24]"
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 cursor-pointer rounded-[10px] bg-white py-2 text-[13px] font-semibold text-[#141414] transition-colors hover:bg-[#f2f2f5]"
        >
          取消
        </button>
      </div>
    </div>
  );
}
