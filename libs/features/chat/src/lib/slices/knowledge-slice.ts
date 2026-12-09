import {
  KNOWLEDGE_GROUP_QUOTA_BYTES,
  KNOWLEDGE_MAX_FILE_BYTES,
  type KnowledgeFile,
} from '@chatbot/shared-domain';
import { appendSystemMessage } from './message-slice';
import { revokeBlobUrl } from './store-helpers';
import type { ChatStoreSlice, KnowledgeSlice } from './store-types';

let knowledgeFileCounter = 1;

export const createKnowledgeSlice: ChatStoreSlice<KnowledgeSlice> = (set) => ({
  knowledgeFilesByGroup: {},

  uploadKnowledgeFiles(groupId: string, files: FileList | readonly File[]) {
    const incoming = Array.from(files);
    if (incoming.length === 0) {
      return;
    }

    set((state) => {
      if (!state.currentUser) {
        return state;
      }

      const nextExisting = [...(state.knowledgeFilesByGroup[groupId] ?? [])];
      const prepended: KnowledgeFile[] = [];
      const uploadedNames: string[] = [];
      let changed = false;

      for (const file of incoming) {
        if (file.size > KNOWLEDGE_MAX_FILE_BYTES) {
          continue;
        }

        const existingIndex = nextExisting.findIndex(
          (item) => item.name === file.name
        );
        const prependedIndex = prepended.findIndex(
          (item) => item.name === file.name
        );
        const replacedBytes =
          prependedIndex >= 0
            ? prepended[prependedIndex].bytes
            : existingIndex >= 0
              ? nextExisting[existingIndex].bytes
              : 0;

        const currentTotalBytes =
          nextExisting.reduce((sum, item) => sum + item.bytes, 0) +
          prepended.reduce((sum, item) => sum + item.bytes, 0);

        if (
          currentTotalBytes - replacedBytes + file.size >
          KNOWLEDGE_GROUP_QUOTA_BYTES
        ) {
          continue;
        }

        const entry: KnowledgeFile = {
          id: `kb-local-${++knowledgeFileCounter}-${Date.now()}`,
          groupId,
          name: file.name,
          bytes: file.size,
          mimeType: file.type || 'application/octet-stream',
          uploadedBy: state.currentUser,
          uploadedAt: new Date().toISOString(),
          url:
            typeof URL !== 'undefined' &&
            typeof URL.createObjectURL === 'function'
              ? URL.createObjectURL(file)
              : undefined,
        };

        if (prependedIndex >= 0) {
          revokeBlobUrl(prepended[prependedIndex].url);
          prepended[prependedIndex] = entry;
        } else if (existingIndex >= 0) {
          revokeBlobUrl(nextExisting[existingIndex].url);
          nextExisting[existingIndex] = entry;
        } else {
          prepended.push(entry);
        }
        uploadedNames.push(file.name);
        changed = true;
      }

      if (!changed) {
        return state;
      }

      const uploadText =
        uploadedNames.length === 1
          ? `${state.currentUser.name} 上传了资料 ${uploadedNames[0]}`
          : `${state.currentUser.name} 上传了 ${uploadedNames.length} 个资料文件`;

      return {
        knowledgeFilesByGroup: {
          ...state.knowledgeFilesByGroup,
          [groupId]: [...prepended, ...nextExisting],
        },
        messagesByGroup: appendSystemMessage(
          state.messagesByGroup,
          groupId,
          uploadText,
          state.currentUser
        ),
      };
    });
  },

  deleteKnowledgeFile(groupId: string, fileId: string) {
    set((state) => {
      const current = state.knowledgeFilesByGroup[groupId] ?? [];
      const target = current.find((item) => item.id === fileId);
      if (!target) {
        return state;
      }
      revokeBlobUrl(target.url);
      return {
        knowledgeFilesByGroup: {
          ...state.knowledgeFilesByGroup,
          [groupId]: current.filter((item) => item.id !== fileId),
        },
      };
    });
  },
});
