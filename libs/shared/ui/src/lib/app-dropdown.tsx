import type { ReactNode } from 'react';
import { Dropdown, cn } from '@heroui/react';

export interface AppDropdownItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly destructive?: boolean;
  readonly onAction: () => void;
}

export interface AppDropdownProps {
  readonly trigger: ReactNode;
  readonly items: readonly AppDropdownItem[];
  readonly ariaLabel: string;
  readonly triggerClassName?: string;
}

export function AppDropdown({
  trigger,
  items,
  ariaLabel,
  triggerClassName,
}: AppDropdownProps) {
  return (
    <Dropdown>
      <Dropdown.Trigger
        aria-label={ariaLabel}
        className={cn(
          'inline-flex items-center justify-center rounded-xl transition-colors outline-none',
          triggerClassName
        )}
      >
        {trigger}
      </Dropdown.Trigger>
      <Dropdown.Popover className="min-w-[176px] rounded-2xl border border-[#00000012] bg-white/94 p-1.5 shadow-[0_18px_42px_-12px_rgba(0,0,0,0.16)] backdrop-blur-xl">
        <Dropdown.Menu
          aria-label={ariaLabel}
          onAction={(key) => {
            const match = items.find((item) => item.id === String(key));
            match?.onAction();
          }}
        >
          {items.map((item) => (
            <Dropdown.Item
              key={item.id}
              id={item.id}
              textValue={item.label}
              className={cn(
                'flex items-center gap-2 rounded-xl px-3 py-2 text-[13px] outline-none',
                item.destructive
                  ? 'text-rose-600 data-[hovered]:bg-rose-50'
                  : 'text-[#000000db] data-[hovered]:bg-black/[0.05]'
              )}
            >
              {item.icon ? (
                <span className="flex h-4 w-4 items-center justify-center opacity-75">
                  {item.icon}
                </span>
              ) : null}
              <span>{item.label}</span>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
