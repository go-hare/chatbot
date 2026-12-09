import { create } from 'zustand';
import {
  MockChatTransport,
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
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
  readonly uploadErrorByGroup: Readonly<Record<string, string | null>>;
  readonly hydrateKnowledge: (
    filesByGroup: Readonly<Record<string, readonly KnowledgeFile[]>>
  ) => void;
  readonly loadGroupKnowledge: (groupId: string) => Promise<void>;
  readonly uploadKnowledgeFiles: (
    groupId: string,
    files: FileList | readonly File[],
    uploader: Sender | null
  ) => Promise<void>;
  readonly deleteKnowledgeFile: (
    groupId: string,
    fileId: string
  ) => Promise<void>;
  readonly clearUploadError: (groupId: string) => void;
  readonly resetKnowledgeStore: () => void;
}

export const useKnowledgeStore = create<KnowledgeStoreState>()((set, get) => ({
  knowledgeFilesByGroup: {},
  uploadErrorByGroup: {},

  hydrateKnowledge(
    filesByGroup: Readonly<Record<string, readonly KnowledgeFile[]>>
  ) {
    ensureKnowledgeStoreSubscriptions();
    set({ knowledgeFilesByGroup: filesByGroup, uploadErrorByGroup: {} });
  },

  async loadGroupKnowledge(groupId: string) {
    if (get().knowledgeFilesByGroup[groupId] !== undefined) {
      return;
    }
    try {
      const files = await getChatTransport().listKnowledgeFiles(groupId);
      set((state) => ({
        knowledgeFilesByGroup: {
          ...state.knowledgeFilesByGroup,
          [groupId]: files,
        },
      }));
    } catch {
      // Keep existing state on transient fetch failure.
    }
  },

  async uploadKnowledgeFiles(
    groupId: string,
    files: FileList | readonly File[],
    uploader: Sender | null
  ) {
    const incoming = Array.from(files);
    if (incoming.length === 0 || !uploader) {
      return;
    }

    const currentExisting = get().knowledgeFilesByGroup[groupId] ?? [];
    const projectedExisting = [...currentExisting];
    const eligibleFiles: File[] = [];

    for (const file of incoming) {
      if (file.size > KNOWLEDGE_MAX_FILE_BYTES) {
        continue;
      }

      const existingIndex = projectedExisting.findIndex(
        (item) => item.name === file.name
      );
      const replacedBytes =
        existingIndex >= 0 ? projectedExisting[existingIndex].bytes : 0;
      const currentTotalBytes = projectedExisting.reduce(
        (sum, item) => sum + item.bytes,
        0
      );

      if (
        currentTotalBytes - replacedBytes + file.size >
        KNOWLEDGE_GROUP_QUOTA_BYTES
      ) {
        continue;
      }

      if (existingIndex >= 0) {
        projectedExisting[existingIndex] = {
          ...projectedExisting[existingIndex],
          bytes: file.size,
        };
      } else {
        projectedExisting.push({
          id: `pending-${file.name}`,
          groupId,
          name: file.name,
          bytes: file.size,
          mimeType: file.type || 'application/octet-stream',
          uploadedBy: uploader,
          uploadedAt: '',
        });
      }
      eligibleFiles.push(file);
    }

    if (eligibleFiles.length === 0) {
      return;
    }

    set((state) => ({
      uploadErrorByGroup: {
        ...state.uploadErrorByGroup,
        [groupId]: null,
      },
    }));

    const transport = getChatTransport();
    const isMockMode = transport instanceof MockChatTransport;
    const uploadedEntries: KnowledgeFile[] = [];
    let lastErrorMessage: string | null = null;

    for (const file of eligibleFiles) {
      try {
        const uploaded = await transport.uploadFile(file);
        const saved = await transport.addKnowledgeFile(groupId, {
          name: uploaded.name || file.name,
          bytes: uploaded.size,
          mimeType:
            uploaded.mimeType || file.type || 'application/octet-stream',
          url: uploaded.url,
        });
        uploadedEntries.push({
          ...saved,
          uploadedBy: saved.uploadedBy ?? uploader,
          url: saved.url || uploaded.url,
        });
      } catch (error: unknown) {
        if (isMockMode) {
          uploadedEntries.push({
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
          });
        } else {
          const detail =
            error instanceof Error && error.message
              ? `：${error.message}`
              : '，请稍后重试。';
          lastErrorMessage = `上传资料「${file.name}」失败${detail}`;
        }
      }
    }

    if (lastErrorMessage) {
      set((state) => ({
        uploadErrorByGroup: {
          ...state.uploadErrorByGroup,
          [groupId]: lastErrorMessage,
        },
      }));
    }

    if (uploadedEntries.length === 0) {
      return;
    }

    const uploadedNames: string[] = [];

    set((state) => {
      const nextExisting = [...(state.knowledgeFilesByGroup[groupId] ?? [])];
      const prepended: KnowledgeFile[] = [];

      for (const entry of uploadedEntries) {
        const existingIndex = nextExisting.findIndex(
          (item) => item.name === entry.name
        );
        const prependedIndex = prepended.findIndex(
          (item) => item.name === entry.name
        );

        if (prependedIndex >= 0) {
          revokeBlobUrl(prepended[prependedIndex].url);
          prepended[prependedIndex] = entry;
        } else if (existingIndex >= 0) {
          revokeBlobUrl(nextExisting[existingIndex].url);
          nextExisting[existingIndex] = entry;
        } else {
          prepended.push(entry);
        }
        uploadedNames.push(entry.name);
      }

      return {
        knowledgeFilesByGroup: {
          ...state.knowledgeFilesByGroup,
          [groupId]: [...prepended, ...nextExisting],
        },
      };
    });

    const uploadText =
      uploadedNames.length === 1
        ? `${uploader.name} 上传了资料 ${uploadedNames[0]}`
        : `${uploader.name} 上传了 ${uploadedNames.length} 个资料文件`;

    domainEventBus.emit({
      type: 'system.notice',
      groupId,
      text: uploadText,
      actor: uploader,
    });
  },

  async deleteKnowledgeFile(groupId: string, fileId: string) {
    const current = get().knowledgeFilesByGroup[groupId] ?? [];
    const target = current.find((item) => item.id === fileId);
    if (!target) {
      return;
    }

    await getChatTransport().deleteKnowledgeFile(groupId, fileId);

    set((state) => {
      const latest = state.knowledgeFilesByGroup[groupId] ?? [];
      const removed = latest.find((item) => item.id === fileId);
      if (!removed) {
        return state;
      }
      revokeBlobUrl(removed.url);
      return {
        knowledgeFilesByGroup: {
          ...state.knowledgeFilesByGroup,
          [groupId]: latest.filter((item) => item.id !== fileId),
        },
      };
    });
  },

  clearUploadError(groupId: string) {
    set((state) => ({
      uploadErrorByGroup: {
        ...state.uploadErrorByGroup,
        [groupId]: null,
      },
    }));
  },

  resetKnowledgeStore() {
    set({ knowledgeFilesByGroup: {}, uploadErrorByGroup: {} });
  },
}));

let unsubscribeKnowledgeBus: (() => void) | null = null;

export function ensureKnowledgeStoreSubscriptions(): void {
  if (unsubscribeKnowledgeBus) {
    return;
  }
  unsubscribeKnowledgeBus = domainEventBus.subscribe((event) => {
    switch (event.type) {
      case 'group.selected': {
        if (
          useKnowledgeStore.getState().knowledgeFilesByGroup[event.groupId] ===
          undefined
        ) {
          void useKnowledgeStore.getState().loadGroupKnowledge(event.groupId);
        }
        break;
      }
      case 'group.removed': {
        useKnowledgeStore.setState((state) => {
          const existing = state.knowledgeFilesByGroup[event.groupId];
          const nextErrors = { ...state.uploadErrorByGroup };
          delete nextErrors[event.groupId];
          if (!existing) {
            return { uploadErrorByGroup: nextErrors };
          }
          for (const file of existing) {
            revokeBlobUrl(file.url);
          }
          const next = { ...state.knowledgeFilesByGroup };
          delete next[event.groupId];
          return {
            knowledgeFilesByGroup: next,
            uploadErrorByGroup: nextErrors,
          };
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
