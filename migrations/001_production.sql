CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  record_json JSONB NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  record_json JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS node_registry (
  id TEXT PRIMARY KEY REFERENCES nodes(id),
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('walking','presence','participation','mixed')),
  verification_status TEXT NOT NULL CHECK (verification_status IN ('unverified','verified')),
  geographic_source TEXT NOT NULL,
  provenance TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  updated_at BIGINT NOT NULL,
  record_json JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  lifecycle TEXT NOT NULL CHECK (lifecycle IN ('created','active','completed')),
  activity_json JSONB NOT NULL,
  started_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_started_idx ON sessions(user_id, started_at, id);

CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  session_id TEXT NOT NULL REFERENCES sessions(id),
  observed_at BIGINT NOT NULL,
  record_json JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS observations_session_time_idx ON observations(session_id, observed_at, id);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  session_id TEXT NOT NULL REFERENCES sessions(id),
  occurred_at BIGINT NOT NULL,
  record_json JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS events_session_time_idx ON events(session_id, occurred_at, id);

CREATE TABLE IF NOT EXISTS xp_entries (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  session_id TEXT NOT NULL REFERENCES sessions(id),
  category TEXT NOT NULL CHECK (category IN ('walking','presence','participation')),
  economy_scope TEXT NOT NULL,
  economy_version TEXT NOT NULL,
  awarded_at BIGINT NOT NULL,
  record_json JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS xp_entries_user_time_idx ON xp_entries(user_id, awarded_at, id);

CREATE TABLE IF NOT EXISTS http_replays (
  replay_key TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  route TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (replay_key, user_id, route)
);

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE node_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE xp_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE http_replays ENABLE ROW LEVEL SECURITY;

INSERT INTO schema_version(version) VALUES (1) ON CONFLICT (version) DO NOTHING;
