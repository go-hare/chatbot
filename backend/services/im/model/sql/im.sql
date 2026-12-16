-- IM Service PostgreSQL Schema (manual DDL; no runtime AutoMigrate)
-- Idempotent: safe to re-apply with psql.

CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    issue_prefix TEXT NOT NULL DEFAULT 'TASK',
    avatar_url TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'team',
    issue_seq INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_members (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    avatar TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL,
    UNIQUE (workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_workspace_members_workspace_id
    ON workspace_members (workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_user_id
    ON workspace_members (user_id);

CREATE TABLE IF NOT EXISTS workspace_invites (
    code TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_invites_workspace_id
    ON workspace_invites (workspace_id);

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT '',
    intro TEXT NOT NULL DEFAULT '',
    accept_friend_requests BOOLEAN NOT NULL DEFAULT TRUE,
    card_code TEXT NOT NULL DEFAULT '',
    settings_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_card_code_lower
    ON users (LOWER(card_code))
    WHERE card_code <> '';

CREATE TABLE IF NOT EXISTS user_credentials (
    user_id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS personal_access_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    last_used_at TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT '',
    revoked_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_personal_access_tokens_user_id
    ON personal_access_tokens (user_id);

CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL,
    owner_name TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL DEFAULT 'claude',
    badge TEXT NOT NULL DEFAULT '',
    wake_state TEXT NOT NULL DEFAULT 'online',
    wake_mode_kind TEXT NOT NULL DEFAULT 'oncall',
    wake_interval_minutes INTEGER NOT NULL DEFAULT 0,
    intro TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    conversation_starters_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    runtime_id TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    thinking_level TEXT NOT NULL DEFAULT 'medium',
    max_concurrent_tasks INTEGER NOT NULL DEFAULT 20,
    custom_args_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    custom_env_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    mcp_config_json TEXT NOT NULL DEFAULT '',
    permission_mode TEXT NOT NULL DEFAULT 'public_to',
    invocation_targets_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    tool_details_visibility TEXT NOT NULL DEFAULT 'everyone',
    archived_at TEXT NOT NULL DEFAULT '',
    accept_friend_requests BOOLEAN NOT NULL DEFAULT TRUE,
    card_code TEXT NOT NULL DEFAULT '',
    skills_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    runtime_skills_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agents_owner_id
    ON agents (owner_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_card_code_lower
    ON agents (LOWER(card_code))
    WHERE card_code <> '';

CREATE TABLE IF NOT EXISTS workspace_agent_bindings (
    workspace_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, agent_id)
);

CREATE INDEX IF NOT EXISTS idx_workspace_agent_bindings_workspace_id
    ON workspace_agent_bindings (workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_agent_bindings_agent_id
    ON workspace_agent_bindings (agent_id);

CREATE TABLE IF NOT EXISTS pairing_codes (
    code TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    group_id TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL,
    command_hint TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_workspace_id
    ON pairing_codes (workspace_id);

CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    unread_count INTEGER NOT NULL DEFAULT 0,
    last_seq BIGINT NOT NULL DEFAULT 0,
    read_seq BIGINT NOT NULL DEFAULT 0,
    member_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    member_snapshots_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    pinned BOOLEAN NOT NULL DEFAULT FALSE,
    muted BOOLEAN NOT NULL DEFAULT FALSE,
    join_emails BOOLEAN NOT NULL DEFAULT FALSE,
    visibility TEXT NOT NULL DEFAULT 'private',
    rules TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    owner_id TEXT NOT NULL DEFAULT '',
    is_direct BOOLEAN NOT NULL DEFAULT FALSE,
    collab_json JSONB,
    is_sample BOOLEAN NOT NULL DEFAULT FALSE,
    last_message_preview TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    issue_id TEXT NOT NULL DEFAULT '',
    issue_identifier TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_groups_workspace_id
    ON groups (workspace_id);
CREATE INDEX IF NOT EXISTS idx_groups_workspace_updated
    ON groups (workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS group_invites (
    code TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_group_invites_group_id
    ON group_invites (group_id);

CREATE TABLE IF NOT EXISTS group_member_reads (
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    read_seq BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_member_reads_user_id
    ON group_member_reads (user_id);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    seq BIGINT NOT NULL,
    op_key TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'message',
    sender_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    text TEXT NOT NULL DEFAULT '',
    parts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    summary TEXT NOT NULL DEFAULT '',
    reasoning TEXT NOT NULL DEFAULT '',
    attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    reply_to_seq BIGINT,
    read_by_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    reactions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'sent',
    UNIQUE (group_id, seq),
    UNIQUE (group_id, op_key)
);

CREATE INDEX IF NOT EXISTS idx_messages_workspace_id
    ON messages (workspace_id);
CREATE INDEX IF NOT EXISTS idx_messages_group_seq
    ON messages (group_id, seq);

CREATE TABLE IF NOT EXISTS issue_statuses (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    key TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#64748b',
    icon TEXT NOT NULL DEFAULT 'circle',
    is_system BOOLEAN NOT NULL DEFAULT FALSE,
    position INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (workspace_id, key)
);

CREATE INDEX IF NOT EXISTS idx_issue_statuses_workspace_id
    ON issue_statuses (workspace_id, position);

CREATE TABLE IF NOT EXISTS issues (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    identifier TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    priority TEXT NOT NULL DEFAULT 'medium',
    assignee_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    group_id TEXT NOT NULL DEFAULT '',
    chat_mode TEXT NOT NULL DEFAULT 'group',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (workspace_id, identifier)
);

CREATE INDEX IF NOT EXISTS idx_issues_workspace_id
    ON issues (workspace_id);
CREATE INDEX IF NOT EXISTS idx_issues_workspace_status
    ON issues (workspace_id, status);

CREATE TABLE IF NOT EXISTS issue_workdirs (
    issue_id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL DEFAULT '',
    workspace_id TEXT NOT NULL,
    workdir TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_issue_workdirs_group_id
    ON issue_workdirs (group_id) WHERE group_id <> '';

CREATE TABLE IF NOT EXISTS agent_workdirs (
    agent_id TEXT PRIMARY KEY,
    workdir TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_contacts (
    user_id TEXT PRIMARY KEY,
    friends_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    friend_requests_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    group_invitations_json JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS knowledge_files (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    name TEXT NOT NULL,
    bytes BIGINT NOT NULL DEFAULT 0,
    mime_type TEXT NOT NULL DEFAULT '',
    uploaded_by_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    uploaded_at TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_knowledge_files_workspace_id
    ON knowledge_files (workspace_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_files_group_id
    ON knowledge_files (group_id);

CREATE TABLE IF NOT EXISTS workspace_skills (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    key TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    root TEXT NOT NULL DEFAULT 'workspace',
    plugin TEXT NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    source_path TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_workspace_skills_workspace_id
    ON workspace_skills (workspace_id);

CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    agent_name TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL,
    schedule_type TEXT NOT NULL,
    cron_expr TEXT NOT NULL DEFAULT '',
    interval_minutes INTEGER NOT NULL DEFAULT 0,
    run_at TEXT NOT NULL DEFAULT '',
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    next_run_at TIMESTAMPTZ,
    last_run_at TIMESTAMPTZ,
    last_status TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_group_id
    ON scheduled_jobs (group_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
    ON scheduled_jobs (enabled, next_run_at);

CREATE TABLE IF NOT EXISTS scheduled_job_runs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    status TEXT NOT NULL,
    message_id TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMPTZ NOT NULL,
    finished_at TIMESTAMPTZ,
    duration_ms BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_job_started
    ON scheduled_job_runs (job_id, started_at DESC);

CREATE TABLE IF NOT EXISTS entity_friendships (
    owner_id TEXT NOT NULL,
    owner_kind TEXT NOT NULL,
    friend_id TEXT NOT NULL,
    friend_kind TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (owner_id, friend_id)
);

CREATE INDEX IF NOT EXISTS idx_entity_friendships_owner
    ON entity_friendships (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS entity_friend_requests (
    id TEXT PRIMARY KEY,
    from_id TEXT NOT NULL,
    from_kind TEXT NOT NULL,
    to_id TEXT NOT NULL,
    to_kind TEXT NOT NULL,
    sender_user_id TEXT NOT NULL,
    target_user_id TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entity_friend_requests_target_status
    ON entity_friend_requests (target_user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_entity_friend_requests_sender_status
    ON entity_friend_requests (sender_user_id, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_entity_friend_requests_pending_pair
    ON entity_friend_requests (from_id, to_id)
    WHERE status = 'pending';
