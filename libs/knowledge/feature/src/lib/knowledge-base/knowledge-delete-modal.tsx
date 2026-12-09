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
            className="cursor-pointer rounded-full bg-[#f3f4f6] px-4 py-1.5 text-[13.5px] font-medium text-[#141414] transition-colors hover:bg-[#e9ebef]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirmDelete}
            className="cursor-pointer rounded-full bg-[#d92d20] px-4 py-1.5 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#b42318]"
          >
            删除
          </button>
        </>
      }
    >
      <p className="text-[14px] leading-relaxed text-[#5f5f64]">
        确定删除「
        <span className="font-semibold text-[#141414]">{file?.name}</span>
        」吗？删除后群里的 Agent 将无法再读取这份资料。
      </p>
    </AppModal>
  );
}
