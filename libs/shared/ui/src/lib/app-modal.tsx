import type { ReactNode } from 'react';
import { Modal } from '@heroui/react';
import { cn } from './cn';

export interface AppModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly title: string;
  readonly description?: string;
  readonly size?: 'sm' | 'md' | 'lg';
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  readonly className?: string;
}

export function AppModal({
  isOpen,
  onOpenChange,
  title,
  description,
  size = 'md',
  children,
  footer,
  className,
}: AppModalProps) {
  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container
        size={size}
        placement="center"
        scroll="inside"
        className="p-4"
      >
        <Modal.Dialog
          className={cn(
            'ui-modal-dialog flex max-h-[min(100%,calc(100dvh-32px))] flex-col overflow-hidden p-0 backdrop-blur-xl',
            className
          )}
        >
          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-4 right-4 z-10 rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
          />
          <Modal.Header className="shrink-0 border-b border-line px-6 pt-6 pb-4">
            <Modal.Heading className="text-[17px] font-medium tracking-[-0.015em] text-ink">
              {title}
            </Modal.Heading>
            {description ? (
              <p className="mt-1 text-ui leading-relaxed text-ink-muted">
                {description}
              </p>
            ) : null}
          </Modal.Header>
          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5 text-ink">
            {children}
          </Modal.Body>
          {footer ? (
            <Modal.Footer className="flex shrink-0 items-center justify-end gap-2.5 border-t border-line px-6 py-4">
              {footer}
            </Modal.Footer>
          ) : null}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
