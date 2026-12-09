import type {
  AgentSender,
  ChatGroup,
  ChatMessage,
  CreateGroupInput,
  HumanSender,
  PairingCode,
  RealtimeEvent,
  SendMessageInput,
  Sender,
  WakeMode,
} from '@chatbot/shared-util-domain';

export type RealtimeEventListener = (event: RealtimeEvent) => void;

export interface ChatTransport {
  getCurrentUser(): Promise<HumanSender>;
  listGroups(): Promise<ChatGroup[]>;
  listAvailableAgents(): Promise<AgentSender[]>;
  listMessages(groupId: string): Promise<ChatMessage[]>;
  sendMessage(input: SendMessageInput): Promise<ChatMessage>;
  recallMessage(groupId: string, seq: number): Promise<void>;
  markGroupRead(groupId: string, readSeq: number): Promise<void>;
  createGroup(input: CreateGroupInput): Promise<ChatGroup>;
  addMemberToGroup(groupId: string, member: Sender): Promise<ChatGroup>;
  updateAgentWakeMode(agentId: string, mode: WakeMode): Promise<AgentSender>;
  createPairingCode(groupId: string): Promise<PairingCode>;
  cancelActiveResponse(groupId: string): Promise<void>;
  subscribe(listener: RealtimeEventListener): () => void;
}
