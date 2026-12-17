import type {
  AgentSender,
  ChatGroup,
  ChatMessage,
  HumanSender,
  Sender,
  TeamIssue,
} from '@chatbot/shared-util-domain';
import type { ChatTransport } from './chat-transport';
import { MockChatTransport } from './mock-chat-transport';

export type DomainEvent =
  | {
      readonly type: 'system.notice';
      readonly groupId: string;
      readonly text: string;
      readonly actor?: Sender | null;
      readonly message?: ChatMessage;
    }
  | {
      readonly type: 'agent.updated';
      readonly agent: AgentSender;
    }
  | {
      readonly type: 'user.updated';
      readonly user: HumanSender;
    }
  | {
      readonly type: 'group.joined';
      readonly group: ChatGroup;
      readonly messages: readonly ChatMessage[];
      readonly select?: boolean;
    }
  | {
      readonly type: 'group.activity';
      readonly groupId: string;
      readonly preview: string;
      readonly updatedAt: string;
      readonly seq?: number;
      readonly incrementUnread?: boolean;
      readonly markRead?: boolean;
      readonly completed?: boolean;
    }
  | {
      readonly type: 'group.selected';
      readonly groupId: string;
      readonly prevReadSeq: number;
      readonly unreadCount: number;
      readonly lastSeq: number;
    }
  | {
      readonly type: 'group.thinking';
      readonly groupId: string;
      readonly agentId: string;
      readonly thinking: boolean;
    }
  | {
      readonly type: 'group.removed';
      readonly groupId: string;
    }
  | {
      readonly type: 'group.created';
      readonly group: ChatGroup;
      readonly initialMessages?: readonly ChatMessage[];
    }
  | {
      readonly type: 'message.read-sync';
      readonly groupId: string;
      readonly readSeq: number;
    }
  | {
      readonly type: 'workspace.switched';
      readonly workspaceId: string;
    }
  | {
      readonly type: 'issue.group-created';
      readonly issue: TeamIssue;
      readonly group: ChatGroup;
      readonly openingMessage: ChatMessage;
    }
  | {
      readonly type: 'issue.updated';
      readonly issue: TeamIssue;
    };

export type DomainEventListener = (event: DomainEvent) => void;

let activeTransport: ChatTransport = new MockChatTransport();

export function getChatTransport(): ChatTransport {
  return activeTransport;
}

export function setChatTransport(transport: ChatTransport): void {
  activeTransport = transport;
}

const listeners = new Set<DomainEventListener>();
const resetHooks = new Set<() => void>();

export const domainEventBus = {
  emit(event: DomainEvent): void {
    for (const listener of [...listeners]) {
      listener(event);
    }
  },
  subscribe(listener: DomainEventListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  onReset(hook: () => void): () => void {
    resetHooks.add(hook);
    return () => {
      resetHooks.delete(hook);
    };
  },
};

export function resetDomainEventBus(): void {
  listeners.clear();
  for (const hook of [...resetHooks]) {
    hook();
  }
}
