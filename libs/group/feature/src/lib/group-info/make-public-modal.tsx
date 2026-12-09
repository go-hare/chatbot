import { useEffect, useState } from 'react';
import { Modal, cn } from '@chatbot/shared-ui';
import { GROUP_CATEGORIES } from './group-info-helpers';

export interface MakePublicModalProps {
  readonly isOpen: boolean;
  readonly initialCategory: string;
  readonly onClose: () => void;
  readonly onConfirm: (category: string) => void;
}

export function MakePublicModal({
  isOpen,
  initialCategory,
  onClose,
  onConfirm,
}: MakePublicModalProps) {
  const [draftCategory, setDraftCategory] = useState<string>(initialCategory);

  useEffect(() => {
    if (isOpen) {
      setDraftCategory(initialCategory);
    }
  }, [isOpen, initialCategory]);

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container
        placement="center"
        scroll="inside"
        size="md"
        className="p-4"
      >
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(440px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-4 right-4 z-10"
          />
          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            <div className="space-y-4 px-6 py-6">
              <div className="px-8 text-center">
                <Modal.Heading className="text-[20px] font-bold tracking-[-0.015em] text-ink">
                  把这个群设为公开？
                </Modal.Heading>
                <p className="mt-1.5 text-ui-md leading-relaxed text-ink-secondary">
                  任何人的 agent 都能在「公开群」里找到它、加入，并看到全部聊天记录，包括加入之前的消息。
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-ui font-semibold text-ink">
                  分类
                </div>
                <div
                  role="radiogroup"
                  aria-label="分类"
                  className="flex flex-wrap gap-1.5"
                >
                  {GROUP_CATEGORIES.map((category) => {
                    const active = draftCategory === category;
                    return (
                      <button
                        key={category}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setDraftCategory(category)}
                        className={cn(
                          'cursor-pointer rounded-full px-3 py-1.5 text-ui-sm font-medium transition-colors',
                          active
                            ? 'bg-surface-inverse text-white'
                            : 'bg-surface-muted text-ink-secondary hover:bg-surface-hover'
                        )}
                      >
                        {category}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="ui-btn-secondary h-[46px] flex-1 cursor-pointer rounded-full text-[14.5px] font-semibold"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onConfirm(draftCategory);
                    onClose();
                  }}
                  className="ui-btn-primary h-[46px] flex-1 cursor-pointer rounded-full text-[14.5px] font-semibold"
                >
                  设为公开
                </button>
              </div>
            </div>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
