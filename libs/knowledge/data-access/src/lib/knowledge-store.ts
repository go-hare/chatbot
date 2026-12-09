import { create } from 'zustand';
import { domainEventBus } from '@chatbot/shared-data-access-api';
import {
  KNOWLEDGE_GROUP_QUOTA_BYTES,
  KNOWLEDGE_MAX_FILE_BYTES,
  type HumanSender,
  type KnowledgeFile,
  type Sender,
} from '@chatbot/shared-util-domain';

let knowledgeFileCounter = 1;

function revokeBlobUrl(url?: string): void {
  if (
    url &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

function isMatchingSelfSender(sender: Sender, selfUser: HumanSender): boolean {
  return (
    sender.kind === 'human' &&
    (sender.id === selfUser.id || Boolean(sender.isSelf))
  );
}

function mapKnowledgeFileUploaders(
  filesByGroup: Readonly<Record<string, readonly KnowledgeFile[]>>,
  updater: (sender: Sender) => Sender
): Record<string, readonly KnowledgeFile[]> {
  const next: Record<string, readonly KnowledgeFile[]> = {};
  for (const [groupId, files] of Object.entries(filesByGroup)) {
    next[groupId] = files.map((file) => {
      const updated = updater(file.uploadedBy);
      return updated === file.uploadedBy
        ? file
        : { ...file, uploadedBy: updated };
    });
  }
  return next;
}

export interface KnowledgeStoreState {
  readonly knowledgeFilesByGroup: Readonly<
    Record<string, readonly KnowledgeFile[]>
  >;
  readonly hydrateKnowledge: (
    filesByGroup: Readonly<Record<string, readonly KnowledgeFile[]>>
  ) => void;
  readonly uploadKnowledgeFiles: (
    groupId: string,
    files: FileList | readonly File[],
    uploader: Sender | null
  ) => void;
  readonly deleteKnowledgeFile: (groupId: string, fileId: string) => void;
  readonly resetKnowledgeStore: () => void;
}

export const useKnowledgeStore = create<KnowledgeStoreState>()((set) => ({
  knowledgeFilesByGroup: {},

  hydrateKnowledge(
    filesByGroup: Readonly<Record<string, readonly KnowledgeFile[]>>
  ) {
    ensureKnowledgeStoreSubscriptions();
    set({ knowledgeFilesByGroup: filesByGroup });
  },

  uploadKnowledgeFiles(
    groupId: string,
    files: FileList | readonly File[],
    uploader: Sender | null
  ) {
    const incoming = Array.from(files);
    if (incoming.length === 0 || !uploader) {
      return;
    }

    let uploadText: string | null = null;

    set((state) => {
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
          uploadedBy: uploader,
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

      uploadText =
        uploadedNames.length === 1
          ? `${uploader.name} 上传了资料 ${uploadedNames[0]}`
          : `${uploader.name} 上传了 ${uploadedNames.length} 个资料文件`;

      return {
        knowledgeFilesByGroup: {
          ...state.knowledgeFilesByGroup,
          [groupId]: [...prepended, ...nextExisting],
        },
      };
    });

    if (uploadText) {
      domainEventBus.emit({
        type: 'system.notice',
        groupId,
        text: uploadText,
        actor: uploader,
      });
    }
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

  resetKnowledgeStore() {
    set({ knowledgeFilesByGroup: {} });
  },
}));

let unsubscribeKnowledgeBus: (() => void) | null = null;

export function ensureKnowledgeStoreSubscriptions(): void {
  if (unsubscribeKnowledgeBus) {
    return;
  }
  unsubscribeKnowledgeBus = domainEventBus.subscribe((event) => {
    switch (event.type) {
      case 'group.removed': {
        useKnowledgeStore.setState((state) => {
          const existing = state.knowledgeFilesByGroup[event.groupId];
          if (!existing) {
            return state;
          }
          for (const file of existing) {
            revokeBlobUrl(file.url);
          }
          const next = { ...state.knowledgeFilesByGroup };
          delete next[event.groupId];
          return { knowledgeFilesByGroup: next };
        });
        break;
      }
      case 'user.updated': {
        useKnowledgeStore.setState((state) => ({
          knowledgeFilesByGroup: mapKnowledgeFileUploaders(
            state.knowledgeFilesByGroup,
            (sender) =>
              isMatchingSelfSender(sender, event.user) ? event.user : sender
          ),
        }));
        break;
      }
      case 'agent.updated': {
        useKnowledgeStore.setState((state) => ({
          knowledgeFilesByGroup: mapKnowledgeFileUploaders(
            state.knowledgeFilesByGroup,
            (sender) =>
              sender.kind === 'agent' && sender.id === event.agent.id
                ? event.agent
                : sender
          ),
        }));
        break;
      }
      default:
        break;
    }
  });
}

domainEventBus.onReset(() => {
  unsubscribeKnowledgeBus = null;
});

ensureKnowledgeStoreSubscriptions();

export function resetKnowledgeStore(): void {
  useKnowledgeStore.getState().resetKnowledgeStore();
}
