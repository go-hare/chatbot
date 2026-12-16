import type {
  AddKnowledgeFileInput,
  AgentConfigPatch,
  AgentProfilePatch,
  AgentSender,
  AgentSkillsBundle,
  AuthSessionPayload,
  CardPreview,
  ChatGroup,
  ChatMessage,
  ContactSearchResult,
  ContactsBundle,
  CreateAgentInput,
  CreatedPersonalAccessToken,
  CreateGroupInput,
  CreateIssueInput,
  CreateIssueResponse,
  CreateIssueStatusInput,
  CreateScheduledJobInput,
  CreateWorkspaceInput,
  DaemonRuntimeStatus,
  FriendRequest,
  GroupInvite,
  GroupSettingsPatch,
  HumanSender,
  InvitePreview,
  IssueStatusEntry,
  JoinGroupByInviteResult,
  JoinWorkspaceResponse,
  KnowledgeFile,
  MessageContentPart,
  MessagePartDeltaType,
  MessageReaction,
  MessageStatus,
  PersonalAccessToken,
  RealtimeEvent,
  RegisterUserInput,
  ScheduledJob,
  ScheduledJobRun,
  SendFriendRequestInput,
  SendFriendRequestResult,
  SendMessageInput,
  Sender,
  SkillEntry,
  SkillRoot,
  TeamIssue,
  UpdateIssueInput,
  UpdateIssueResponse,
  UpdateIssueStatusInput,
  UpdateScheduledJobInput,
  UpdateWorkspaceInput,
  UploadedFileResult,
  UserProfilePatch,
  UserSettings,
  UserSettingsPatch,
  WakeMode,
  Workspace,
  WorkspaceInvite,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import type {
  ChatMessagesPage,
  ChatTransport,
  ListMessagesPageOptions,
  RealtimeEventListener,
  RemoveWorkspaceMemberResult,
} from './chat-transport';
import { DEFAULT_WORKSPACE_ID } from './mock-seed';

const SSE_EVENT_SOURCE_OPEN = 1;
const SSE_EVENT_SOURCE_CLOSED = 2;
const SSE_RECONNECT_DELAYS_MS = [1000, 2000, 5000] as const;
const DEFAULT_SSE_HEARTBEAT_TIMEOUT_MS = 45_000;

export interface EventSourceLike {
  onopen?: (() => void) | null;
  onmessage:
    | ((event: { readonly data: string; readonly lastEventId?: string }) => void)
    | null;
  onerror: ((event: unknown) => void) | null;
  readonly readyState?: number;
  close(): void;
}

export interface HttpChatTransportOptions {
  readonly baseUrl?: string;
  readonly workspaceId?: string;
  readonly fetchImpl?: typeof fetch;
  readonly eventSourceFactory?: (url: string) => EventSourceLike;
  readonly onUnauthorized?: () => void;
  readonly sseHeartbeatTimeoutMs?: number;
}

interface ApiEnvelope<T> {
  readonly code: number;
  readonly msg?: string;
  readonly reason?: string;
  readonly data: T;
}

export class HttpTransportError extends Error {
  readonly code: number;
  readonly reason?: string;
  readonly httpStatus: number;

  constructor(
    message: string,
    options: { readonly code: number; readonly reason?: string; readonly httpStatus: number }
  ) {
    super(message);
    this.name = 'HttpTransportError';
    this.code = options.code;
    this.reason = options.reason;
    this.httpStatus = options.httpStatus;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function unpackListField<T>(payload: unknown, field: string): readonly T[] {
  if (Array.isArray(payload)) {
    return payload as readonly T[];
  }
  if (isRecord(payload) && Array.isArray(payload[field])) {
    return payload[field] as readonly T[];
  }
  return [];
}

function isPartDeltaType(value: unknown): value is MessagePartDeltaType {
  return (
    value === 'reasoning' ||
    value === 'text' ||
    value === 'tool-call-start' ||
    value === 'tool-call-delta' ||
    value === 'tool-call-result'
  );
}

function isMessageStatus(value: unknown): value is MessageStatus {
  return (
    value === 'sending' ||
    value === 'streaming' ||
    value === 'sent' ||
    value === 'cancelled' ||
    value === 'error' ||
    value === 'recalled'
  );
}

function normalizeIncomingContentPart(raw: unknown): MessageContentPart | null {
  if (!isRecord(raw) || typeof raw['type'] !== 'string') {
    return null;
  }
  const parentCallId =
    typeof raw['parentCallId'] === 'string' && raw['parentCallId'].trim().length > 0
      ? raw['parentCallId'].trim()
      : undefined;
  if (raw['type'] === 'tool-call') {
    const toolCallId =
      typeof raw['toolCallId'] === 'string' ? raw['toolCallId'] : '';
    const toolName =
      typeof raw['toolName'] === 'string' && raw['toolName'].trim().length > 0
        ? raw['toolName']
        : 'Tool';
    const argsText =
      typeof raw['argsText'] === 'string' && raw['argsText'].length > 0
        ? raw['argsText']
        : '{}';
    return {
      type: 'tool-call',
      toolCallId,
      toolName,
      argsText,
      ...(typeof raw['result'] === 'string' ? { result: raw['result'] } : {}),
      ...(typeof raw['isError'] === 'boolean' ? { isError: raw['isError'] } : {}),
      ...(parentCallId !== undefined ? { parentCallId } : {}),
    };
  }
  if (raw['type'] === 'text' || raw['type'] === 'reasoning') {
    return {
      type: raw['type'],
      text: typeof raw['text'] === 'string' ? raw['text'] : '',
      ...(parentCallId !== undefined ? { parentCallId } : {}),
    };
  }
  return null;
}

export function normalizeIncomingChatMessage(message: ChatMessage): ChatMessage {
  if (!Array.isArray(message.parts) || message.parts.length === 0) {
    return message;
  }
  let changed = false;
  const normalizedParts: MessageContentPart[] = [];
  for (const rawPart of message.parts) {
    const rec = rawPart as unknown as Record<string, unknown>;
    const needsFix =
      !isRecord(rec) ||
      (rec['type'] === 'tool-call' &&
        (typeof rec['argsText'] !== 'string' ||
          typeof rec['toolName'] !== 'string' ||
          typeof rec['toolCallId'] !== 'string')) ||
      ((rec['type'] === 'text' || rec['type'] === 'reasoning') &&
        typeof rec['text'] !== 'string');
    if (needsFix) {
      changed = true;
      const fixed = normalizeIncomingContentPart(rawPart);
      if (fixed) {
        normalizedParts.push(fixed);
      }
    } else {
      normalizedParts.push(rawPart);
    }
  }
  if (!changed) {
    return message;
  }
  return {
    ...message,
    parts: normalizedParts,
  };
}

export function parseRealtimeEventPayload(rawData: string): RealtimeEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed['type'] !== 'string') {
    return null;
  }

  const eventType = parsed['type'];
  switch (eventType) {
    case 'message.created': {
      if (!isRecord(parsed['message'])) {
        return null;
      }
      return {
        type: 'message.created',
        message: normalizeIncomingChatMessage(
          parsed['message'] as unknown as ChatMessage
        ),
      };
    }

    case 'message.delta': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        typeof parsed['messageId'] !== 'string'
      ) {
        return null;
      }
      const eventId =
        typeof parsed['eventId'] === 'string' && parsed['eventId'].trim()
          ? parsed['eventId'].trim()
          : typeof parsed['id'] === 'string' && parsed['id'].trim()
            ? parsed['id'].trim()
            : undefined;
      const seq = typeof parsed['seq'] === 'number' ? parsed['seq'] : undefined;
      return {
        type: 'message.delta',
        groupId: parsed['groupId'],
        messageId: parsed['messageId'],
        textDelta:
          typeof parsed['textDelta'] === 'string'
            ? parsed['textDelta']
            : undefined,
        reasoningDelta:
          typeof parsed['reasoningDelta'] === 'string'
            ? parsed['reasoningDelta']
            : undefined,
        ...(eventId !== undefined ? { eventId } : {}),
        ...(seq !== undefined ? { seq } : {}),
      };
    }

    case 'message.part.delta': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        typeof parsed['messageId'] !== 'string' ||
        !isPartDeltaType(parsed['partType'])
      ) {
        return null;
      }
      const delta =
        typeof parsed['delta'] === 'string'
          ? parsed['delta']
          : typeof parsed['textDelta'] === 'string'
            ? parsed['textDelta']
            : undefined;
      const parentCallId =
        typeof parsed['parentCallId'] === 'string' &&
        parsed['parentCallId'].trim().length > 0
          ? parsed['parentCallId'].trim()
          : undefined;
      const eventId =
        typeof parsed['eventId'] === 'string' && parsed['eventId'].trim()
          ? parsed['eventId'].trim()
          : typeof parsed['id'] === 'string' && parsed['id'].trim()
            ? parsed['id'].trim()
            : undefined;
      const seq = typeof parsed['seq'] === 'number' ? parsed['seq'] : undefined;
      return {
        type: 'message.part.delta',
        groupId: parsed['groupId'],
        messageId: parsed['messageId'],
        partType: parsed['partType'],
        delta,
        toolCallId:
          typeof parsed['toolCallId'] === 'string'
            ? parsed['toolCallId']
            : undefined,
        toolName:
          typeof parsed['toolName'] === 'string'
            ? parsed['toolName']
            : undefined,
        argsText:
          typeof parsed['argsText'] === 'string'
            ? parsed['argsText']
            : undefined,
        result:
          typeof parsed['result'] === 'string' ? parsed['result'] : undefined,
        isError:
          typeof parsed['isError'] === 'boolean'
            ? parsed['isError']
            : undefined,
        ...(parentCallId !== undefined ? { parentCallId } : {}),
        ...(eventId !== undefined ? { eventId } : {}),
        ...(seq !== undefined ? { seq } : {}),
      };
    }

    case 'message.completed': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        typeof parsed['messageId'] !== 'string'
      ) {
        return null;
      }
      return {
        type: 'message.completed',
        groupId: parsed['groupId'],
        messageId: parsed['messageId'],
        status: isMessageStatus(parsed['status']) ? parsed['status'] : undefined,
        message: isRecord(parsed['message'])
          ? normalizeIncomingChatMessage(
              parsed['message'] as unknown as ChatMessage
            )
          : undefined,
      };
    }

    case 'message.recalled': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        typeof parsed['seq'] !== 'number'
      ) {
        return null;
      }
      return {
        type: 'message.recalled',
        groupId: parsed['groupId'],
        seq: parsed['seq'],
      };
    }

    case 'message.reaction': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        typeof parsed['seq'] !== 'number' ||
        !Array.isArray(parsed['reactions'])
      ) {
        return null;
      }
      return {
        type: 'message.reaction',
        groupId: parsed['groupId'],
        seq: parsed['seq'],
        reactions: parsed['reactions'] as readonly MessageReaction[],
      };
    }

    case 'agent.thinking': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        typeof parsed['agentId'] !== 'string' ||
        typeof parsed['thinking'] !== 'boolean'
      ) {
        return null;
      }
      return {
        type: 'agent.thinking',
        groupId: parsed['groupId'],
        agentId: parsed['agentId'],
        thinking: parsed['thinking'],
      };
    }

    case 'group.read': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        typeof parsed['readSeq'] !== 'number'
      ) {
        return null;
      }
      const readerId =
        typeof parsed['readerId'] === 'string' &&
        parsed['readerId'].trim().length > 0
          ? parsed['readerId'].trim()
          : undefined;
      return {
        type: 'group.read',
        groupId: parsed['groupId'],
        readSeq: parsed['readSeq'],
        ...(readerId !== undefined ? { readerId } : {}),
      };
    }

    case 'group.updated': {
      if (!isRecord(parsed['group'])) {
        return null;
      }
      return {
        type: 'group.updated',
        group: parsed['group'] as unknown as ChatGroup,
      };
    }

    case 'group.dissolved': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        parsed['groupId'].trim().length === 0
      ) {
        return null;
      }
      const workspaceId =
        typeof parsed['workspaceId'] === 'string' &&
        parsed['workspaceId'].trim().length > 0
          ? parsed['workspaceId'].trim()
          : undefined;
      return {
        type: 'group.dissolved',
        groupId: parsed['groupId'].trim(),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      };
    }

    case 'agent.updated': {
      if (!isRecord(parsed['agent'])) {
        return null;
      }
      return {
        type: 'agent.updated',
        agent: parsed['agent'] as unknown as AgentSender,
      };
    }

    case 'issue.created': {
      if (!isRecord(parsed['issue'])) {
        return null;
      }
      return {
        type: 'issue.created',
        issue: parsed['issue'] as unknown as TeamIssue,
        group: isRecord(parsed['group'])
          ? (parsed['group'] as unknown as ChatGroup)
          : undefined,
      };
    }

    case 'issue.updated': {
      if (!isRecord(parsed['issue'])) {
        return null;
      }
      return {
        type: 'issue.updated',
        issue: parsed['issue'] as unknown as TeamIssue,
      };
    }

    case 'issue.deleted': {
      if (
        typeof parsed['issueId'] !== 'string' ||
        parsed['issueId'].trim().length === 0
      ) {
        return null;
      }
      const workspaceId =
        typeof parsed['workspaceId'] === 'string' &&
        parsed['workspaceId'].trim().length > 0
          ? parsed['workspaceId'].trim()
          : undefined;
      const groupId =
        typeof parsed['groupId'] === 'string' &&
        parsed['groupId'].trim().length > 0
          ? parsed['groupId'].trim()
          : undefined;
      return {
        type: 'issue.deleted',
        issueId: parsed['issueId'].trim(),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        ...(groupId !== undefined ? { groupId } : {}),
      };
    }

    case 'issue.statuses.updated': {
      if (!Array.isArray(parsed['statuses'])) {
        return null;
      }
      return {
        type: 'issue.statuses.updated',
        statuses: parsed['statuses'] as readonly IssueStatusEntry[],
      };
    }

    case 'schedule.updated': {
      if (!isRecord(parsed['job'])) {
        return null;
      }
      const groupId =
        typeof parsed['groupId'] === 'string' && parsed['groupId'].length > 0
          ? parsed['groupId']
          : typeof parsed['job']['groupId'] === 'string' &&
              parsed['job']['groupId'].length > 0
            ? parsed['job']['groupId']
            : null;
      if (!groupId) {
        return null;
      }
      return {
        type: 'schedule.updated',
        groupId,
        job: parsed['job'] as unknown as ScheduledJob,
      };
    }

    case 'schedule.deleted': {
      if (
        typeof parsed['groupId'] !== 'string' ||
        parsed['groupId'].length === 0 ||
        typeof parsed['jobId'] !== 'string' ||
        parsed['jobId'].length === 0
      ) {
        return null;
      }
      return {
        type: 'schedule.deleted',
        groupId: parsed['groupId'],
        jobId: parsed['jobId'],
      };
    }

    case 'contacts.updated': {
      const reason =
        typeof parsed['reason'] === 'string' &&
        parsed['reason'].trim().length > 0
          ? parsed['reason'].trim()
          : undefined;
      const affectedUserIds = Array.isArray(parsed['affectedUserIds'])
        ? parsed['affectedUserIds'].filter(
            (id): id is string => typeof id === 'string' && id.length > 0
          )
        : undefined;
      const rawRequest = parsed['request'];
      const request =
        isRecord(rawRequest) &&
        typeof rawRequest['id'] === 'string' &&
        isRecord(rawRequest['from']) &&
        isRecord(rawRequest['to'])
          ? (rawRequest as unknown as FriendRequest)
          : undefined;
      return {
        type: 'contacts.updated',
        ...(reason !== undefined ? { reason } : {}),
        ...(affectedUserIds !== undefined ? { affectedUserIds } : {}),
        ...(request !== undefined ? { request } : {}),
      };
    }

    case 'workspace.member.joined': {
      const workspaceId =
        typeof parsed['workspaceId'] === 'string'
          ? parsed['workspaceId'].trim()
          : '';
      const rawMember = parsed['member'];
      if (
        !workspaceId ||
        !isRecord(rawMember) ||
        typeof rawMember['userId'] !== 'string' ||
        rawMember['userId'].trim().length === 0
      ) {
        return null;
      }
      return {
        type: 'workspace.member.joined',
        workspaceId,
        member: rawMember as unknown as WorkspaceMember,
      };
    }

    case 'workspace.member.removed': {
      const workspaceId =
        typeof parsed['workspaceId'] === 'string'
          ? parsed['workspaceId'].trim()
          : '';
      const removedUserId =
        typeof parsed['removedUserId'] === 'string'
          ? parsed['removedUserId'].trim()
          : '';
      if (!workspaceId || !removedUserId) {
        return null;
      }
      const unmountedAgentIds = Array.isArray(parsed['unmountedAgentIds'])
        ? parsed['unmountedAgentIds'].filter(
            (id): id is string => typeof id === 'string' && id.length > 0
          )
        : undefined;
      return {
        type: 'workspace.member.removed',
        workspaceId,
        removedUserId,
        ...(unmountedAgentIds !== undefined ? { unmountedAgentIds } : {}),
      };
    }

    default:
      return null;
  }
}

export class HttpChatTransport implements ChatTransport {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly eventSourceFactory?: (url: string) => EventSourceLike;
  private readonly onUnauthorized?: () => void;
  private readonly sseHeartbeatTimeoutMs: number;
  private readonly listeners = new Set<RealtimeEventListener>();

  private workspaceId: string;
  private token: string | null = null;
  private eventSource: EventSourceLike | null = null;
  private sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private sseHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private sseReconnectAttempt = 0;
  private consecutiveSseErrors = 0;
  private sseAuthProbeInFlight = false;
  private lastSseActivityAt = 0;
  private hasOpenedSseOnce = false;
  private detachOnlineListener: (() => void) | null = null;
  private readonly seenSseEventIds = new Set<string>();

  constructor(options: HttpChatTransportOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.workspaceId = options.workspaceId ?? DEFAULT_WORKSPACE_ID;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.eventSourceFactory = options.eventSourceFactory;
    this.onUnauthorized = options.onUnauthorized;
    this.sseHeartbeatTimeoutMs =
      typeof options.sseHeartbeatTimeoutMs === 'number' &&
      Number.isFinite(options.sseHeartbeatTimeoutMs) &&
      options.sseHeartbeatTimeoutMs > 0
        ? options.sseHeartbeatTimeoutMs
        : DEFAULT_SSE_HEARTBEAT_TIMEOUT_MS;
  }

  getWorkspaceId(): string {
    return this.workspaceId;
  }

  setWorkspaceId(workspaceId: string): void {
    const trimmed = workspaceId.trim();
    if (!trimmed || trimmed === this.workspaceId) {
      return;
    }
    this.workspaceId = trimmed;
  }

  private async unwrapResponse<T>(response: Response): Promise<T> {
    let envelope: ApiEnvelope<T> | null;
    try {
      envelope = (await response.json()) as ApiEnvelope<T>;
    } catch {
      envelope = null;
    }
    if (!response.ok || !envelope || envelope.code !== 200) {
      const code = envelope?.code ?? response.status;
      const msg =
        envelope?.msg ||
        response.statusText ||
        `HTTP request failed with status ${response.status}`;
      throw new HttpTransportError(msg, {
        code,
        reason: envelope?.reason,
        httpStatus: response.status,
      });
    }
    return envelope.data;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    options?: { readonly skipUnauthorizedHandler?: boolean }
  ): Promise<T> {
    const headers: Record<string, string> = {
      'X-Workspace-ID': this.workspaceId,
    };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    const init: RequestInit = {
      method,
      headers,
      credentials: 'include',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, init);
    try {
      return await this.unwrapResponse<T>(response);
    } catch (error) {
      if (
        error instanceof HttpTransportError &&
        (error.httpStatus === 401 || error.code === 401)
      ) {
        this.token = null;
        if (!options?.skipUnauthorizedHandler) {
          this.sseReconnectAttempt = 0;
          this.hasOpenedSseOnce = false;
          this.closeEventSource();
          this.onUnauthorized?.();
        }
      }
      throw error;
    }
  }

  // ============================================================================
  // Auth & Personal Access Tokens
  // ============================================================================

  async getAuthSession(): Promise<AuthSessionPayload | null> {
    try {
      return await this.request<AuthSessionPayload>(
        'GET',
        '/api/v1/auth/me',
        undefined,
        { skipUnauthorizedHandler: true }
      );
    } catch (error) {
      if (
        error instanceof HttpTransportError &&
        (error.httpStatus === 401 || error.code === 401)
      ) {
        return null;
      }
      throw error;
    }
  }

  async login(
    identifier: string,
    password: string
  ): Promise<AuthSessionPayload> {
    const payload = await this.request<AuthSessionPayload>(
      'POST',
      '/api/v1/auth/login',
      { identifier, password },
      { skipUnauthorizedHandler: true }
    );
    this.token = payload.token ?? null;
    if (this.listeners.size > 0) {
      this.sseReconnectAttempt = 0;
      this.hasOpenedSseOnce = false;
      this.reconnectEventSource();
    }
    return payload;
  }

  async register(input: RegisterUserInput): Promise<AuthSessionPayload> {
    const body: Record<string, string> = {
      username: input.username,
      email: input.email,
      password: input.password,
    };
    if (input.displayName !== undefined && input.displayName.trim() !== '') {
      body['displayName'] = input.displayName.trim();
    }
    const payload = await this.request<AuthSessionPayload>(
      'POST',
      '/api/v1/auth/register',
      body,
      { skipUnauthorizedHandler: true }
    );
    this.token = payload.token ?? null;
    if (this.listeners.size > 0) {
      this.sseReconnectAttempt = 0;
      this.hasOpenedSseOnce = false;
      this.reconnectEventSource();
    }
    return payload;
  }

  async logout(): Promise<void> {
    try {
      await this.request<{ readonly ok: boolean }>(
        'POST',
        '/api/v1/auth/logout',
        undefined,
        { skipUnauthorizedHandler: true }
      );
    } finally {
      this.token = null;
      this.sseReconnectAttempt = 0;
      this.hasOpenedSseOnce = false;
      this.closeEventSource();
    }
  }

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    await this.request<{ readonly ok: boolean }>(
      'POST',
      '/api/v1/auth/password',
      { oldPassword, newPassword }
    );
  }

  async listPersonalAccessTokens(): Promise<PersonalAccessToken[]> {
    const resp = await this.request<{
      readonly tokens: PersonalAccessToken[];
    }>('GET', '/api/v1/auth/tokens');
    return resp.tokens ?? [];
  }

  createPersonalAccessToken(
    name: string,
    expiresInDays?: number
  ): Promise<CreatedPersonalAccessToken> {
    return this.request<CreatedPersonalAccessToken>(
      'POST',
      '/api/v1/auth/tokens',
      expiresInDays !== undefined ? { name, expiresInDays } : { name }
    );
  }

  async revokePersonalAccessToken(tokenId: string): Promise<void> {
    await this.request<{ readonly ok: boolean }>(
      'DELETE',
      `/api/v1/auth/tokens/${encodeURIComponent(tokenId)}`
    );
  }

  // ============================================================================
  // Workspaces
  // ============================================================================

  listWorkspaces(): Promise<Workspace[]> {
    return this.request<Workspace[]>('GET', '/api/v1/workspaces');
  }

  async createWorkspace(input: CreateWorkspaceInput): Promise<Workspace> {
    const created = await this.request<Workspace>('POST', '/api/v1/workspaces', {
      name: input.name,
      description: input.description ?? '',
      issuePrefix: input.issuePrefix ?? '',
    });
    if (this.listeners.size > 0) {
      this.sseReconnectAttempt = 0;
      this.reconnectEventSource();
    }
    return created;
  }

  updateWorkspace(
    workspaceId: string,
    patch: UpdateWorkspaceInput
  ): Promise<Workspace> {
    return this.request<Workspace>(
      'PATCH',
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`,
      patch
    );
  }

  listWorkspaceMembers(workspaceId?: string): Promise<WorkspaceMember[]> {
    const id = workspaceId ?? this.workspaceId;
    return this.request<WorkspaceMember[]>(
      'GET',
      `/api/v1/workspaces/${encodeURIComponent(id)}/members`
    );
  }

  removeWorkspaceMember(
    workspaceId: string,
    userId: string
  ): Promise<RemoveWorkspaceMemberResult> {
    return this.request<RemoveWorkspaceMemberResult>(
      'DELETE',
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`
    );
  }

  createWorkspaceInvite(workspaceId?: string): Promise<WorkspaceInvite> {
    const id = workspaceId ?? this.workspaceId;
    return this.request<WorkspaceInvite>(
      'POST',
      `/api/v1/workspaces/${encodeURIComponent(id)}/invites`
    );
  }

  async joinWorkspace(code: string): Promise<JoinWorkspaceResponse> {
    const joined = await this.request<JoinWorkspaceResponse>(
      'POST',
      '/api/v1/workspaces/join',
      {
        code,
      }
    );
    if (this.listeners.size > 0) {
      this.sseReconnectAttempt = 0;
      this.reconnectEventSource();
    }
    return joined;
  }

  previewInvite(code: string): Promise<InvitePreview> {
    return this.request<InvitePreview>(
      'GET',
      `/api/v1/invites/${encodeURIComponent(code.trim())}`,
      undefined,
      { skipUnauthorizedHandler: true }
    );
  }

  previewCard(cardCode: string): Promise<CardPreview> {
    return this.request<CardPreview>(
      'GET',
      `/api/v1/cards/${encodeURIComponent(cardCode.trim())}`,
      undefined,
      { skipUnauthorizedHandler: true }
    );
  }

  // ============================================================================
  // User & Settings
  // ============================================================================

  getCurrentUser(): Promise<HumanSender> {
    return this.request<HumanSender>('GET', '/api/v1/me');
  }

  updateUserProfile(patch: UserProfilePatch): Promise<HumanSender> {
    return this.request<HumanSender>('PATCH', '/api/v1/me', patch);
  }

  getUserSettings(): Promise<UserSettings> {
    return this.request<UserSettings>('GET', '/api/v1/me/settings');
  }

  updateUserSettings(patch: UserSettingsPatch): Promise<UserSettings> {
    return this.request<UserSettings>('PATCH', '/api/v1/me/settings', patch);
  }

  // ============================================================================
  // Groups
  // ============================================================================

  listGroups(scope = 'all'): Promise<ChatGroup[]> {
    const normalized = scope.trim();
    const query =
      !normalized || normalized === 'all'
        ? '?scope=all'
        : `?workspaceId=${encodeURIComponent(normalized)}`;
    return this.request<ChatGroup[]>('GET', `/api/v1/groups${query}`);
  }

  getGroup(groupId: string): Promise<ChatGroup> {
    return this.request<ChatGroup>(
      'GET',
      `/api/v1/groups/${encodeURIComponent(groupId)}`
    );
  }

  createGroup(input: CreateGroupInput): Promise<ChatGroup> {
    const isDirect = Boolean(input.directPeer);
    const agentIds = input.directPeer
      ? input.directPeer.kind === 'agent'
        ? [input.directPeer.id]
        : []
      : [...input.agentIds];
    const memberIds = input.directPeer
      ? [input.directPeer.id]
      : (input.extraMembers ?? []).map((m) => m.id);

    return this.request<ChatGroup>('POST', '/api/v1/groups', {
      name: input.name,
      topic: input.topic,
      category: input.category ?? '',
      agentIds,
      memberIds,
      isDirect,
      collab: input.collab,
    });
  }

  updateGroup(groupId: string, patch: GroupSettingsPatch): Promise<ChatGroup> {
    return this.request<ChatGroup>(
      'PATCH',
      `/api/v1/groups/${encodeURIComponent(groupId)}`,
      patch
    );
  }

  addMemberToGroup(groupId: string, member: Sender): Promise<ChatGroup> {
    return this.request<ChatGroup>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/members`,
      { memberId: member.id }
    );
  }

  removeGroupMember(groupId: string, memberId: string): Promise<ChatGroup> {
    return this.request<ChatGroup>(
      'DELETE',
      `/api/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(memberId)}`
    );
  }

  async dissolveGroup(groupId: string): Promise<void> {
    await this.request<{ readonly dissolved: boolean }>(
      'DELETE',
      `/api/v1/groups/${encodeURIComponent(groupId)}`
    );
  }

  async markGroupRead(groupId: string, readSeq: number): Promise<void> {
    await this.request<ChatGroup>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/read`,
      { readSeq }
    );
  }

  createGroupInvite(groupId: string, reset?: boolean): Promise<GroupInvite> {
    return this.request<GroupInvite>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/invites`,
      reset !== undefined ? { reset } : {}
    );
  }

  async joinGroupByInvite(code: string): Promise<JoinGroupByInviteResult> {
    const joined = await this.request<JoinGroupByInviteResult>(
      'POST',
      '/api/v1/groups/join',
      { code: code.trim() }
    );
    if (this.listeners.size > 0) {
      this.sseReconnectAttempt = 0;
      this.reconnectEventSource();
    }
    return joined;
  }

  // ============================================================================
  // Messages
  // ============================================================================

  async listMessages(groupId: string): Promise<ChatMessage[]> {
    const list = await this.request<ChatMessage[]>(
      'GET',
      `/api/v1/groups/${encodeURIComponent(groupId)}/messages`
    );
    return list.map(normalizeIncomingChatMessage);
  }

  async listMessagesPage(
    groupId: string,
    options?: ListMessagesPageOptions
  ): Promise<ChatMessagesPage> {
    const params = new URLSearchParams();
    if (
      typeof options?.limit === 'number' &&
      Number.isFinite(options.limit) &&
      options.limit > 0
    ) {
      params.set('limit', String(Math.floor(options.limit)));
    }
    if (
      typeof options?.beforeSeq === 'number' &&
      Number.isFinite(options.beforeSeq) &&
      options.beforeSeq > 0
    ) {
      params.set('beforeSeq', String(Math.floor(options.beforeSeq)));
    }
    const qs = params.toString();
    const page = await this.request<ChatMessagesPage>(
      'GET',
      `/api/v1/groups/${encodeURIComponent(groupId)}/messages/page${qs ? `?${qs}` : ''}`
    );
    return {
      messages: Array.isArray(page.messages)
        ? page.messages.map(normalizeIncomingChatMessage)
        : [],
      limit: typeof page.limit === 'number' ? page.limit : (options?.limit ?? 50),
      hasMore: Boolean(page.hasMore),
      nextBeforeSeq:
        typeof page.nextBeforeSeq === 'number' ? page.nextBeforeSeq : null,
    };
  }

  async sendMessage(input: SendMessageInput): Promise<ChatMessage> {
    this.ensureRealtimeConnected();
    const msg = await this.request<ChatMessage>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(input.groupId)}/messages`,
      {
        text: input.text,
        attachments: input.attachments ? [...input.attachments] : [],
        replyToSeq: input.replyToSeq,
        opKey: input.opKey ?? '',
      }
    );
    return normalizeIncomingChatMessage(msg);
  }

  async recallMessage(groupId: string, seq: number): Promise<void> {
    await this.request<ChatMessage>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/messages/${seq}/recall`
    );
  }

  toggleReaction(
    groupId: string,
    seq: number,
    emoji: string
  ): Promise<ChatMessage> {
    return this.request<ChatMessage>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/messages/${seq}/reactions`,
      { emoji }
    );
  }

  async cancelActiveResponse(groupId: string): Promise<void> {
    await this.request<{ readonly cancelled: boolean }>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/cancel`
    );
  }

  async resetGroupContext(groupId: string): Promise<ChatMessage> {
    this.ensureRealtimeConnected();
    const msg = await this.request<ChatMessage>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/context/reset`,
      {}
    );
    return normalizeIncomingChatMessage(msg);
  }

  // ============================================================================
  // Team Issues & Customizable Status Catalog
  // ============================================================================

  listIssueStatuses(includeArchived = false): Promise<IssueStatusEntry[]> {
    const query = includeArchived ? '?includeArchived=true' : '';
    return this.request<IssueStatusEntry[]>(
      'GET',
      `/api/v1/issue-statuses${query}`
    );
  }

  createIssueStatus(input: CreateIssueStatusInput): Promise<IssueStatusEntry> {
    return this.request<IssueStatusEntry>('POST', '/api/v1/issue-statuses', {
      key: input.key ?? '',
      name: input.name,
      description: input.description ?? '',
      category: input.category,
      color: input.color,
      icon: input.icon,
    });
  }

  updateIssueStatus(
    statusId: string,
    patch: UpdateIssueStatusInput
  ): Promise<IssueStatusEntry> {
    return this.request<IssueStatusEntry>(
      'PATCH',
      `/api/v1/issue-statuses/${encodeURIComponent(statusId)}`,
      patch
    );
  }

  reorderIssueStatuses(
    statusIds: readonly string[]
  ): Promise<IssueStatusEntry[]> {
    return this.request<IssueStatusEntry[]>(
      'POST',
      '/api/v1/issue-statuses/reorder',
      { statusIds: [...statusIds] }
    );
  }

  async deleteIssueStatus(
    statusId: string,
    fallbackStatusKey?: string
  ): Promise<void> {
    const query = fallbackStatusKey
      ? `?fallbackStatusKey=${encodeURIComponent(fallbackStatusKey)}`
      : '';
    await this.request<{ readonly deleted: boolean }>(
      'DELETE',
      `/api/v1/issue-statuses/${encodeURIComponent(statusId)}${query}`,
      fallbackStatusKey ? { fallbackStatusKey } : undefined
    );
  }

  listIssues(): Promise<TeamIssue[]> {
    return this.request<TeamIssue[]>('GET', '/api/v1/issues');
  }

  createIssue(input: CreateIssueInput): Promise<CreateIssueResponse> {
    this.ensureRealtimeConnected();
    const trimmedWorkdir = input.workdir?.trim();
    return this.request<CreateIssueResponse>('POST', '/api/v1/issues', {
      title: input.title,
      description: input.description ?? '',
      status: input.status ?? '',
      priority: input.priority ?? 'medium',
      assigneeIds: [...input.assigneeIds],
      collab: input.collab,
      ...(trimmedWorkdir ? { workdir: trimmedWorkdir } : {}),
    });
  }

  updateIssue(
    issueId: string,
    patch: UpdateIssueInput
  ): Promise<UpdateIssueResponse> {
    return this.request<UpdateIssueResponse>(
      'PATCH',
      `/api/v1/issues/${encodeURIComponent(issueId)}`,
      {
        ...patch,
        ...(patch.workdir !== undefined ? { workdir: patch.workdir } : {}),
      }
    );
  }

  async deleteIssue(issueId: string): Promise<void> {
    await this.request<{ readonly deleted: boolean }>(
      'DELETE',
      `/api/v1/issues/${encodeURIComponent(issueId)}`
    );
  }

  // ============================================================================
  // Agents, Config, Env & Three-Root Skills
  // ============================================================================

  listAvailableAgents(scope = 'all'): Promise<AgentSender[]> {
    const normalized = scope.trim();
    const query =
      !normalized || normalized === 'all'
        ? '?scope=all'
        : `?workspaceId=${encodeURIComponent(normalized)}`;
    return this.request<AgentSender[]>('GET', `/api/v1/agents${query}`);
  }

  mountAgentToWorkspace(
    workspaceId: string,
    agentId: string
  ): Promise<AgentSender> {
    return this.request<AgentSender>(
      'POST',
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/agents/${encodeURIComponent(agentId)}`
    );
  }

  unmountAgentFromWorkspace(
    workspaceId: string,
    agentId: string
  ): Promise<AgentSender> {
    return this.request<AgentSender>(
      'DELETE',
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/agents/${encodeURIComponent(agentId)}`
    );
  }

  updateAgent(agentId: string, patch: AgentProfilePatch): Promise<AgentSender> {
    return this.request<AgentSender>(
      'PATCH',
      `/api/v1/agents/${encodeURIComponent(agentId)}`,
      patch
    );
  }

  updateAgentConfig(
    agentId: string,
    patch: AgentConfigPatch
  ): Promise<AgentSender> {
    return this.request<AgentSender>(
      'PATCH',
      `/api/v1/agents/${encodeURIComponent(agentId)}/config`,
      {
        ...patch,
        ...(patch.workdir !== undefined ? { workdir: patch.workdir } : {}),
      }
    );
  }

  async getAgentEnv(agentId: string): Promise<Record<string, string>> {
    const resp = await this.request<{ readonly env: Record<string, string> }>(
      'GET',
      `/api/v1/agents/${encodeURIComponent(agentId)}/env`
    );
    return resp.env ?? {};
  }

  async putAgentEnv(
    agentId: string,
    env: Record<string, string>
  ): Promise<Record<string, string>> {
    const resp = await this.request<{ readonly env: Record<string, string> }>(
      'PUT',
      `/api/v1/agents/${encodeURIComponent(agentId)}/env`,
      { env }
    );
    return resp.env ?? {};
  }

  updateAgentWakeMode(agentId: string, mode: WakeMode): Promise<AgentSender> {
    return this.request<AgentSender>(
      'PATCH',
      `/api/v1/agents/${encodeURIComponent(agentId)}/wake-mode`,
      mode.kind === 'checkin'
        ? { kind: mode.kind, intervalMinutes: mode.intervalMinutes }
        : { kind: mode.kind, intervalMinutes: 0 }
    );
  }

  createAgent(input: CreateAgentInput): Promise<AgentSender> {
    const payload: Record<string, string> = {
      name: input.name,
      platform: input.platform,
    };
    if (input.runtimeId) {
      payload.runtimeId = input.runtimeId;
    }
    if (input.intro !== undefined && input.intro.trim().length > 0) {
      payload.intro = input.intro.trim();
    }
    if (
      input.instructions !== undefined &&
      input.instructions.trim().length > 0
    ) {
      payload.instructions = input.instructions.trim();
    }
    if (input.model !== undefined && input.model.trim().length > 0) {
      payload.model = input.model.trim();
    }
    if (input.workdir !== undefined && input.workdir.trim().length > 0) {
      payload.workdir = input.workdir.trim();
    }
    if (input.groupId) {
      payload.groupId = input.groupId;
    }
    return this.request<AgentSender>('POST', '/api/v1/agents', payload);
  }

  listWorkspaceSkills(): Promise<SkillEntry[]> {
    return this.request<SkillEntry[]>('GET', '/api/v1/skills');
  }

  listAgentSkills(agentId: string): Promise<AgentSkillsBundle> {
    return this.request<AgentSkillsBundle>(
      'GET',
      `/api/v1/agents/${encodeURIComponent(agentId)}/skills`
    );
  }

  syncAgentSkills(agentId: string): Promise<AgentSkillsBundle> {
    return this.request<AgentSkillsBundle>(
      'POST',
      `/api/v1/agents/${encodeURIComponent(agentId)}/skills/sync`
    );
  }

  toggleAgentSkill(
    agentId: string,
    skillKey: string,
    root: SkillRoot,
    enabled: boolean
  ): Promise<AgentSkillsBundle> {
    return this.request<AgentSkillsBundle>(
      'PATCH',
      `/api/v1/agents/${encodeURIComponent(agentId)}/skills/toggle`,
      { skillKey, root, enabled }
    );
  }

  importAgentSkill(
    agentId: string,
    skillKey: string,
    root: SkillRoot
  ): Promise<AgentSkillsBundle> {
    return this.request<AgentSkillsBundle>(
      'POST',
      `/api/v1/agents/${encodeURIComponent(agentId)}/skills/import`,
      { skillKey, root }
    );
  }

  // ============================================================================
  // Contacts & Knowledge
  // ============================================================================

  listContacts(): Promise<ContactsBundle> {
    return this.request<ContactsBundle>('GET', '/api/v1/contacts');
  }

  async searchContacts(
    query: string,
    forMemberId?: string
  ): Promise<readonly ContactSearchResult[]> {
    const params = new URLSearchParams();
    params.set('q', query);
    if (forMemberId && forMemberId.trim().length > 0) {
      params.set('forMemberId', forMemberId.trim());
    }
    const resp = await this.request<unknown>(
      'GET',
      `/api/v1/contacts/search?${params.toString()}`
    );
    return unpackListField<ContactSearchResult>(resp, 'results');
  }

  sendFriendRequest(
    input: SendFriendRequestInput
  ): Promise<SendFriendRequestResult> {
    const body: Record<string, string> = {};
    if (input.fromId !== undefined && input.fromId.trim().length > 0) {
      body['fromId'] = input.fromId.trim();
    }
    if (input.toId !== undefined && input.toId.trim().length > 0) {
      body['toId'] = input.toId.trim();
    }
    if (input.query !== undefined && input.query.trim().length > 0) {
      body['query'] = input.query.trim();
    }
    if (input.note !== undefined) {
      body['note'] = input.note;
    }
    return this.request<SendFriendRequestResult>(
      'POST',
      '/api/v1/contacts/friend-requests',
      body
    );
  }

  async respondFriendRequest(
    requestId: string,
    accept: boolean
  ): Promise<void> {
    await this.request<{
      readonly handled: boolean;
      readonly accepted?: boolean;
      readonly request?: FriendRequest;
    }>(
      'POST',
      `/api/v1/contacts/friend-requests/${encodeURIComponent(requestId)}/respond`,
      { accept }
    );
  }

  async removeFriend(friendId: string, ownerId?: string): Promise<void> {
    const query =
      ownerId && ownerId.trim().length > 0
        ? `?ownerId=${encodeURIComponent(ownerId.trim())}`
        : '';
    await this.request<{ readonly deleted: boolean }>(
      'DELETE',
      `/api/v1/contacts/friends/${encodeURIComponent(friendId)}${query}`
    );
  }

  async respondGroupInvitation(
    invitationId: string,
    accept: boolean
  ): Promise<ChatGroup | null> {
    const resp = await this.request<{ readonly group: ChatGroup | null }>(
      'POST',
      `/api/v1/contacts/group-invitations/${encodeURIComponent(invitationId)}/respond`,
      { accept }
    );
    return resp.group ?? null;
  }

  listKnowledgeFiles(groupId: string): Promise<KnowledgeFile[]> {
    return this.request<KnowledgeFile[]>(
      'GET',
      `/api/v1/groups/${encodeURIComponent(groupId)}/knowledge`
    );
  }

  addKnowledgeFile(
    groupId: string,
    input: AddKnowledgeFileInput
  ): Promise<KnowledgeFile> {
    return this.request<KnowledgeFile>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/knowledge`,
      {
        name: input.name,
        bytes: input.bytes,
        mimeType: input.mimeType,
        url: input.url ?? '',
      }
    );
  }

  async deleteKnowledgeFile(groupId: string, fileId: string): Promise<void> {
    await this.request<{ readonly deleted: boolean }>(
      'DELETE',
      `/api/v1/groups/${encodeURIComponent(groupId)}/knowledge/${encodeURIComponent(fileId)}`
    );
  }

  // ============================================================================
  // Scheduled Jobs
  // ============================================================================

  async listGroupSchedules(groupId: string): Promise<readonly ScheduledJob[]> {
    const resp = await this.request<unknown>(
      'GET',
      `/api/v1/groups/${encodeURIComponent(groupId)}/schedules`
    );
    return unpackListField<ScheduledJob>(resp, 'jobs');
  }

  createGroupSchedule(
    groupId: string,
    input: CreateScheduledJobInput
  ): Promise<ScheduledJob> {
    return this.request<ScheduledJob>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/schedules`,
      input
    );
  }

  updateGroupSchedule(
    groupId: string,
    jobId: string,
    patch: UpdateScheduledJobInput
  ): Promise<ScheduledJob> {
    return this.request<ScheduledJob>(
      'PATCH',
      `/api/v1/groups/${encodeURIComponent(groupId)}/schedules/${encodeURIComponent(jobId)}`,
      patch
    );
  }

  async deleteGroupSchedule(groupId: string, jobId: string): Promise<void> {
    await this.request<{ readonly deleted?: boolean }>(
      'DELETE',
      `/api/v1/groups/${encodeURIComponent(groupId)}/schedules/${encodeURIComponent(jobId)}`
    );
  }

  runGroupScheduleNow(groupId: string, jobId: string): Promise<ScheduledJobRun> {
    return this.request<ScheduledJobRun>(
      'POST',
      `/api/v1/groups/${encodeURIComponent(groupId)}/schedules/${encodeURIComponent(jobId)}/run`
    );
  }

  async listScheduledJobRuns(
    groupId: string,
    jobId: string
  ): Promise<readonly ScheduledJobRun[]> {
    const resp = await this.request<unknown>(
      'GET',
      `/api/v1/groups/${encodeURIComponent(groupId)}/schedules/${encodeURIComponent(jobId)}/runs`
    );
    return unpackListField<ScheduledJobRun>(resp, 'runs');
  }

  // ============================================================================
  // Uploads & Local Daemon
  // ============================================================================

  async uploadFile(file: File): Promise<UploadedFileResult> {
    const form = new FormData();
    form.append('file', file);

    const headers: Record<string, string> = {
      'X-Workspace-ID': this.workspaceId,
    };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const response = await this.fetchImpl(`${this.baseUrl}/api/v1/uploads`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: form,
    });

    try {
      return await this.unwrapResponse<UploadedFileResult>(response);
    } catch (error) {
      if (
        error instanceof HttpTransportError &&
        (error.httpStatus === 401 || error.code === 401)
      ) {
        this.token = null;
        this.sseReconnectAttempt = 0;
        this.hasOpenedSseOnce = false;
        this.closeEventSource();
        this.onUnauthorized?.();
      }
      throw error;
    }
  }

  async listDaemonStatus(): Promise<DaemonRuntimeStatus[]> {
    const resp = await this.request<{
      readonly runtimes?: DaemonRuntimeStatus[];
    }>('GET', '/api/v1/daemon/status');
    return resp.runtimes ?? [];
  }

  // ============================================================================
  // SSE EventSource Subscription
  // ============================================================================

  subscribe(listener: RealtimeEventListener): () => void {
    this.listeners.add(listener);
    this.attachBrowserOnlineListener();
    if (!this.eventSource && this.sseReconnectTimer === null) {
      this.reconnectEventSource();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.sseReconnectAttempt = 0;
        this.consecutiveSseErrors = 0;
        this.lastSseActivityAt = 0;
        this.hasOpenedSseOnce = false;
        this.seenSseEventIds.clear();
        this.detachBrowserOnlineListener();
        this.closeEventSource();
      }
    };
  }

  ensureRealtimeConnected(): void {
    if (this.listeners.size === 0) {
      return;
    }
    const isStaleAfterSleep =
      this.lastSseActivityAt > 0 &&
      Date.now() - this.lastSseActivityAt >= this.sseHeartbeatTimeoutMs;
    if (
      !this.eventSource ||
      this.sseReconnectTimer !== null ||
      this.eventSource.readyState === SSE_EVENT_SOURCE_CLOSED ||
      isStaleAfterSleep
    ) {
      this.sseReconnectAttempt = 0;
      this.reconnectEventSource();
    }
  }

  private rememberSseEventId(eventId: string | undefined): boolean {
    if (!eventId) {
      return true;
    }
    if (this.seenSseEventIds.has(eventId)) {
      return false;
    }
    if (this.seenSseEventIds.size >= 512) {
      const oldest = this.seenSseEventIds.values().next().value;
      if (oldest !== undefined) {
        this.seenSseEventIds.delete(oldest);
      }
    }
    this.seenSseEventIds.add(eventId);
    return true;
  }

  private emitToListeners(event: RealtimeEvent): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }

  private attachBrowserOnlineListener(): void {
    if (this.detachOnlineListener) {
      return;
    }
    const cleanups: Array<() => void> = [];
    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      const handleOnline = () => {
        if (this.listeners.size === 0) {
          return;
        }
        const isHealthyOpen =
          this.eventSource?.readyState === SSE_EVENT_SOURCE_OPEN;
        if (!isHealthyOpen || this.sseReconnectTimer !== null) {
          this.sseReconnectAttempt = 0;
          this.reconnectEventSource();
        }
      };
      const handleFocus = () => {
        this.ensureRealtimeConnected();
      };
      window.addEventListener('online', handleOnline);
      window.addEventListener('focus', handleFocus);
      cleanups.push(() => {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('focus', handleFocus);
      });
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          this.ensureRealtimeConnected();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      cleanups.push(() => {
        document.removeEventListener(
          'visibilitychange',
          handleVisibilityChange
        );
      });
    }
    if (cleanups.length > 0) {
      this.detachOnlineListener = () => {
        for (const cleanup of cleanups) {
          cleanup();
        }
      };
    }
  }

  private detachBrowserOnlineListener(): void {
    this.detachOnlineListener?.();
    this.detachOnlineListener = null;
  }

  private clearSseHeartbeatWatchdog(): void {
    if (this.sseHeartbeatTimer !== null) {
      clearTimeout(this.sseHeartbeatTimer);
      this.sseHeartbeatTimer = null;
    }
  }

  private resetSseHeartbeatWatchdog(): void {
    this.clearSseHeartbeatWatchdog();
    if (this.listeners.size === 0 || !this.eventSource) {
      return;
    }
    this.sseHeartbeatTimer = setTimeout(() => {
      this.sseHeartbeatTimer = null;
      if (this.listeners.size > 0 && this.eventSource) {
        this.scheduleEventSourceReconnect();
      }
    }, this.sseHeartbeatTimeoutMs);
  }

  private closeEventSource(): void {
    this.clearSseHeartbeatWatchdog();
    this.lastSseActivityAt = 0;
    if (this.sseReconnectTimer !== null) {
      clearTimeout(this.sseReconnectTimer);
      this.sseReconnectTimer = null;
    }
    if (this.eventSource) {
      this.eventSource.onopen = null;
      this.eventSource.onmessage = null;
      this.eventSource.onerror = null;
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  private async probeSessionAfterSseErrors(): Promise<void> {
    if (
      this.sseAuthProbeInFlight ||
      this.listeners.size === 0 ||
      !this.onUnauthorized
    ) {
      return;
    }
    this.sseAuthProbeInFlight = true;
    try {
      const session = await this.getAuthSession();
      if (session === null && this.listeners.size > 0) {
        this.token = null;
        this.sseReconnectAttempt = 0;
        this.consecutiveSseErrors = 0;
        this.hasOpenedSseOnce = false;
        this.seenSseEventIds.clear();
        this.closeEventSource();
        this.onUnauthorized();
      }
    } catch {
      // Transient network/5xx error: keep retrying SSE reconnects.
    } finally {
      this.sseAuthProbeInFlight = false;
    }
  }

  private scheduleEventSourceReconnect(): void {
    this.closeEventSource();
    if (this.listeners.size === 0) {
      return;
    }
    const delayIndex = Math.min(
      this.sseReconnectAttempt,
      SSE_RECONNECT_DELAYS_MS.length - 1
    );
    const delayMs = SSE_RECONNECT_DELAYS_MS[delayIndex] ?? 5000;
    this.sseReconnectAttempt += 1;
    this.sseReconnectTimer = setTimeout(() => {
      this.sseReconnectTimer = null;
      if (this.listeners.size > 0) {
        this.reconnectEventSource();
      }
    }, delayMs);
  }

  private reconnectEventSource(): void {
    this.closeEventSource();
    if (this.listeners.size === 0) {
      return;
    }

    const params = new URLSearchParams({ workspaceId: 'all' });
    if (this.token) {
      params.set('token', this.token);
    }
    const url = `${this.baseUrl}/api/v1/events/stream?${params.toString()}`;
    const source = this.createEventSource(url);
    if (!source) {
      return;
    }
    this.eventSource = source;
    source.onopen = () => {
      if (this.eventSource !== source) {
        return;
      }
      this.sseReconnectAttempt = 0;
      this.consecutiveSseErrors = 0;
      this.lastSseActivityAt = Date.now();
      this.resetSseHeartbeatWatchdog();
      const isReconnect = this.hasOpenedSseOnce;
      this.hasOpenedSseOnce = true;
      if (isReconnect) {
        this.emitToListeners({ type: 'stream.reconnected' });
      }
    };
    source.onmessage = (msgEvent) => {
      if (this.eventSource !== source) {
        return;
      }
      this.sseReconnectAttempt = 0;
      this.consecutiveSseErrors = 0;
      this.lastSseActivityAt = Date.now();
      this.resetSseHeartbeatWatchdog();
      const parsed = parseRealtimeEventPayload(msgEvent.data);
      if (!parsed) {
        return;
      }
      const dedupeId =
        (parsed.type === 'message.delta' ||
          parsed.type === 'message.part.delta') &&
        parsed.eventId
          ? parsed.eventId
          : msgEvent.lastEventId?.trim() || undefined;
      if (!this.rememberSseEventId(dedupeId)) {
        return;
      }
      this.emitToListeners(parsed);
    };
    source.onerror = () => {
      if (this.eventSource !== source || this.listeners.size === 0) {
        return;
      }
      if (
        source.readyState !== undefined &&
        source.readyState !== SSE_EVENT_SOURCE_CLOSED
      ) {
        return;
      }
      this.consecutiveSseErrors += 1;
      if (this.consecutiveSseErrors >= 2 && this.onUnauthorized) {
        void this.probeSessionAfterSseErrors();
      }
      this.scheduleEventSourceReconnect();
    };
    this.resetSseHeartbeatWatchdog();
  }

  private createEventSource(url: string): EventSourceLike | null {
    if (this.eventSourceFactory) {
      return this.eventSourceFactory(url);
    }
    if (typeof EventSource === 'undefined') {
      return null;
    }
    const nativeSource = new EventSource(url, { withCredentials: true });
    const adapter: EventSourceLike = {
      onopen: null,
      onmessage: null,
      onerror: null,
      get readyState(): number {
        return nativeSource.readyState;
      },
      close() {
        nativeSource.close();
      },
    };
    nativeSource.onopen = () => {
      adapter.onopen?.();
    };
    nativeSource.onmessage = (event) => {
      if (typeof event.data === 'string') {
        adapter.onmessage?.({
          data: event.data,
          ...(typeof event.lastEventId === 'string' && event.lastEventId
            ? { lastEventId: event.lastEventId }
            : {}),
        });
      }
    };
    nativeSource.onerror = (event) => {
      adapter.onerror?.(event);
    };
    return adapter;
  }
}
