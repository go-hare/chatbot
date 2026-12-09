import { useEffect, useState, type FormEvent } from 'react';
import type { ChatGroup, GroupSettingsPatch } from '@chatbot/shared-util-domain';
import { Modal } from '@chatbot/shared-ui';

export interface EditGroupModalProps {
  readonly isOpen: boolean;
  readonly group: ChatGroup;
  readonly onClose: () => void;
  readonly onSave: (patch: GroupSettingsPatch) => void;
}

export function EditGroupModal({
  isOpen,
  group,
  onClose,
  onSave,
}: EditGroupModalProps) {
  const [draftName, setDraftName] = useState(group.name);
  const [draftTopic, setDraftTopic] = useState(group.topic);
  const [draftRules, setDraftRules] = useState(group.rules ?? '');

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setDraftName(group.name);
    setDraftTopic(group.topic);
    setDraftRules(group.rules ?? '');
  }, [isOpen, group.id, group.name, group.topic, group.rules]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!draftName.trim()) {
      return;
    }
    onSave({
      name: draftName.trim(),
      topic: draftTopic.trim(),
      rules: draftRules.trim(),
    });
    onClose();
  };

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
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(460px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-4 right-4 z-10"
          />
          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            <form onSubmit={handleSubmit} className="space-y-4 px-6 py-6">
              <div className="px-8 text-center">
                <Modal.Heading className="text-[20px] font-bold tracking-[-0.015em] text-ink">
                  编辑群资料
                </Modal.Heading>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="edit-group-name"
                  className="block text-ui font-semibold text-ink"
                >
                  群名称
                </label>
                <input
                  id="edit-group-name"
                  type="text"
                  required
                  value={draftName}
                  onChange={(event) => setDraftName(event.target.value)}
                  className="ui-input w-full px-3.5 py-2.5 text-ui-base focus:ring-2 focus:ring-line-ink/15"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="edit-group-topic"
                  className="block text-ui font-semibold text-ink"
                >
                  群议题
                </label>
                <textarea
                  id="edit-group-topic"
                  rows={3}
                  value={draftTopic}
                  onChange={(event) => setDraftTopic(event.target.value)}
                  placeholder="描述群聊讨论的主题或目标"
                  className="ui-input w-full resize-none px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle focus:ring-2 focus:ring-line-ink/15"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="edit-group-rules"
                  className="block text-ui font-semibold text-ink"
                >
                  群规（选填）
                </label>
                <textarea
                  id="edit-group-rules"
                  rows={3}
                  value={draftRules}
                  onChange={(event) => setDraftRules(event.target.value)}
                  placeholder="可选：填写群内协作约定或回复规范"
                  className="ui-input w-full resize-none px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle focus:ring-2 focus:ring-line-ink/15"
                />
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
                  type="submit"
                  disabled={!draftName.trim()}
                  className="ui-btn-primary h-[46px] flex-1 cursor-pointer rounded-full text-[14.5px] font-semibold disabled:opacity-50"
                >
                  保存
                </button>
              </div>
            </form>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
