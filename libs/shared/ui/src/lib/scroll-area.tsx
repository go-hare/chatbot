import type { ReactNode } from 'react';
import { ScrollShadow } from '@heroui/react';
import { cn } from './cn';

export interface ScrollAreaProps {
  readonly children: ReactNode;
  readonly className?: string;
  readonly hideScrollBar?: boolean;
}

export function ScrollArea({
  children,
  className,
  hideScrollBar = false,
}: ScrollAreaProps) {
  return (
    <ScrollShadow
      hideScrollBar={hideScrollBar}
      size={28}
      className={cn('overflow-y-auto', className)}
    >
      {children}
    </ScrollShadow>
  );
}
