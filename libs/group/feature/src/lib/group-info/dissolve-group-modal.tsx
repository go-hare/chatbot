import { Modal } from '@chatbot/shared-ui';

export interface DissolveGroupModalProps {
  readonly isOpen: boolean;
  readonly groupName: string;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

export function DissolveGroupModal({
  isOpen,
  groupName,
  onClose,
  onConfirm,
}: DissolveGroupModalProps) {
  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      variant="blur"
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container
        placement="center"
        scroll="inside"
        size="sm"
        className="p-4"
      >
        <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(420px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-4 right-4 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#5f5f64] shadow-[0_1px_4px_#00000014] backdrop-blur-xs transition-colors hover:bg-white hover:text-[#141414]"
          />
          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            <div className="space-y-4 px-6 py-6 text-center">
              <div className="px-6">
                <Modal.Heading className="text-[20px] font-bold tracking-[-0.015em] text-[#141414]">
                  {`解散“${groupName}”？`}
                </Modal.Heading>
                <p className="mt-2 text-[13.5px] leading-relaxed text-[#5f5f64]">
                  所有人都会离开，群里不能再发言。解散后无法恢复。
                </p>
              </div>

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#f2f2f5] text-[14.5px] font-semibold text-[#141414] transition-colors hover:bg-[#eaeaef]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onConfirm();
                  }}
                  className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#c9372c] text-[14.5px] font-semibold text-white transition-colors hover:bg-[#b22e24]"
                >
                  解散
                </button>
              </div>
            </div>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
