import { createContext, useContext } from 'react';
import type {
  AgentSender,
  ChatMessage,
  GroupCollabConfig,
  HumanSender,
  Sender,
} from '@chatbot/shared-util-domain';

export interface OptionSelectionSubmitPayload {
  readonly message: ChatMessage;
  readonly toolCallId: string;
  readonly formattedText: string;
}

export interface ChatMessageActionsProps {
  readonly currentUser?: HumanSender | null;
  readonly viewingAgent?: AgentSender | null;
  readonly members?: readonly Sender[];
  readonly groupCollab?: GroupCollabConfig;
  readonly groupWorkdir?: string;
  readonly autoExpandLongMessages?: boolean;
  readonly onReply?: (message: ChatMessage) => void;
  readonly onRecall?: (message: ChatMessage) => void;
  readonly onToggleReaction?: (messageId: string, emoji: string) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onSubmitOptionSelection?: (
    payload: OptionSelectionSubmitPayload
  ) => Promise<void>;
  readonly findReplyMessageForSeq?: (seq: number) => ChatMessage | undefined;
}

const ChatMessageContext = createContext<ChatMessageActionsProps | null>(null);

export const ChatMessageContextProvider = ChatMessageContext.Provider;

export function useChatMessageContext(): ChatMessageActionsProps | null {
  return useContext(ChatMessageContext);
}
