import type { ReactNode } from 'react';
import { Tooltip, cn } from '@heroui/react';

export interface AppTooltipProps {
  readonly label: string;
  readonly children: ReactNode;
  readonly delay?: number;
  readonly className?: string;
}

export function AppTooltip({
  label,
  children,
  delay = 280,
  className,
}: AppTooltipProps) {
  return (
    <Tooltip delay={delay}>
      <Tooltip.Trigger className="inline-flex">{children}</Tooltip.Trigger>
      <Tooltip.Content
        className={cn(
          'rounded-xl bg-[#1d1d1f] px-2.5 py-1.5 text-[12px] font-normal text-white shadow-lg',
          className
        )}
      >
        {label}
      </Tooltip.Content>
    </Tooltip>
  );
}
