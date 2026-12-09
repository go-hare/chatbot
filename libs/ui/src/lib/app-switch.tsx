import { Switch, cn } from '@heroui/react';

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
        'flex w-full items-center justify-between gap-4 rounded-2xl border border-[#0000000f] bg-[#f5f5f7]/70 px-4 py-3.5 transition-colors hover:bg-[#f5f5f7]',
        className
      )}
    >
      <Switch.Content className="flex flex-1 flex-col gap-0.5 text-left">
        <span className="text-[14px] font-medium text-[#000000db]">{label}</span>
        {description ? (
          <span className="text-[12px] leading-relaxed text-[#00000075]">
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
