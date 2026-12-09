import { cn } from '@heroui/react';

export interface ToggleSwitchProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly title?: string;
  readonly description?: string;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly variant?: 'card' | 'compact';
  readonly className?: string;
}

function SwitchPill({ checked }: { readonly checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative inline-flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200',
        checked ? 'bg-surface-inverse' : 'bg-ink/16'
      )}
    >
      <span
        className={cn(
          'block h-5 w-5 rounded-full bg-surface shadow-[0_1px_3px_rgba(0,0,0,0.2)] transition-transform duration-200',
          checked ? 'translate-x-4' : 'translate-x-0'
        )}
      />
    </span>
  );
}

export function ToggleSwitch({
  checked,
  onChange,
  title,
  description,
  ariaLabel,
  disabled = false,
  variant = 'card',
  className,
}: ToggleSwitchProps) {
  const handleClick = () => {
    if (!disabled) {
      onChange(!checked);
    }
  };

  if (title === undefined && description === undefined) {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={handleClick}
        className={cn(
          'relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50',
          checked ? 'bg-surface-inverse' : 'bg-ink/16',
          className
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'block h-5 w-5 rounded-full bg-surface shadow-[0_1px_3px_rgba(0,0,0,0.2)] transition-transform duration-200',
            checked ? 'translate-x-4' : 'translate-x-0'
          )}
        />
      </button>
    );
  }

  const isCompact = variant === 'compact';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? title}
      disabled={disabled}
      onClick={handleClick}
      className={cn(
        'flex w-full cursor-pointer items-center justify-between gap-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        isCompact
          ? 'rounded-item bg-surface-subtle px-3 py-2.5 hover:bg-surface-hover'
          : 'min-h-[48px] rounded-card bg-surface-muted px-3.5 py-3 hover:bg-surface-hover',
        className
      )}
    >
      <span className="min-w-0 flex-1">
        {title ? (
          <span
            className={cn(
              'block text-ink',
              isCompact
                ? 'text-ui-md font-semibold'
                : 'text-ui-base leading-snug font-medium'
            )}
          >
            {title}
          </span>
        ) : null}
        {description ? (
          <span
            className={cn(
              'mt-0.5 block text-ui-xs text-ink-muted',
              isCompact ? 'leading-[1.45]' : 'leading-snug'
            )}
          >
            {description}
          </span>
        ) : null}
      </span>
      <SwitchPill checked={checked} />
    </button>
  );
}
