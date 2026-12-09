import { Switch } from '@heroui/react';
import { cn } from './cn';

export interface AppSwitchProps {
  readonly label: string;
  readonly description?: string;
  readonly isSelected: boolean;
  readonly onChange: (isSelected: boolean) => void;
  readonly isDisabled?: boolean;
  readonly className?: string;
}

export function AppSwitch({
  label,
  description,
  isSelected,
  onChange,
  isDisabled = false,
  className,
}: AppSwitchProps) {
  return (
    <Switch
      isSelected={isSelected}
      onChange={onChange}
      isDisabled={isDisabled}
      className={cn(
        'flex w-full items-center justify-between gap-4 rounded-card border border-line bg-surface-muted/70 px-4 py-3.5 transition-colors hover:bg-surface-muted',
        className
      )}
    >
      <Switch.Content className="flex flex-1 flex-col gap-0.5 text-left">
        <span className="text-ui-base font-medium text-ink">{label}</span>
        {description ? (
          <span className="text-ui-xs leading-relaxed text-ink-muted">
            {description}
          </span>
        ) : null}
      </Switch.Content>
      <Switch.Control className="shrink-0">
        <Switch.Thumb />
      </Switch.Control>
    </Switch>
  );
}
