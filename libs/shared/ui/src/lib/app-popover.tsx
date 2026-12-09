import { useEffect, useRef, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Popover, cn } from '@heroui/react';
import { PACHAT_TOKENS } from './tokens';

export interface AppPopoverProps {
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly isOpen?: boolean;
  readonly onOpenChange?: (isOpen: boolean) => void;
  readonly className?: string;
}

export function AppPopover({
  trigger,
  children,
  isOpen,
  onOpenChange,
  className,
}: AppPopoverProps) {
  return (
    <Popover isOpen={isOpen} onOpenChange={onOpenChange}>
      <Popover.Trigger>{trigger}</Popover.Trigger>
      <Popover.Content
        className={cn(
          'rounded-2xl border border-[#00000012] bg-white/92 p-1.5 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.14)] backdrop-blur-xl',
          className
        )}
      >
        <Popover.Dialog className="outline-none">{children}</Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

export interface ContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

export interface ContextMenuProps {
  readonly open: boolean;
  readonly x: number;
  readonly y: number;
  readonly items: readonly ContextMenuItem[];
  readonly onClose: () => void;
}

export function ContextMenu({
  open,
  x,
  y,
  items,
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          ref={menuRef}
          role="menu"
          initial={{ opacity: 0, scale: 0.96, y: -4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: -4 }}
          transition={{ duration: 0.16, ease: PACHAT_TOKENS.easing }}
          style={{ left: x, top: y }}
          className="fixed z-50 min-w-[168px] rounded-2xl border border-[#00000014] bg-white/94 p-1.5 shadow-[0_18px_42px_-12px_rgba(0,0,0,0.18)] backdrop-blur-xl"
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                item.onSelect();
                onClose();
              }}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-colors',
                item.destructive
                  ? 'text-rose-600 hover:bg-rose-50'
                  : 'text-[#000000db] hover:bg-black/[0.05]',
                item.disabled && 'cursor-not-allowed opacity-40'
              )}
            >
              {item.icon ? (
                <span className="flex h-4 w-4 items-center justify-center opacity-75">
                  {item.icon}
                </span>
              ) : null}
              <span>{item.label}</span>
            </button>
          ))}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
