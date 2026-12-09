import { createContext, useContext } from 'react';
import type {
  AgentSender,
  ChatMessage,
  GroupCollabConfig,
  HumanSender,
  Sender,
} from '@chatbot/shared-util-domain';

export interface ChatMessageActionsProps {
  readonly currentUser?: HumanSender | null;
  readonly viewingAgent?: AgentSender | null;
  readonly members?: readonly Sender[];
  readonly groupCollab?: GroupCollabConfig;
  readonly autoExpandLongMessages?: boolean;
  readonly onReply?: (message: ChatMessage) => void;
  readonly onRecall?: (message: ChatMessage) => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

const ChatMessageContext = createContext<ChatMessageActionsProps | null>(null);

export const ChatMessageContextProvider = ChatMessageContext.Provider;

export function useChatMessageContext(): ChatMessageActionsProps | null {
  return useContext(ChatMessageContext);
}
