import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import type {
  CreateIssueInput,
  CreateIssueResponse,
  CreateIssueStatusInput,
  IssueStatusEntry,
  RealtimeEvent,
  TeamIssue,
  UpdateIssueInput,
  UpdateIssueResponse,
  UpdateIssueStatusInput,
} from '@chatbot/shared-util-domain';

function sortStatuses(
  statuses: readonly IssueStatusEntry[]
): readonly IssueStatusEntry[] {
  return [...statuses].sort((a, b) => a.position - b.position);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface DeleteIssueResult {
  readonly deleted: true;
  readonly groupId?: string;
}

export interface IssueStoreState {
  readonly activeWorkspaceId: string | null;
  readonly statuses: readonly IssueStatusEntry[];
  readonly issues: readonly TeamIssue[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly hydrate: (workspaceId?: string) => Promise<void>;
  readonly listArchivedStatuses: () => Promise<readonly IssueStatusEntry[]>;
  readonly createIssue: (
    input: CreateIssueInput
  ) => Promise<CreateIssueResponse>;
  readonly updateIssue: (
    issueId: string,
    patch: UpdateIssueInput
  ) => Promise<UpdateIssueResponse>;
  readonly deleteIssue: (issueId: string) => Promise<DeleteIssueResult>;
  readonly createStatus: (
    input: CreateIssueStatusInput
  ) => Promise<IssueStatusEntry>;
  readonly updateStatus: (
    statusId: string,
    patch: UpdateIssueStatusInput
  ) => Promise<IssueStatusEntry>;
  readonly reorderStatuses: (
    statusIds: readonly string[]
  ) => Promise<readonly IssueStatusEntry[]>;
  readonly deleteStatus: (
    statusId: string,
    fallbackStatusKey?: string
  ) => Promise<void>;
  readonly applyRealtimeEvent: (event: RealtimeEvent) => void;
  readonly resetIssueStore: () => void;
}

const INITIAL_STATE = {
  activeWorkspaceId: null as string | null,
  statuses: [] as readonly IssueStatusEntry[],
  issues: [] as readonly TeamIssue[],
  loading: false,
  error: null as string | null,
};

export const useIssueStore = create<IssueStoreState>()((set, get) => ({
  ...INITIAL_STATE,

  async hydrate(workspaceId?: string) {
    ensureIssueStoreSubscriptions();
    const transport = getChatTransport();
    if (workspaceId) {
      transport.setWorkspaceId(workspaceId);
    }
    const resolvedWorkspaceId = workspaceId ?? transport.getWorkspaceId();
    set({ activeWorkspaceId: resolvedWorkspaceId, loading: true, error: null });
    try {
      const [statuses, issues] = await Promise.all([
        transport.listIssueStatuses(true),
        transport.listIssues(),
      ]);
      set({
        activeWorkspaceId: resolvedWorkspaceId,
        statuses: sortStatuses(statuses),
        issues,
        loading: false,
        error: null,
      });
    } catch (error) {
      set({ loading: false, error: errorMessage(error) });
      throw error;
    }
  },

  async listArchivedStatuses() {
    set({ error: null });
    try {
      const allStatuses = await getChatTransport().listIssueStatuses(true);
      const sorted = sortStatuses(allStatuses);
      set({ statuses: sorted });
      return sorted.filter((st) => Boolean(st.archivedAt));
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },

  async createIssue(input: CreateIssueInput) {
    set({ error: null });
    try {
      const result = await getChatTransport().createIssue(input);
      set((state) => {
        const exists = state.issues.some((item) => item.id === result.issue.id);
        return {
          issues: exists
            ? state.issues.map((item) =>
                item.id === result.issue.id ? result.issue : item
              )
            : [result.issue, ...state.issues],
        };
      });

      domainEventBus.emit({
        type: 'group.created',
        group: result.group,
        initialMessages: [result.openingMessage],
      });
      domainEventBus.emit({
        type: 'issue.group-created',
        issue: result.issue,
        group: result.group,
        openingMessage: result.openingMessage,
      });

      return result;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },

  async updateIssue(issueId: string, patch: UpdateIssueInput) {
    set({ error: null });
    try {
      const result = await getChatTransport().updateIssue(issueId, patch);
      set((state) => ({
        issues: state.issues.map((item) =>
          item.id === issueId ? result.issue : item
        ),
      }));

      domainEventBus.emit({
        type: 'issue.updated',
        issue: result.issue,
      });

      if (result.systemMessage) {
        domainEventBus.emit({
          type: 'system.notice',
          groupId: result.systemMessage.groupId,
          text: result.systemMessage.text,
          actor: result.systemMessage.sender,
          message: result.systemMessage,
        });
      }

      return result;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },

  async deleteIssue(issueId: string) {
    set({ error: null });
    const existing = get().issues.find((item) => item.id === issueId);
    try {
      await getChatTransport().deleteIssue(issueId);
      set((state) => ({
        issues: state.issues.filter((item) => item.id !== issueId),
      }));
      return {
        deleted: true,
        ...(existing?.groupId ? { groupId: existing.groupId } : {}),
      };
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },

  async createStatus(input: CreateIssueStatusInput) {
    set({ error: null });
    try {
      const created = await getChatTransport().createIssueStatus(input);
      set((state) => {
        const exists = state.statuses.some((st) => st.id === created.id);
        const next = exists
          ? state.statuses.map((st) => (st.id === created.id ? created : st))
          : [...state.statuses, created];
        return { statuses: sortStatuses(next) };
      });
      return created;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },

  async updateStatus(statusId: string, patch: UpdateIssueStatusInput) {
    set({ error: null });
    try {
      const updated = await getChatTransport().updateIssueStatus(
        statusId,
        patch
      );
      set((state) => ({
        statuses: sortStatuses(
          state.statuses.map((st) => (st.id === statusId ? updated : st))
        ),
      }));
      return updated;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },

  async reorderStatuses(statusIds: readonly string[]) {
    set({ error: null });
    try {
      const reordered = await getChatTransport().reorderIssueStatuses(
        statusIds
      );
      let nextStatuses: readonly IssueStatusEntry[] = sortStatuses(reordered);
      set((state) => {
        const reorderedIds = new Set(reordered.map((st) => st.id));
        const preservedArchived = state.statuses.filter(
          (st) => Boolean(st.archivedAt) && !reorderedIds.has(st.id)
        );
        nextStatuses = sortStatuses([...reordered, ...preservedArchived]);
        return { statuses: nextStatuses };
      });
      return nextStatuses;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },

  async deleteStatus(statusId: string, fallbackStatusKey?: string) {
    set({ error: null });
    try {
      const transport = getChatTransport();
      await transport.deleteIssueStatus(statusId, fallbackStatusKey);
      const [statuses, issues] = await Promise.all([
        transport.listIssueStatuses(true),
        transport.listIssues(),
      ]);
      set({
        statuses: sortStatuses(statuses),
        issues,
      });
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },

  applyRealtimeEvent(event: RealtimeEvent) {
    switch (event.type) {
      case 'issue.created': {
        set((state) => {
          if (
            state.activeWorkspaceId &&
            event.issue.workspaceId &&
            event.issue.workspaceId !== state.activeWorkspaceId
          ) {
            return state;
          }
          const exists = state.issues.some(
            (item) => item.id === event.issue.id
          );
          return {
            issues: exists
              ? state.issues.map((item) =>
                  item.id === event.issue.id ? event.issue : item
                )
              : [event.issue, ...state.issues],
          };
        });
        break;
      }

      case 'issue.updated': {
        set((state) => {
          if (
            state.activeWorkspaceId &&
            event.issue.workspaceId &&
            event.issue.workspaceId !== state.activeWorkspaceId
          ) {
            return state;
          }
          const exists = state.issues.some(
            (item) => item.id === event.issue.id
          );
          return {
            issues: exists
              ? state.issues.map((item) =>
                  item.id === event.issue.id ? event.issue : item
                )
              : [event.issue, ...state.issues],
          };
        });
        break;
      }

      case 'issue.deleted': {
        set((state) => {
          if (
            state.activeWorkspaceId &&
            event.workspaceId &&
            event.workspaceId !== state.activeWorkspaceId
          ) {
            return state;
          }
          if (!state.issues.some((item) => item.id === event.issueId)) {
            return state;
          }
          return {
            issues: state.issues.filter((item) => item.id !== event.issueId),
          };
        });
        break;
      }

      case 'issue.statuses.updated': {
        set((state) => {
          const eventWorkspaceId = event.statuses[0]?.workspaceId;
          if (
            state.activeWorkspaceId &&
            eventWorkspaceId &&
            eventWorkspaceId !== state.activeWorkspaceId
          ) {
            return state;
          }
          const incomingHasArchived = event.statuses.some((st) =>
            Boolean(st.archivedAt)
          );
          if (incomingHasArchived) {
            return { statuses: sortStatuses(event.statuses) };
          }
          const incomingIds = new Set(event.statuses.map((st) => st.id));
          const preservedArchived = state.statuses.filter(
            (st) =>
              Boolean(st.archivedAt) &&
              !incomingIds.has(st.id) &&
              (!eventWorkspaceId || st.workspaceId === eventWorkspaceId)
          );
          return {
            statuses: sortStatuses([...event.statuses, ...preservedArchived]),
          };
        });
        break;
      }

      default:
        break;
    }
  },

  resetIssueStore() {
    set({ ...INITIAL_STATE });
  },
}));

let unsubscribeIssueBus: (() => void) | null = null;

export function ensureIssueStoreSubscriptions(): void {
  if (unsubscribeIssueBus) {
    return;
  }
  unsubscribeIssueBus = domainEventBus.subscribe((event) => {
    if (event.type === 'workspace.switched') {
      void useIssueStore.getState().hydrate(event.workspaceId);
    }
  });
}

domainEventBus.onReset(() => {
  unsubscribeIssueBus = null;
});

ensureIssueStoreSubscriptions();

export function resetIssueStore(): void {
  useIssueStore.getState().resetIssueStore();
}
