import type { ReactNode } from 'react';
import { Dropdown } from '@heroui/react';
import { cn } from './cn';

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
          'inline-flex items-center justify-center rounded-item transition-colors outline-none',
          triggerClassName
        )}
      >
        {trigger}
      </Dropdown.Trigger>
      <Dropdown.Popover className="min-w-[176px] rounded-card border border-line bg-surface/94 p-1.5 shadow-popover backdrop-blur-xl">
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
                'flex items-center gap-2 rounded-item px-3 py-2 text-ui outline-none',
                item.destructive
                  ? 'text-danger data-[hovered]:bg-danger-bg'
                  : 'text-ink data-[hovered]:bg-line-subtle'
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
