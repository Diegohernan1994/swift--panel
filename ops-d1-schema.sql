-- Swift Command Desk (Internal Agency Operations Hub) — Cloudflare D1 Schema
-- Supports Seda (Admin Agent) + Gabriel, Giuliano & Diego (Isolated Sub-Agent Desks + Shared Tasks)

CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
  specialty_code TEXT NOT NULL DEFAULT 'general',
  title_en TEXT NOT NULL DEFAULT '',
  title_es TEXT NOT NULL DEFAULT '',
  agent_name_en TEXT NOT NULL DEFAULT 'Swifty Agent',
  agent_name_es TEXT NOT NULL DEFAULT 'Agente Swifty',
  email TEXT NOT NULL DEFAULT '',
  avatar_color TEXT NOT NULL DEFAULT '#7436bb',
  default_lang TEXT NOT NULL DEFAULT 'es' CHECK(default_lang IN ('en', 'es')),
  timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles',
  email_alerts INTEGER NOT NULL DEFAULT 1,
  daily_digest INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  password_hash TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_member ON sessions(member_id, expires_at);

CREATE TABLE IF NOT EXISTS agency_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'Agency Client',
  color TEXT NOT NULL DEFAULT '#7436bb',
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL DEFAULT '',
  client_name TEXT NOT NULL DEFAULT 'Swift Ad Solutions',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  translated_title TEXT NOT NULL DEFAULT '',
  translated_description TEXT NOT NULL DEFAULT '',
  source_lang TEXT NOT NULL DEFAULT 'en',
  creator_id TEXT NOT NULL REFERENCES team_members(id),
  assignee_id TEXT NOT NULL REFERENCES team_members(id),
  collaborators_json TEXT NOT NULL DEFAULT '[]',
  waiting_on_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo', 'in_progress', 'blocked', 'in_review', 'done')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('urgent', 'high', 'normal', 'low')),
  due_at TEXT NOT NULL DEFAULT '',
  links_json TEXT NOT NULL DEFAULT '[]',
  checklist_json TEXT NOT NULL DEFAULT '[]',
  seen_by_json TEXT NOT NULL DEFAULT '{}',
  review_decision TEXT NOT NULL DEFAULT '',
  approved_by TEXT NOT NULL DEFAULT '',
  completed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activities_assignee ON activities(assignee_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_status ON activities(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_client ON activities(client_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS activity_messages (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'comment' CHECK(kind IN ('comment', 'consult', 'handoff', 'review', 'approval', 'system')),
  target_member_id TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  translated_body TEXT NOT NULL DEFAULT '',
  source_lang TEXT NOT NULL DEFAULT 'es',
  links_json TEXT NOT NULL DEFAULT '[]',
  file_ids_json TEXT NOT NULL DEFAULT '[]',
  edited_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_act_msg_activity ON activity_messages(activity_id, created_at ASC);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  uploader_id TEXT NOT NULL,
  uploader_name TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  r2_key TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'reference' CHECK(category IN ('reference', 'deliverable', 'screenshot')),
  inline_preview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_activity ON files(activity_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT 'Swift Ops',
  activity_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'assigned',
  priority TEXT NOT NULL DEFAULT 'normal',
  title_en TEXT NOT NULL,
  title_es TEXT NOT NULL,
  body_en TEXT NOT NULL DEFAULT '',
  body_es TEXT NOT NULL DEFAULT '',
  read_at TEXT NOT NULL DEFAULT '',
  push_delivered INTEGER NOT NULL DEFAULT 0,
  email_delivered INTEGER NOT NULL DEFAULT 0,
  chat_channel TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_recipient ON notifications(recipient_id, read_at, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_member ON push_subscriptions(member_id);

CREATE TABLE IF NOT EXISTS system_kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_outbox (
  id TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'notification',
  activity_id TEXT NOT NULL DEFAULT '',
  delivery_mode TEXT NOT NULL DEFAULT 'local_outbox',
  status TEXT NOT NULL DEFAULT 'captured',
  html_body TEXT NOT NULL,
  error_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_created ON email_outbox(created_at DESC);

CREATE TABLE IF NOT EXISTS agent_chat_messages (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  body TEXT NOT NULL,
  proposal_json TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_chat_member ON agent_chat_messages(member_id, archived, created_at ASC);

CREATE TABLE IF NOT EXISTS client_memories (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL DEFAULT '',
  client_name TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'rule',
  fact TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_client_memories ON client_memories(client_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS general_chat_messages (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'general',
  author_id TEXT NOT NULL REFERENCES team_members(id),
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL DEFAULT 'member',
  author_color TEXT NOT NULL DEFAULT '#7436bb',
  source_lang TEXT NOT NULL DEFAULT 'es' CHECK(source_lang IN ('en', 'es')),
  body TEXT NOT NULL,
  body_en TEXT NOT NULL DEFAULT '',
  body_es TEXT NOT NULL DEFAULT '',
  mentions_json TEXT NOT NULL DEFAULT '[]',
  links_json TEXT NOT NULL DEFAULT '[]',
  file_ids_json TEXT NOT NULL DEFAULT '[]',
  edited_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gen_chat_created ON general_chat_messages(channel, created_at ASC);

CREATE TABLE IF NOT EXISTS general_chat_reads (
  member_id TEXT PRIMARY KEY REFERENCES team_members(id) ON DELETE CASCADE,
  last_delivered_at TEXT NOT NULL DEFAULT '',
  last_read_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS dm_chat_reads (
  channel TEXT NOT NULL,
  member_id TEXT NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  last_delivered_at TEXT NOT NULL DEFAULT '',
  last_read_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (channel, member_id)
);
