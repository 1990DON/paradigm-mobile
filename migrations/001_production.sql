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

ALTER TABLE users FORCE ROW LEVEL SECURITY;
ALTER TABLE nodes FORCE ROW LEVEL SECURITY;
ALTER TABLE node_registry FORCE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE observations FORCE ROW LEVEL SECURITY;
ALTER TABLE events FORCE ROW LEVEL SECURITY;
ALTER TABLE xp_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE http_replays FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'paradigm_runtime'
      AND rolcanlogin
      AND NOT rolsuper
      AND NOT rolcreatedb
      AND NOT rolcreaterole
      AND NOT rolreplication
      AND NOT rolbypassrls
  ) OR EXISTS (
    SELECT 1
    FROM pg_roles elevated
    WHERE elevated.rolbypassrls
      AND pg_has_role('paradigm_runtime', elevated.rolname, 'USAGE')
  ) OR EXISTS (
    SELECT 1
    FROM pg_auth_members membership
    JOIN pg_roles runtime ON runtime.oid = membership.member
    WHERE runtime.rolname = 'paradigm_runtime'
  ) THEN
    RAISE EXCEPTION 'paradigm_runtime must be a standalone non-administrative login without RLS bypass';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'paradigm_node_admin'
      AND rolcanlogin
      AND NOT rolsuper
      AND NOT rolcreatedb
      AND NOT rolcreaterole
      AND NOT rolreplication
      AND NOT rolbypassrls
  ) OR EXISTS (
    SELECT 1
    FROM pg_roles elevated
    WHERE elevated.rolbypassrls
      AND pg_has_role('paradigm_node_admin', elevated.rolname, 'USAGE')
  ) OR EXISTS (
    SELECT 1
    FROM pg_auth_members membership
    JOIN pg_roles node_admin ON node_admin.oid = membership.member
    WHERE node_admin.rolname = 'paradigm_node_admin'
  ) THEN
    RAISE EXCEPTION 'paradigm_node_admin must be a standalone non-administrative login without RLS bypass';
  END IF;
END
$$;

REVOKE CREATE ON SCHEMA public
FROM PUBLIC, anon, authenticated, paradigm_runtime, paradigm_node_admin;

REVOKE ALL ON TABLE
  users,
  nodes,
  node_registry,
  sessions,
  observations,
  events,
  xp_entries,
  http_replays,
  schema_version
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE
  users,
  nodes,
  node_registry,
  sessions,
  observations,
  events,
  xp_entries,
  http_replays,
  schema_version
FROM paradigm_runtime, paradigm_node_admin;

GRANT SELECT ON TABLE users, sessions, observations, events, xp_entries
TO authenticated;

GRANT USAGE ON SCHEMA public TO paradigm_runtime;

DO $$
BEGIN
  IF current_user IN ('paradigm_runtime', 'paradigm_node_admin') OR
     NOT has_schema_privilege(current_user, 'public', 'CREATE WITH GRANT OPTION') OR
     NOT has_schema_privilege(current_user, 'auth', 'USAGE') OR
     to_regprocedure('auth.uid()') IS NULL OR
     NOT has_function_privilege(current_user, 'auth.uid()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Migration principal cannot safely create the Paradigm auth bridge';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.paradigm_auth_uid()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT auth.uid()
$function$;

REVOKE ALL ON FUNCTION public.paradigm_auth_uid()
FROM PUBLIC, anon, authenticated, paradigm_runtime, paradigm_node_admin;

DO $$
DECLARE
  role_to_revoke name;
BEGIN
  FOR role_to_revoke IN
    SELECT rolname
    FROM pg_roles
    WHERE rolname NOT IN (current_user, 'paradigm_runtime')
  LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION public.paradigm_auth_uid() FROM %I',
      role_to_revoke
    );
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION public.paradigm_auth_uid()
TO paradigm_runtime;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_roles owner ON owner.oid = p.proowner
    WHERE p.oid = 'public.paradigm_auth_uid()'::regprocedure
      AND owner.rolname = current_user
      AND owner.rolname NOT IN ('paradigm_runtime', 'paradigm_node_admin')
      AND p.prosecdef
      AND p.pronargs = 0
      AND p.prorettype = 'uuid'::regtype
      AND p.proconfig @> ARRAY['search_path=""']::text[]
      AND regexp_replace(p.prosrc, '[[:space:]]', '', 'g') = 'SELECTauth.uid()'
      AND has_function_privilege('paradigm_runtime', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('paradigm_node_admin', p.oid, 'EXECUTE')
      AND NOT EXISTS (
        SELECT 1
        FROM aclexplode(p.proacl) acl
        WHERE acl.privilege_type = 'EXECUTE'
          AND acl.grantee NOT IN (
            p.proowner,
            (SELECT oid FROM pg_roles WHERE rolname = 'paradigm_runtime')
          )
      )
  ) THEN
    RAISE EXCEPTION 'Paradigm auth bridge owner, definition, or execution grants are invalid';
  END IF;
END
$$;

GRANT SELECT ON TABLE schema_version, nodes, node_registry
TO paradigm_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE users, sessions
TO paradigm_runtime;
GRANT SELECT, INSERT ON TABLE observations, events, xp_entries, http_replays
TO paradigm_runtime;

GRANT USAGE ON SCHEMA public TO paradigm_node_admin;
GRANT SELECT, INSERT, UPDATE ON TABLE nodes, node_registry
TO paradigm_node_admin;

DROP POLICY IF EXISTS users_select_own ON users;
CREATE POLICY users_select_own
  ON users FOR SELECT TO authenticated
  USING (id = (SELECT auth.uid()::text));

DROP POLICY IF EXISTS users_runtime_select_own ON users;
CREATE POLICY users_runtime_select_own
  ON users FOR SELECT TO paradigm_runtime
  USING (id = (SELECT public.paradigm_auth_uid()::text));

DROP POLICY IF EXISTS users_runtime_insert_own ON users;
CREATE POLICY users_runtime_insert_own
  ON users FOR INSERT TO paradigm_runtime
  WITH CHECK (id = (SELECT public.paradigm_auth_uid()::text));

DROP POLICY IF EXISTS users_runtime_update_own ON users;
CREATE POLICY users_runtime_update_own
  ON users FOR UPDATE TO paradigm_runtime
  USING (id = (SELECT public.paradigm_auth_uid()::text))
  WITH CHECK (id = (SELECT public.paradigm_auth_uid()::text));

DROP POLICY IF EXISTS sessions_select_own ON sessions;
CREATE POLICY sessions_select_own
  ON sessions FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()::text));

DROP POLICY IF EXISTS sessions_runtime_select_own ON sessions;
CREATE POLICY sessions_runtime_select_own
  ON sessions FOR SELECT TO paradigm_runtime
  USING (user_id = (SELECT public.paradigm_auth_uid()::text));

DROP POLICY IF EXISTS sessions_runtime_insert_own ON sessions;
CREATE POLICY sessions_runtime_insert_own
  ON sessions FOR INSERT TO paradigm_runtime
  WITH CHECK (user_id = (SELECT public.paradigm_auth_uid()::text));

DROP POLICY IF EXISTS sessions_runtime_update_own ON sessions;
CREATE POLICY sessions_runtime_update_own
  ON sessions FOR UPDATE TO paradigm_runtime
  USING (user_id = (SELECT public.paradigm_auth_uid()::text))
  WITH CHECK (user_id = (SELECT public.paradigm_auth_uid()::text));

DROP POLICY IF EXISTS observations_select_own ON observations;
CREATE POLICY observations_select_own
  ON observations FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = observations.session_id
        AND sessions.user_id = (SELECT auth.uid()::text)
    )
  );

DROP POLICY IF EXISTS observations_runtime_select_own ON observations;
CREATE POLICY observations_runtime_select_own
  ON observations FOR SELECT TO paradigm_runtime
  USING (
    user_id = (SELECT public.paradigm_auth_uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = observations.session_id
        AND sessions.user_id = (SELECT public.paradigm_auth_uid()::text)
    )
  );

DROP POLICY IF EXISTS observations_runtime_insert_own ON observations;
CREATE POLICY observations_runtime_insert_own
  ON observations FOR INSERT TO paradigm_runtime
  WITH CHECK (
    user_id = (SELECT public.paradigm_auth_uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = observations.session_id
        AND sessions.user_id = (SELECT public.paradigm_auth_uid()::text)
    )
  );

DROP POLICY IF EXISTS events_select_own ON events;
CREATE POLICY events_select_own
  ON events FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = events.session_id
        AND sessions.user_id = (SELECT auth.uid()::text)
    )
  );

DROP POLICY IF EXISTS events_runtime_select_own ON events;
CREATE POLICY events_runtime_select_own
  ON events FOR SELECT TO paradigm_runtime
  USING (
    user_id = (SELECT public.paradigm_auth_uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = events.session_id
        AND sessions.user_id = (SELECT public.paradigm_auth_uid()::text)
    )
  );

DROP POLICY IF EXISTS events_runtime_insert_own ON events;
CREATE POLICY events_runtime_insert_own
  ON events FOR INSERT TO paradigm_runtime
  WITH CHECK (
    user_id = (SELECT public.paradigm_auth_uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = events.session_id
        AND sessions.user_id = (SELECT public.paradigm_auth_uid()::text)
    )
  );

DROP POLICY IF EXISTS xp_entries_select_own ON xp_entries;
CREATE POLICY xp_entries_select_own
  ON xp_entries FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = xp_entries.session_id
        AND sessions.user_id = (SELECT auth.uid()::text)
    )
  );

DROP POLICY IF EXISTS xp_entries_runtime_select_own ON xp_entries;
CREATE POLICY xp_entries_runtime_select_own
  ON xp_entries FOR SELECT TO paradigm_runtime
  USING (
    user_id = (SELECT public.paradigm_auth_uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = xp_entries.session_id
        AND sessions.user_id = (SELECT public.paradigm_auth_uid()::text)
    )
  );

DROP POLICY IF EXISTS xp_entries_runtime_insert_own ON xp_entries;
CREATE POLICY xp_entries_runtime_insert_own
  ON xp_entries FOR INSERT TO paradigm_runtime
  WITH CHECK (
    user_id = (SELECT public.paradigm_auth_uid()::text)
    AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.id = xp_entries.session_id
        AND sessions.user_id = (SELECT public.paradigm_auth_uid()::text)
    )
  );

DROP POLICY IF EXISTS http_replays_runtime_select_own ON http_replays;
CREATE POLICY http_replays_runtime_select_own
  ON http_replays FOR SELECT TO paradigm_runtime
  USING (user_id = (SELECT public.paradigm_auth_uid()::text));

DROP POLICY IF EXISTS http_replays_runtime_insert_own ON http_replays;
CREATE POLICY http_replays_runtime_insert_own
  ON http_replays FOR INSERT TO paradigm_runtime
  WITH CHECK (user_id = (SELECT public.paradigm_auth_uid()::text));

DROP POLICY IF EXISTS nodes_runtime_select ON nodes;
CREATE POLICY nodes_runtime_select
  ON nodes FOR SELECT TO paradigm_runtime
  USING (true);

DROP POLICY IF EXISTS node_registry_runtime_select ON node_registry;
CREATE POLICY node_registry_runtime_select
  ON node_registry FOR SELECT TO paradigm_runtime
  USING (true);

DROP POLICY IF EXISTS nodes_admin_select ON nodes;
CREATE POLICY nodes_admin_select
  ON nodes FOR SELECT TO paradigm_node_admin
  USING (true);

DROP POLICY IF EXISTS nodes_admin_insert ON nodes;
CREATE POLICY nodes_admin_insert
  ON nodes FOR INSERT TO paradigm_node_admin
  WITH CHECK (true);

DROP POLICY IF EXISTS nodes_admin_update ON nodes;
CREATE POLICY nodes_admin_update
  ON nodes FOR UPDATE TO paradigm_node_admin
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS node_registry_admin_select ON node_registry;
CREATE POLICY node_registry_admin_select
  ON node_registry FOR SELECT TO paradigm_node_admin
  USING (true);

DROP POLICY IF EXISTS node_registry_admin_insert ON node_registry;
CREATE POLICY node_registry_admin_insert
  ON node_registry FOR INSERT TO paradigm_node_admin
  WITH CHECK (true);

DROP POLICY IF EXISTS node_registry_admin_update ON node_registry;
CREATE POLICY node_registry_admin_update
  ON node_registry FOR UPDATE TO paradigm_node_admin
  USING (true)
  WITH CHECK (true);

INSERT INTO schema_version(version) VALUES (1) ON CONFLICT (version) DO NOTHING;
