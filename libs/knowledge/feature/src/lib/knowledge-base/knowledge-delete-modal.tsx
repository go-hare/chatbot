import type { KnowledgeFile } from '@chatbot/shared-util-domain';
import { AppModal } from '@chatbot/shared-ui';

export interface KnowledgeDeleteModalProps {
  readonly file: KnowledgeFile | null;
  readonly onClose: () => void;
  readonly onConfirmDelete: () => void;
}

export function KnowledgeDeleteModal({
  file,
  onClose,
  onConfirmDelete,
}: KnowledgeDeleteModalProps) {
  return (
    <AppModal
      isOpen={file !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
      title="删除文件"
      size="sm"
      className="kb-del max-w-[380px]"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="ui-btn-secondary cursor-pointer rounded-full px-4 py-1.5 text-ui-md font-medium"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirmDelete}
            className="cursor-pointer rounded-full bg-danger px-4 py-1.5 text-ui-md font-semibold text-white transition-colors hover:bg-danger/90"
          >
            删除
          </button>
        </>
      }
    >
      <p className="text-ui-base leading-relaxed text-ink-secondary">
        确定删除「
        <span className="font-semibold text-ink">{file?.name}</span>
        」吗？删除后群里的 Agent 将无法再读取这份资料。
      </p>
    </AppModal>
  );
}
