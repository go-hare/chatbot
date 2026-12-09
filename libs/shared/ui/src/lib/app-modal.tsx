import type { ReactNode } from 'react';
import { Modal, cn } from '@heroui/react';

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
      className="bg-black/20 backdrop-blur-md transition-opacity duration-200"
    >
      <Modal.Container
        size={size}
        placement="center"
        scroll="inside"
        className="p-4"
      >
        <Modal.Dialog
          className={cn(
            'flex max-h-[min(100%,calc(100dvh-32px))] flex-col overflow-hidden rounded-[26px] border border-[#00000012] bg-white/92 p-0 shadow-[0_24px_64px_-16px_rgba(0,0,0,0.18)] backdrop-blur-xl',
            className
          )}
        >
          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-4 right-4 z-10 rounded-full text-black/50 transition-colors hover:bg-black/[0.05] hover:text-black"
          />
          <Modal.Header className="shrink-0 border-b border-[#00000010] px-6 pt-6 pb-4">
            <Modal.Heading className="text-[17px] font-medium tracking-[-0.015em] text-[#000000db]">
              {title}
            </Modal.Heading>
            {description ? (
              <p className="mt-1 text-[13px] leading-relaxed text-[#00000078]">
                {description}
              </p>
            ) : null}
          </Modal.Header>
          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5 text-[#000000db]">
            {children}
          </Modal.Body>
          {footer ? (
            <Modal.Footer className="flex shrink-0 items-center justify-end gap-2.5 border-t border-[#00000010] px-6 py-4">
              {footer}
            </Modal.Footer>
          ) : null}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
