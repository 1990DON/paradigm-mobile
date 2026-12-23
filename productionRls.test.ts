import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const postgresImage =
  'postgres@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325';
const aliceId = '11111111-1111-4111-8111-111111111111';
const bobId = '22222222-2222-4222-8222-222222222222';
const userTables = ['users', 'sessions', 'observations', 'events', 'xp_entries'];
const protectedTables = [
  ...userTables,
  'nodes',
  'node_registry',
  'http_replays',
  'schema_version',
];
const rlsTables = [
  'users',
  'nodes',
  'node_registry',
  'sessions',
  'observations',
  'events',
  'xp_entries',
  'http_replays',
];
const tlsAndDatabaseEnvironment = [
  'PATH',
  'HOME',
  'USER',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'XDG_RUNTIME_DIR',
];

type DockerResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

function createDockerEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
  for (const key of tlsAndDatabaseEnvironment) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  return environment;
}

function invokeDocker(args: string[], input?: string, timeout = 120_000): DockerResult {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: createDockerEnvironment(),
    input,
    maxBuffer: 4 * 1024 * 1024,
    timeout,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

function runDocker(args: string[], input?: string, timeout = 120_000): string {
  const result = invokeDocker(args, input, timeout);
  if (result.error || result.status !== 0) {
    const diagnostic = result.error?.message ?? (
      result.stderr.trim() || result.stdout.trim() || `exit code ${result.status}`
    );
    throw new Error(`Docker ${args[0]} failed: ${diagnostic.slice(0, 1500)}`);
  }
  return result.stdout.trim();
}

function runSql(containerName: string, sql: string): string {
  return runDocker([
    'exec',
    '-i',
    containerName,
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'postgres',
    '-d',
    'paradigm_rls',
  ], sql);
}

async function waitForPostgres(containerName: string): Promise<void> {
  let lastDiagnostic = 'PostgreSQL did not report readiness.';
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = invokeDocker([
      'exec',
      containerName,
      'psql',
      '-XAt',
      '-U',
      'postgres',
      '-d',
      'paradigm_rls',
      '-c',
      'SELECT 1',
    ], undefined, 5_000);
    if (!result.error && result.status === 0 && result.stdout.trim() === '1') return;
    lastDiagnostic = result.error?.message ?? (
      result.stderr.trim() || result.stdout.trim() || lastDiagnostic
    );
    await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  throw new Error(`Disposable PostgreSQL did not become ready: ${lastDiagnostic}`);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const bootstrapSql = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE ROLE paradigm_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE paradigm_node_admin LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
GRANT USAGE ON SCHEMA auth, public TO anon, authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;
GRANT USAGE ON SCHEMA public TO paradigm_runtime;
GRANT USAGE ON SCHEMA public TO paradigm_node_admin;
`;

const fixtureSql = `
INSERT INTO users(id,record_json,created_at,updated_at) VALUES
  ('${aliceId}','{}',1,1),
  ('${bobId}','{}',2,2);
INSERT INTO nodes(id,record_json) VALUES ('test-node','{}');
INSERT INTO node_registry(
  id,name,category,verification_status,geographic_source,provenance,version,updated_at,record_json
) VALUES (
  'test-node','Local test node','walking','verified',
  'local fixture','RLS integration fixture',1,1,'{}'
);
INSERT INTO sessions(id,user_id,lifecycle,activity_json,started_at) VALUES
  ('session-a','${aliceId}','completed','{}',10),
  ('session-b','${bobId}','completed','{}',20);
INSERT INTO observations(id,idempotency_key,user_id,session_id,observed_at,record_json) VALUES
  ('observation-a','idem-observation-a','${aliceId}','session-a',11,'{}'),
  ('observation-cross-session','idem-observation-cross-session','${aliceId}','session-b',12,'{}'),
  ('observation-b','idem-observation-b','${bobId}','session-b',21,'{}');
INSERT INTO events(id,idempotency_key,user_id,session_id,occurred_at,record_json) VALUES
  ('event-a','idem-event-a','${aliceId}','session-a',13,'{}'),
  ('event-cross-session','idem-event-cross-session','${aliceId}','session-b',14,'{}'),
  ('event-b','idem-event-b','${bobId}','session-b',22,'{}');
INSERT INTO xp_entries(
  id,idempotency_key,user_id,session_id,category,economy_scope,economy_version,awarded_at,record_json
) VALUES
  ('xp-a','idem-xp-a','${aliceId}','session-a','walking','stage6-test','fixture-v1',15,'{"amount":1}'),
  ('xp-cross-session','idem-xp-cross-session','${aliceId}','session-b','walking','stage6-test','fixture-v1',16,'{"amount":1}'),
  ('xp-b','idem-xp-b','${bobId}','session-b','walking','stage6-test','fixture-v1',23,'{"amount":1}');
INSERT INTO http_replays(replay_key,user_id,route,request_hash,response_status,response_json) VALUES
  ('replay-a','${aliceId}','POST /fixture','hash-a',200,'{}'),
  ('replay-b','${bobId}','POST /fixture','hash-b',200,'{}');
`;

const catalogAssertions = `
DO $$
DECLARE
  table_name text;
  role_name text;
  privilege_name text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('anon','authenticated')
      AND (rolcanlogin OR rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'A client role unexpectedly has login, superuser, or BYPASSRLS';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('paradigm_runtime','paradigm_node_admin')
      AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR
           rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'A runtime role has unexpected administrative or RLS-bypass privileges';
  END IF;
  IF has_schema_privilege('paradigm_runtime','public','CREATE') OR
     has_schema_privilege('paradigm_node_admin','public','CREATE') THEN
    RAISE EXCEPTION 'An application role can create objects in the public schema';
  END IF;
  IF has_schema_privilege('paradigm_runtime','auth','USAGE') OR
     NOT has_schema_privilege('authenticated','auth','USAGE') OR
     NOT has_function_privilege('authenticated','auth.uid()','EXECUTE') THEN
    RAISE EXCEPTION 'Auth schema access does not match the Supabase role boundary';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_roles owner ON owner.oid = p.proowner
    WHERE p.oid = 'public.paradigm_auth_uid()'::regprocedure
      AND owner.rolname = current_user
      AND owner.rolname NOT IN ('paradigm_runtime','paradigm_node_admin')
      AND p.prosecdef
      AND p.pronargs = 0
      AND p.prorettype = 'uuid'::regtype
      AND p.proconfig @> ARRAY['search_path=""']::text[]
      AND regexp_replace(p.prosrc, '[[:space:]]', '', 'g') = 'SELECTauth.uid()'
      AND has_function_privilege('paradigm_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
      AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
      AND NOT has_function_privilege('paradigm_node_admin',p.oid,'EXECUTE')
      AND NOT has_function_privilege('service_role',p.oid,'EXECUTE')
      AND NOT EXISTS (
        SELECT 1 FROM aclexplode(p.proacl) acl
        WHERE acl.grantee=0 AND acl.privilege_type='EXECUTE'
      )
  ) THEN
    RAISE EXCEPTION 'Auth bridge ownership, search_path, definition, or grants are unsafe';
  END IF;
  IF pg_has_role('anon','postgres','MEMBER') OR
     pg_has_role('authenticated','postgres','MEMBER') OR
     pg_has_role('paradigm_runtime','postgres','MEMBER') OR
     pg_has_role('paradigm_node_admin','postgres','MEMBER') THEN
    RAISE EXCEPTION 'A client role unexpectedly inherits the table-owner role';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_roles elevated
    WHERE elevated.rolbypassrls
      AND (
        pg_has_role('paradigm_runtime', elevated.rolname, 'USAGE') OR
        pg_has_role('paradigm_node_admin', elevated.rolname, 'USAGE')
      )
  ) THEN
    RAISE EXCEPTION 'A restricted role inherits a BYPASSRLS role';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_roles runtime
    JOIN pg_roles elevated ON elevated.rolbypassrls
    WHERE runtime.rolname IN ('paradigm_runtime','paradigm_node_admin')
      AND runtime.oid <> elevated.oid
      AND pg_has_role(runtime.oid, elevated.oid, 'USAGE')
  ) THEN
    RAISE EXCEPTION 'A restricted role inherits a BYPASSRLS role through its role OID';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_auth_members membership
    JOIN pg_roles restricted ON restricted.oid = membership.member
    WHERE restricted.rolname IN ('paradigm_runtime','paradigm_node_admin')
  ) THEN
    RAISE EXCEPTION 'A restricted role unexpectedly inherits another role';
  END IF;
  FOREACH table_name IN ARRAY ARRAY['${userTables.join("','")}'] LOOP
    IF NOT has_table_privilege('authenticated','public.' || quote_ident(table_name),'SELECT') THEN
      RAISE EXCEPTION 'authenticated lacks intended SELECT on %', table_name;
    END IF;
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['${rlsTables.join("','")}'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class
            WHERE oid=('public.' || quote_ident(table_name))::regclass) THEN
      RAISE EXCEPTION 'RLS is not enabled on %', table_name;
    END IF;
    IF NOT (SELECT relforcerowsecurity FROM pg_class
            WHERE oid=('public.' || quote_ident(table_name))::regclass) THEN
      RAISE EXCEPTION 'FORCE RLS is not enabled on %', table_name;
    END IF;
  END LOOP;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH table_name IN ARRAY ARRAY['${protectedTables.join("','")}'] LOOP
      IF role_name = 'anon' AND
         has_table_privilege(role_name,'public.' || quote_ident(table_name),'SELECT') THEN
        RAISE EXCEPTION 'anon unexpectedly has SELECT on %', table_name;
      END IF;
      IF role_name = 'authenticated' AND table_name NOT IN ('${userTables.join("','")}') AND
         has_table_privilege(role_name,'public.' || quote_ident(table_name),'SELECT') THEN
        RAISE EXCEPTION 'authenticated unexpectedly has SELECT on %', table_name;
      END IF;
      FOREACH privilege_name IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
        IF has_table_privilege(role_name,'public.' || quote_ident(table_name),privilege_name) THEN
          RAISE EXCEPTION '% unexpectedly has % on %', role_name, privilege_name, table_name;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['${userTables.join("','")}','http_replays'] LOOP
    IF NOT has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'SELECT') THEN
      RAISE EXCEPTION 'Runtime lacks SELECT on %', table_name;
    END IF;
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['users','sessions'] LOOP
    IF NOT has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'INSERT') OR
       NOT has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'UPDATE') THEN
      RAISE EXCEPTION 'Runtime lacks required user/session writes on %', table_name;
    END IF;
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['observations','events','xp_entries','http_replays'] LOOP
    IF NOT has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'INSERT') THEN
      RAISE EXCEPTION 'Runtime lacks required insert on %', table_name;
    END IF;
    IF has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'UPDATE') THEN
      RAISE EXCEPTION 'Runtime unexpectedly has UPDATE on %', table_name;
    END IF;
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['nodes','node_registry'] LOOP
    IF NOT has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'SELECT') OR
       has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'INSERT') OR
       has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'UPDATE') THEN
      RAISE EXCEPTION 'Runtime node access is not read-only on %', table_name;
    END IF;
    IF NOT has_table_privilege('paradigm_node_admin','public.' || quote_ident(table_name),'SELECT') OR
       NOT has_table_privilege('paradigm_node_admin','public.' || quote_ident(table_name),'INSERT') OR
       NOT has_table_privilege('paradigm_node_admin','public.' || quote_ident(table_name),'UPDATE') THEN
      RAISE EXCEPTION 'Node administrator lacks required registry privilege on %', table_name;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('paradigm_runtime','public.schema_version','SELECT') OR
     has_table_privilege('paradigm_runtime','public.schema_version','INSERT') THEN
    RAISE EXCEPTION 'Runtime schema_version access is not read-only';
  END IF;
  IF has_table_privilege('paradigm_node_admin','public.users','SELECT') OR
     has_table_privilege('paradigm_node_admin','public.sessions','SELECT') OR
     has_table_privilege('paradigm_node_admin','public.xp_entries','SELECT') THEN
    RAISE EXCEPTION 'Node administrator unexpectedly accesses user data';
  END IF;
  FOREACH table_name IN ARRAY ARRAY['${protectedTables.join("','")}'] LOOP
    IF has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'DELETE') OR
     has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'TRUNCATE') OR
     has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'REFERENCES') OR
     has_table_privilege('paradigm_runtime','public.' || quote_ident(table_name),'TRIGGER') THEN
    RAISE EXCEPTION 'Runtime has an unexpected destructive or administrative privilege on %', table_name;
    END IF;
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['users','sessions','observations','events','xp_entries','http_replays','schema_version'] LOOP
    IF has_table_privilege('paradigm_node_admin','public.' || quote_ident(table_name),'SELECT') OR
     has_table_privilege('paradigm_node_admin','public.' || quote_ident(table_name),'INSERT') OR
     has_table_privilege('paradigm_node_admin','public.' || quote_ident(table_name),'UPDATE') OR
     has_table_privilege('paradigm_node_admin','public.' || quote_ident(table_name),'DELETE') THEN
    RAISE EXCEPTION 'Node administrator has unexpected access to %', table_name;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM pg_class
    WHERE relnamespace='public'::regnamespace
      AND relname IN ('${protectedTables.join("','")}')
      AND pg_get_userbyid(relowner) <> 'postgres'
  ) OR EXISTS (
    SELECT 1 FROM pg_class
    WHERE relnamespace='public'::regnamespace
      AND relname IN ('${protectedTables.join("','")}')
      AND pg_get_userbyid(relowner) IN ('paradigm_runtime','paradigm_node_admin')
  ) THEN
    RAISE EXCEPTION 'Unexpected owner in fresh disposable database';
  END IF;
END
$$;
`;

const aliceAssertions = `
DO $$
DECLARE
  actual_count integer;
  table_name text;
  column_name text;
  insert_sql text;
  denied boolean;
BEGIN
  IF auth.uid()::text <> '${aliceId}' THEN RAISE EXCEPTION 'Alice claim was not resolved'; END IF;
  denied := false;
  BEGIN
    EXECUTE 'SELECT public.paradigm_auth_uid()';
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'authenticated unexpectedly executed the runtime auth bridge'; END IF;
  SELECT count(*) INTO actual_count FROM users;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM users WHERE id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Alice user-row isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM sessions;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM sessions WHERE user_id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Alice session isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM observations;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM observations WHERE user_id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Alice observation isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM events;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM events WHERE user_id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Alice event isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM xp_entries;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM xp_entries WHERE user_id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Alice XP isolation failed';
  END IF;
  SELECT count(*) INTO actual_count
    FROM sessions s
    JOIN observations o ON o.session_id=s.id
    JOIN events e ON e.session_id=s.id
    JOIN xp_entries x ON x.session_id=s.id
    WHERE s.user_id=auth.uid()::text
      AND o.user_id=auth.uid()::text
      AND e.user_id=auth.uid()::text
      AND x.user_id=auth.uid()::text;
  IF actual_count <> 1 THEN RAISE EXCEPTION 'Alice personal-history isolation failed'; END IF;

  FOREACH table_name IN ARRAY ARRAY['users','sessions','observations','events','xp_entries'] LOOP
    insert_sql := CASE table_name
      WHEN 'users' THEN 'INSERT INTO public.users(id,record_json,created_at,updated_at) VALUES (''33333333-3333-4333-8333-333333333333'',''{}'',0,0)'
      WHEN 'sessions' THEN 'INSERT INTO public.sessions(id,user_id,lifecycle,activity_json,started_at) VALUES (''fake-session'',''${aliceId}'',''created'',''{}'',0)'
      WHEN 'observations' THEN 'INSERT INTO public.observations(id,idempotency_key,user_id,session_id,observed_at,record_json) VALUES (''fake-observation'',''fake-observation-key'',''${aliceId}'',''session-a'',0,''{}'')'
      WHEN 'events' THEN 'INSERT INTO public.events(id,idempotency_key,user_id,session_id,occurred_at,record_json) VALUES (''fake-event'',''fake-event-key'',''${aliceId}'',''session-a'',0,''{}'')'
      ELSE 'INSERT INTO public.xp_entries(id,idempotency_key,user_id,session_id,category,economy_scope,economy_version,awarded_at,record_json) VALUES (''fake-xp'',''fake-xp-key'',''${aliceId}'',''session-a'',''walking'',''stage6-test'',''fixture-v1'',0,''{}'')'
    END;
    denied := false;
    BEGIN
      EXECUTE insert_sql;
    EXCEPTION WHEN insufficient_privilege THEN
      denied := true;
    END;
    IF NOT denied THEN RAISE EXCEPTION 'authenticated unexpectedly inserted into %', table_name; END IF;
  END LOOP;

  FOR table_name, column_name IN
    SELECT * FROM (VALUES
      ('users','updated_at'),
      ('sessions','lifecycle'),
      ('observations','observed_at'),
      ('events','occurred_at'),
      ('xp_entries','awarded_at')
    ) AS targets(table_name,column_name)
  LOOP
    denied := false;
    BEGIN
      EXECUTE format('UPDATE public.%I SET %I=%I WHERE false',table_name,column_name,column_name);
    EXCEPTION WHEN insufficient_privilege THEN
      denied := true;
    END;
    IF NOT denied THEN RAISE EXCEPTION 'authenticated unexpectedly updated %', table_name; END IF;
    denied := false;
    BEGIN
      EXECUTE format('DELETE FROM public.%I WHERE false',table_name);
    EXCEPTION WHEN insufficient_privilege THEN
      denied := true;
    END;
    IF NOT denied THEN RAISE EXCEPTION 'authenticated unexpectedly deleted from %', table_name; END IF;
  END LOOP;

  FOREACH table_name IN ARRAY ARRAY['nodes','node_registry','http_replays','schema_version'] LOOP
    denied := false;
    BEGIN
      EXECUTE format('SELECT 1 FROM public.%I',table_name);
    EXCEPTION WHEN insufficient_privilege THEN
      denied := true;
    END;
    IF NOT denied THEN RAISE EXCEPTION 'authenticated unexpectedly read %', table_name; END IF;
  END LOOP;
END
$$;
`;

const bobAssertions = `
DO $$
DECLARE
  actual_count integer;
BEGIN
  IF auth.uid()::text <> '${bobId}' THEN RAISE EXCEPTION 'Bob claim was not resolved'; END IF;
  SELECT count(*) INTO actual_count FROM users;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM users WHERE id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Bob user-row isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM sessions;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM sessions WHERE user_id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Bob session isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM observations;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM observations WHERE user_id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Bob observation isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM events;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM events WHERE user_id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Bob event isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM xp_entries;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM xp_entries WHERE user_id <> auth.uid()::text) THEN
    RAISE EXCEPTION 'Bob XP isolation failed';
  END IF;
END
$$;
`;

const runtimeAliceAssertions = `
DO $$
DECLARE
  actual_count integer;
  affected_rows integer;
  denied boolean;
BEGIN
  IF public.paradigm_auth_uid()::text <> '${aliceId}' THEN RAISE EXCEPTION 'Runtime Alice claim was not resolved'; END IF;
  denied := false;
  BEGIN
    EXECUTE 'SELECT auth.uid()';
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime unexpectedly has direct auth schema access'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members membership
    JOIN pg_roles role_entry ON role_entry.oid=membership.member
    WHERE role_entry.rolname=current_user
  ) THEN
    RAISE EXCEPTION 'Runtime role unexpectedly inherits another role';
  END IF;
  SELECT count(*) INTO actual_count FROM users;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM users WHERE id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime Alice user isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM sessions;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM sessions WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime Alice session isolation failed';
  END IF;
  IF (SELECT count(*) FROM nodes) <> 1 OR (SELECT count(*) FROM node_registry) <> 1 THEN
    RAISE EXCEPTION 'Runtime node reads failed';
  END IF;
  IF (SELECT count(*) FROM schema_version WHERE version = 1) <> 1 THEN
    RAISE EXCEPTION 'Runtime schema version read failed';
  END IF;

  INSERT INTO users(id,record_json,created_at,updated_at)
  VALUES ('${aliceId}','{}',1,3)
  ON CONFLICT(id) DO NOTHING;
  UPDATE users SET updated_at=4 WHERE id='${aliceId}';
  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  IF affected_rows <> 1 THEN RAISE EXCEPTION 'Runtime could not update its own user row'; END IF;
  UPDATE users SET updated_at=4 WHERE id='${bobId}';
  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  IF affected_rows <> 0 THEN RAISE EXCEPTION 'Runtime updated another user row'; END IF;

  INSERT INTO sessions(id,user_id,lifecycle,activity_json,started_at)
  VALUES ('runtime-session-a','${aliceId}','created','{}',30);
  UPDATE sessions SET lifecycle='active' WHERE id='runtime-session-a';
  INSERT INTO observations(id,idempotency_key,user_id,session_id,observed_at,record_json)
  VALUES ('runtime-observation-a','runtime-observation-a','${aliceId}','runtime-session-a',31,'{}');
  INSERT INTO events(id,idempotency_key,user_id,session_id,occurred_at,record_json)
  VALUES ('runtime-event-a','runtime-event-a','${aliceId}','runtime-session-a',32,'{}');
  INSERT INTO xp_entries(
    id,idempotency_key,user_id,session_id,category,economy_scope,economy_version,awarded_at,record_json
  ) VALUES (
    'runtime-xp-a','runtime-xp-a','${aliceId}','runtime-session-a',
    'walking','stage6-test','fixture-v1',33,'{"amount":1}'
  );
  INSERT INTO http_replays(
    replay_key,user_id,route,request_hash,response_status,response_json
  ) VALUES ('runtime-replay-a','${aliceId}','POST /test','hash',200,'{}');

  SELECT count(*) INTO actual_count FROM observations;
  IF actual_count <> 2 OR EXISTS (SELECT 1 FROM observations WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime observation access or persistence failed';
  END IF;
  SELECT count(*) INTO actual_count FROM events;
  IF actual_count <> 2 OR EXISTS (SELECT 1 FROM events WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime event access or persistence failed';
  END IF;
  SELECT count(*) INTO actual_count FROM xp_entries;
  IF actual_count <> 2 OR EXISTS (SELECT 1 FROM xp_entries WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime XP access or persistence failed';
  END IF;
  SELECT count(*) INTO actual_count FROM http_replays;
  IF actual_count <> 2 OR EXISTS (SELECT 1 FROM http_replays WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime replay isolation failed';
  END IF;

  denied := false;
  BEGIN
    INSERT INTO users(id,record_json,created_at,updated_at)
    VALUES ('${bobId}','{}',40,40);
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime fabricated another user row'; END IF;

  denied := false;
  BEGIN
    INSERT INTO sessions(id,user_id,lifecycle,activity_json,started_at)
    VALUES ('runtime-session-forged','${bobId}','created','{}',40);
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime fabricated another user session'; END IF;

  denied := false;
  BEGIN
    INSERT INTO xp_entries(
      id,idempotency_key,user_id,session_id,category,economy_scope,economy_version,awarded_at,record_json
    ) VALUES (
      'runtime-xp-forged','runtime-xp-forged','${bobId}','session-b',
      'walking','stage6-test','fixture-v1',40,'{}'
    );
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime fabricated another user XP entry'; END IF;

  denied := false;
  BEGIN
    INSERT INTO observations(id,idempotency_key,user_id,session_id,observed_at,record_json)
    VALUES ('runtime-observation-forged','runtime-observation-forged','${bobId}','session-b',40,'{}');
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime fabricated another user observation'; END IF;

  denied := false;
  BEGIN
    INSERT INTO events(id,idempotency_key,user_id,session_id,occurred_at,record_json)
    VALUES ('runtime-event-forged','runtime-event-forged','${bobId}','session-b',40,'{}');
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime fabricated another user event'; END IF;

  denied := false;
  BEGIN
    INSERT INTO observations(id,idempotency_key,user_id,session_id,observed_at,record_json)
    VALUES ('runtime-observation-cross-session','runtime-observation-cross-session','${aliceId}','session-b',40,'{}');
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime linked an observation to another user session'; END IF;

  denied := false;
  BEGIN
    INSERT INTO events(id,idempotency_key,user_id,session_id,occurred_at,record_json)
    VALUES ('runtime-event-cross-session','runtime-event-cross-session','${aliceId}','session-b',40,'{}');
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime linked an event to another user session'; END IF;

  denied := false;
  BEGIN
    INSERT INTO xp_entries(
      id,idempotency_key,user_id,session_id,category,economy_scope,economy_version,awarded_at,record_json
    ) VALUES (
      'runtime-xp-cross-session','runtime-xp-cross-session','${aliceId}','session-b',
      'walking','stage6-test','fixture-v1',40,'{}'
    );
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime linked an XP entry to another user session'; END IF;

  denied := false;
  BEGIN
    INSERT INTO http_replays(replay_key,user_id,route,request_hash,response_status,response_json)
    VALUES ('runtime-replay-forged','${bobId}','POST /forged','hash',200,'{}');
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime fabricated another user replay'; END IF;

  denied := false;
  BEGIN
    DELETE FROM sessions WHERE id='runtime-session-a';
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime unexpectedly deleted a session'; END IF;

  denied := false;
  BEGIN
    INSERT INTO nodes(id,record_json) VALUES ('forged-node','{}');
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Runtime unexpectedly wrote global node data'; END IF;
END
$$;
`;

const runtimeBobAssertions = `
DO $$
DECLARE
  actual_count integer;
BEGIN
  IF public.paradigm_auth_uid()::text <> '${bobId}' THEN RAISE EXCEPTION 'Runtime Bob claim was not resolved'; END IF;
  SELECT count(*) INTO actual_count FROM users;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM users WHERE id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime Bob user isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM sessions;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM sessions WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime Bob session isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM observations;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM observations WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime Bob observation isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM events;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM events WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime Bob event isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM xp_entries;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM xp_entries WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime Bob XP isolation failed';
  END IF;
  SELECT count(*) INTO actual_count FROM http_replays;
  IF actual_count <> 1 OR EXISTS (SELECT 1 FROM http_replays WHERE user_id <> public.paradigm_auth_uid()::text) THEN
    RAISE EXCEPTION 'Runtime Bob replay isolation failed';
  END IF;
END
$$;
`;

const nodeAdminAssertions = `
DO $$
DECLARE denied boolean := false;
BEGIN
  IF current_user <> 'paradigm_node_admin' THEN
    RAISE EXCEPTION 'Node administrator connection uses an unexpected role';
  END IF;
  IF has_function_privilege(current_user,'public.paradigm_auth_uid()','EXECUTE') THEN
    RAISE EXCEPTION 'Node administrator can execute the runtime auth bridge';
  END IF;
  BEGIN
    EXECUTE 'SELECT public.paradigm_auth_uid()';
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Node administrator unexpectedly executed the runtime auth bridge'; END IF;
  IF (SELECT count(*) FROM nodes) <> 1 OR (SELECT count(*) FROM node_registry) <> 1 THEN
    RAISE EXCEPTION 'Node administrator cannot read node data';
  END IF;
  UPDATE node_registry SET version=version+1 WHERE id='test-node';
  IF NOT FOUND THEN RAISE EXCEPTION 'Node administrator cannot update node registry'; END IF;
  BEGIN
    PERFORM 1 FROM users;
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'Node administrator read user data'; END IF;
END
$$;
`;

const anonymousAssertions = `
DO $$
DECLARE denied boolean := false;
BEGIN
  BEGIN
    PERFORM 1 FROM public.sessions;
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'anon unexpectedly read sessions'; END IF;
  denied := false;
  BEGIN
    EXECUTE 'SELECT public.paradigm_auth_uid()';
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'anon unexpectedly executed the runtime auth bridge'; END IF;
  denied := false;
  BEGIN
    INSERT INTO public.sessions(id,user_id,lifecycle,activity_json,started_at)
    VALUES ('anon-session','${aliceId}','created','{}',0);
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN RAISE EXCEPTION 'anon unexpectedly inserted a session'; END IF;
END
$$;
`;

async function wait(milliseconds: number): Promise<void> {
  await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function runProductionRlsTests(): Promise<void> {
  runDocker(['info', '--format', '{{.ServerVersion}}'], undefined, 15_000);
  const migration = readFileSync(
    resolve(process.cwd(), 'migrations/001_production.sql'),
    'utf8',
  );
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'paradigm-production-rls-'));
  const passwordFile = join(temporaryDirectory, 'postgres-password');
  const containerName = `paradigm-production-rls-${process.pid}-${randomBytes(6).toString('hex')}`;
  let primaryError: unknown;
  let cleanupError: Error | undefined;

  try {
    writeFileSync(passwordFile, randomBytes(32).toString('hex'), {
      flag: 'wx',
      mode: 0o600,
    });
    runDocker([
      'run',
      '--detach',
      '--rm',
      '--name',
      containerName,
      '--pull=missing',
      '--network',
      'none',
      '--tmpfs',
      '/var/lib/postgresql/data:rw,noexec,nosuid,size=256m',
      '--mount',
      `type=bind,source=${passwordFile},target=/run/secrets/postgres-password,readonly`,
      '--env',
      'POSTGRES_PASSWORD_FILE=/run/secrets/postgres-password',
      '--env',
      'POSTGRES_DB=paradigm_rls',
      postgresImage,
    ], undefined, 600_000);
    await waitForPostgres(containerName);
    const serverVersion = runDocker([
      'exec',
      containerName,
      'psql',
      '-XAt',
      '-U',
      'postgres',
      '-d',
      'paradigm_rls',
      '-c',
      'SHOW server_version',
    ]);
    assert(
      serverVersion.startsWith('17.'),
      `Expected PostgreSQL 17, received ${serverVersion}.`,
    );

    runSql(containerName, bootstrapSql);
    runSql(containerName, migration);
    runSql(containerName, fixtureSql);
    runSql(containerName, catalogAssertions);
    runSql(
      containerName,
      `BEGIN;
       SET LOCAL ROLE authenticated;
       SELECT set_config('request.jwt.claim.sub','${aliceId}',true);
       ${aliceAssertions}
       SELECT set_config('request.jwt.claim.sub','${bobId}',true);
       ${bobAssertions}
       ROLLBACK;`,
    );
    runSql(
      containerName,
      `BEGIN;
       SET LOCAL ROLE paradigm_runtime;
       SELECT set_config('request.jwt.claim.sub','${aliceId}',true);
       ${runtimeAliceAssertions}
       ROLLBACK;
       DO $$ BEGIN
         IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'User identity leaked after rollback'; END IF;
       END $$;
       BEGIN;
       SET LOCAL ROLE paradigm_runtime;
       SELECT set_config('request.jwt.claim.sub','${bobId}',true);
       ${runtimeBobAssertions}
       COMMIT;
       DO $$ BEGIN
         IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'User identity leaked after commit'; END IF;
       END $$;`,
    );
    runSql(
      containerName,
      `BEGIN;
       SET LOCAL ROLE paradigm_node_admin;
       ${nodeAdminAssertions}
       ROLLBACK;`,
    );
    runSql(
      containerName,
      `BEGIN;
       SET LOCAL ROLE anon;
       ${anonymousAssertions}
       ROLLBACK;`,
    );
    process.stdout.write(
      `PostgreSQL ${serverVersion}; network=none; no published ports.\n` +
      'Migration 001 applied to disposable PostgreSQL only.\n' +
      'PASS: non-owner runtime/node-admin roles, grants, RLS/FORCE RLS flags, and client restrictions.\n' +
      'PASS: runtime has no auth schema USAGE; bridge owner, search_path, body, and restricted EXECUTE grants verified.\n' +
      'PASS: distinct auth.uid() claim isolation for users, sessions, observations, events, XP, and personal history.\n' +
      'PASS: runtime writes only permitted user data; cross-user writes and node writes are denied.\n' +
      'PASS: node administrator can update nodes only and cannot read user data.\n' +
      'PASS: transaction-local identity is cleared after commit and rollback on a reused connection.\n' +
      'PASS: anon cannot read or fabricate user records.\n' +
      'NOTE: auth.uid() is a local shim for server-verified request.jwt.claim.sub; this is not Supabase JWT authentication.\n',
    );
  } catch (error) {
    primaryError = error;
  }

  const removal = invokeDocker(['rm', '--force', '--volumes', containerName]);
  if (
    (removal.error || removal.status !== 0) &&
    !/no such container|no such object/i.test(removal.stderr)
  ) {
    cleanupError = new Error(
      `Failed to remove disposable PostgreSQL container: ${
      removal.error?.message ?? (removal.stderr.trim() || `exit code ${removal.status}`)
      }`,
    );
  }
  try {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  } catch (error) {
    cleanupError = cleanupError
      ? new AggregateError([cleanupError, error], 'Temporary RLS test cleanup failed.')
      : new Error(`Failed to remove temporary RLS test files: ${String(error)}`);
  }

  if (primaryError && cleanupError) {
    throw new AggregateError([primaryError, cleanupError], 'RLS test and cleanup both failed.');
  }
  if (primaryError) throw primaryError;
  if (cleanupError) throw cleanupError;
}

void runProductionRlsTests().catch((error) => {
  process.stderr.write(
    `Production PostgreSQL RLS test failed: ${error instanceof Error ? error.stack : String(error)}\n`,
  );
  process.exitCode = 1;
});
