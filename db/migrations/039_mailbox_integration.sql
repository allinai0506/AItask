-- Migration 039: POP3 / IMAP Mailbox Integration (Personal & Company Shared Mailboxes)
-- Strictly read-only sync with AES-256-GCM encrypted credentials and UIDL/UID deduplication.

CREATE TABLE IF NOT EXISTS mailboxes (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('personal', 'company')),
  owner_user_id TEXT NOT NULL,
  department_id TEXT,
  email_address TEXT NOT NULL,
  provider_preset TEXT NOT NULL DEFAULT 'custom',
  protocol TEXT NOT NULL CHECK (protocol IN ('imap', 'pop3')),
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  use_tls INTEGER NOT NULL DEFAULT 1,
  username TEXT NOT NULL,
  auth_secret_enc TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT 'INBOX',
  poll_interval_minutes INTEGER NOT NULL DEFAULT 0,
  max_fetch_per_sync INTEGER NOT NULL DEFAULT 20,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_sync_at TEXT,
  last_sync_status TEXT,
  last_sync_error TEXT,
  last_sync_count INTEGER NOT NULL DEFAULT 0,
  last_imap_uid INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mailboxes_owner_scope
  ON mailboxes(scope, owner_user_id, enabled);

CREATE INDEX IF NOT EXISTS idx_mailboxes_company_dept
  ON mailboxes(scope, department_id, enabled);

CREATE TABLE IF NOT EXISTS mailbox_seen_messages (
  mailbox_id TEXT NOT NULL,
  message_uid TEXT NOT NULL,
  message_id TEXT,
  signal_id TEXT,
  received_at TEXT,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (mailbox_id, message_uid),
  FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_mailbox_seen_msgid
  ON mailbox_seen_messages(mailbox_id, message_id);
