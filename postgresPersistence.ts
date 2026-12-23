import { Pool, PoolClient, PoolConfig } from 'pg';
import {
  ActivitySession,
  CanonicalEventRecord,
  LocationObservation,
  NodeRecord,
  UserRecord,
  XPEntry,
} from './canonicalDomain';
import {
  PersistenceSnapshot,
  ProcessingSession,
  SessionPersistenceTransaction,
} from './sessionProcessor';
import {
  BackendPersistence,
  HttpReplay,
  NodeRegistration,
  NodeRegistryEntry,
} from './backendPersistence';
import {
  assertConnectionStringDoesNotOverrideTls,
  createSecurePostgresSslOptions,
} from './postgresTls';

type JsonRow = { record_json: unknown };
type ConnectionConfig = PoolConfig | string;

const protectedTableNames = [
  'users',
  'nodes',
  'node_registry',
  'sessions',
  'observations',
  'events',
  'xp_entries',
  'http_replays',
  'schema_version',
];

function createPool(config: ConnectionConfig): Pool {
  if (typeof config === 'string') {
    assertConnectionStringDoesNotOverrideTls(config);
    return new Pool({
      connectionString: config,
      ssl: createSecurePostgresSslOptions(),
    });
  }
  if (config.connectionString) {
    assertConnectionStringDoesNotOverrideTls(config.connectionString);
  }
  return new Pool({
    ...config,
    ssl: createSecurePostgresSslOptions(config.ssl),
  });
}

function decode<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

async function loadSnapshot(client: PoolClient): Promise<PersistenceSnapshot> {
  const [users, nodes, sessions, observations, events, xpEntries] = await Promise.all([
    client.query<JsonRow>('SELECT record_json FROM users ORDER BY id'),
    client.query<JsonRow>('SELECT record_json FROM nodes ORDER BY id'),
    client.query<{ lifecycle: string; activity_json: unknown }>(
      'SELECT lifecycle, activity_json FROM sessions ORDER BY started_at, id',
    ),
    client.query<JsonRow>('SELECT record_json FROM observations ORDER BY observed_at, id'),
    client.query<JsonRow>('SELECT record_json FROM events ORDER BY occurred_at, id'),
    client.query<JsonRow>('SELECT record_json FROM xp_entries ORDER BY awarded_at, id'),
  ]);
  return {
    users: users.rows.map((row) => decode<UserRecord>(row.record_json)),
    nodes: nodes.rows.map((row) => decode<NodeRecord>(row.record_json)),
    sessions: sessions.rows.map((row) => ({
      lifecycle: row.lifecycle as ProcessingSession['lifecycle'],
      activity: decode<ActivitySession>(row.activity_json),
    })),
    observations: observations.rows.map((row) => decode<LocationObservation>(row.record_json)),
    events: events.rows.map((row) => decode<CanonicalEventRecord>(row.record_json)),
    xpEntries: xpEntries.rows.map((row) => decode<XPEntry>(row.record_json)),
  };
}

async function withUserTransaction<T>(
  pool: Pool,
  userId: string,
  work: (client: PoolClient) => Promise<T>,
  readOnly = false,
): Promise<T> {
  if (!userId) throw new Error('A verified user identity is required for PostgreSQL access.');
  const client = await pool.connect();
  let transactionOpen = false;
  let releaseError: Error | undefined;
  try {
    await client.query(readOnly
      ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
      : 'BEGIN ISOLATION LEVEL READ COMMITTED');
    transactionOpen = true;
    await client.query(
      "SELECT set_config('request.jwt.claim.sub', $1, true)",
      [userId],
    );
    const identity = await client.query<{ user_id: string | null }>(
      'SELECT public.paradigm_auth_uid()::text AS user_id',
    );
    if (identity.rows[0]?.user_id !== userId) {
      throw new Error('PostgreSQL auth.uid() did not match the verified request identity.');
    }
    const result = await work(client);
    await client.query('COMMIT');
    transactionOpen = false;
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        releaseError = rollbackError instanceof Error
          ? rollbackError
          : new Error(String(rollbackError));
        throw new AggregateError(
          [error, rollbackError],
          'PostgreSQL request transaction and rollback both failed.',
        );
      }
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

async function assertRestrictedRole(
  pool: Pool,
  expectedRole: 'paradigm_runtime' | 'paradigm_node_admin',
): Promise<void> {
  const result = await pool.query<{
    role_name: string;
    can_login: boolean;
    is_superuser: boolean;
    can_create_db: boolean;
    can_create_role: boolean;
    can_replicate: boolean;
    bypass_rls: boolean;
    inherits_bypass_role: boolean;
    inherits_other_application_role: boolean;
    inherits_any_role: boolean;
    inherits_table_owner: boolean;
    owns_application_table: boolean;
    can_create_in_public: boolean;
  }>(
    `SELECT r.rolname AS role_name,
            r.rolcanlogin AS can_login,
            r.rolsuper AS is_superuser,
            r.rolcreatedb AS can_create_db,
            r.rolcreaterole AS can_create_role,
            r.rolreplication AS can_replicate,
            r.rolbypassrls AS bypass_rls,
            EXISTS (
              SELECT 1
              FROM pg_roles elevated
              WHERE elevated.rolbypassrls
                AND elevated.oid <> r.oid
                AND pg_has_role(r.oid, elevated.oid, 'USAGE')
            ) AS inherits_bypass_role,
            CASE WHEN $2 = 'paradigm_runtime'
              THEN pg_has_role(r.oid, 'paradigm_node_admin', 'USAGE')
              ELSE pg_has_role(r.oid, 'paradigm_runtime', 'USAGE')
            END AS inherits_other_application_role,
            EXISTS (
              SELECT 1 FROM pg_auth_members membership
              WHERE membership.member = r.oid
            ) AS inherits_any_role,
            EXISTS (
              SELECT 1
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public'
                AND c.relname = ANY($1::text[])
                AND c.relowner <> r.oid
                AND pg_has_role(r.oid, c.relowner, 'USAGE')
            ) AS inherits_table_owner,
            EXISTS (
              SELECT 1
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public'
                AND c.relname = ANY($1::text[])
                AND c.relowner = r.oid
            ) AS owns_application_table,
            has_schema_privilege(r.rolname, 'public', 'CREATE') AS can_create_in_public
     FROM pg_roles r
     WHERE r.rolname = current_user`,
    [protectedTableNames, expectedRole],
  );
  const role = result.rows[0];
  if (!role || role.role_name !== expectedRole || !role.can_login ||
      role.is_superuser || role.can_create_db ||
      role.can_create_role || role.can_replicate || role.bypass_rls ||
      role.inherits_bypass_role || role.inherits_other_application_role ||
      role.inherits_any_role || role.inherits_table_owner ||
      role.owns_application_table || role.can_create_in_public) {
    throw new Error(
      `${expectedRole} must be the current non-owner login without administrative or RLS-bypass privileges.`,
    );
  }
}

export class PostgreSQLSessionPersistence implements BackendPersistence {
  readonly pool: Pool;
  readonly nodeAdminPool: Pool;

  constructor(config: ConnectionConfig, nodeAdminConfig: ConnectionConfig) {
    this.pool = createPool(config);
    this.nodeAdminPool = createPool(nodeAdminConfig);
  }

  async close(): Promise<void> {
    await Promise.all([this.pool.end(), this.nodeAdminPool.end()]);
  }

  async healthcheck(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async assertSchemaVersion(): Promise<void> {
    await assertRestrictedRole(this.pool, 'paradigm_runtime');
    await assertRestrictedRole(this.nodeAdminPool, 'paradigm_node_admin');
    const result = await this.pool.query<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    if (result.rows.length !== 1 || Number(result.rows[0].version) !== 1) {
      throw new Error('Production PostgreSQL schema is missing or unsupported; apply the checked-in migration.');
    }
  }

  async ensureUser(user: UserRecord): Promise<void> {
    await withUserTransaction(this.pool, user.id, async (client) => {
      await client.query(
        `INSERT INTO users(id,record_json,created_at,updated_at)
         VALUES ($1,$2::jsonb,$3,$4)
         ON CONFLICT(id) DO NOTHING`,
        [user.id, JSON.stringify(user), user.createdAt, user.updatedAt],
      );
    });
  }

  async seedLegacyNodes(nodes: readonly NodeRecord[], updatedAt: number): Promise<void> {
    const client = await this.nodeAdminPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(74299377)');
      for (const node of nodes) {
        await client.query(
          `INSERT INTO nodes(id,record_json) VALUES ($1,$2::jsonb)
           ON CONFLICT(id) DO NOTHING`,
          [node.id, JSON.stringify(node)],
        );
        const existing = await client.query(
          'SELECT id FROM node_registry WHERE id=$1',
          [node.id],
        );
        if (existing.rowCount === 0) {
          const category =
            node.id === 'court' ? 'participation'
              : node.id === 'transit' ? 'presence'
              : 'mixed';
          await client.query(
            `INSERT INTO node_registry(id,name,category,verification_status,geographic_source,provenance,version,updated_at,record_json)
             VALUES ($1,$2,$3,'unverified','legacy-prototype',
               'No independently reviewed geography is available.',1,$4,$5::jsonb)`,
            [node.id, node.name, category, updatedAt, JSON.stringify(node)],
          );
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Node seeding and rollback both failed.');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async listNodeRegistry(): Promise<NodeRegistryEntry[]> {
    const result = await this.pool.query(
      `SELECT id,name,category,verification_status,geographic_source,provenance,version,updated_at,record_json
       FROM node_registry ORDER BY name,id`,
    );
    return result.rows.map((row) => this.decodeNodeRegistry(row));
  }

  async getNodeRegistry(id: string): Promise<NodeRegistryEntry | null> {
    const result = await this.pool.query(
      `SELECT id,name,category,verification_status,geographic_source,provenance,version,updated_at,record_json
       FROM node_registry WHERE id=$1`,
      [id],
    );
    return result.rowCount ? this.decodeNodeRegistry(result.rows[0]) : null;
  }

  async registerNode(node: NodeRegistration, updatedAt: number): Promise<NodeRegistryEntry> {
    const client = await this.nodeAdminPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(74299377)');
      const current = await client.query<{ version: number }>(
        'SELECT version FROM node_registry WHERE id=$1 FOR UPDATE',
        [node.id],
      );
      const version = current.rowCount ? Number(current.rows[0].version) + 1 : 1;
      await client.query(
        `INSERT INTO nodes(id,record_json) VALUES ($1,$2::jsonb)
         ON CONFLICT(id) DO UPDATE SET record_json=EXCLUDED.record_json`,
        [node.id, JSON.stringify(node.canonical)],
      );
      await client.query(
        `INSERT INTO node_registry(id,name,category,verification_status,geographic_source,provenance,version,updated_at,record_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
         ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,category=EXCLUDED.category,
           verification_status=EXCLUDED.verification_status,
           geographic_source=EXCLUDED.geographic_source,provenance=EXCLUDED.provenance,
           version=EXCLUDED.version,updated_at=EXCLUDED.updated_at,record_json=EXCLUDED.record_json`,
        [
          node.id, node.name, node.category, node.verificationStatus,
          node.geographicSource, node.provenance, version, updatedAt,
          JSON.stringify(node.canonical),
        ],
      );
      await client.query('COMMIT');
      return { ...node, version, updatedAt };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Node registration and rollback both failed.');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async getHttpReplay(key: string, userId: string, route: string): Promise<HttpReplay | null> {
    return withUserTransaction(this.pool, userId, async (client) => {
      const result = await client.query(
        `SELECT replay_key,user_id,route,request_hash,response_status,response_json
         FROM http_replays WHERE replay_key=$1 AND user_id=$2 AND route=$3`,
        [key, userId, route],
      );
      if (!result.rowCount) return null;
      const row = result.rows[0];
      return {
        replayKey: String(row.replay_key),
        userId: String(row.user_id),
        route: String(row.route),
        requestHash: String(row.request_hash),
        responseStatus: Number(row.response_status),
        response: decode(row.response_json),
      };
    });
  }

  async saveHttpReplay(replay: HttpReplay): Promise<void> {
    await withUserTransaction(this.pool, replay.userId, async (client) => {
      await client.query(
        `INSERT INTO http_replays(replay_key,user_id,route,request_hash,response_status,response_json)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(replay_key,user_id,route) DO NOTHING`,
        [
          replay.replayKey, replay.userId, replay.route, replay.requestHash,
          replay.responseStatus, JSON.stringify(replay.response),
        ],
      );
    });
  }

  async acquireHttpReplayLock(
    key: string,
    userId: string,
    route: string,
  ): Promise<() => Promise<void>> {
    const client = await this.pool.connect();
    const lockKey = JSON.stringify([userId, route, key]);
    try {
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockKey]);
    } catch (error) {
      client.release(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      try {
        const result = await client.query<{ pg_advisory_unlock: boolean }>(
          'SELECT pg_advisory_unlock(hashtextextended($1, 0))',
          [lockKey],
        );
        if (result.rows[0]?.pg_advisory_unlock !== true) {
          throw new Error('PostgreSQL replay lock was not held at release time.');
        }
        client.release();
      } catch (error) {
        client.release(error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
    };
  }

  private decodeNodeRegistry(row: Record<string, unknown>): NodeRegistryEntry {
    return {
      id: String(row.id),
      name: String(row.name),
      category: String(row.category) as NodeRegistryEntry['category'],
      verificationStatus: String(row.verification_status) as NodeRegistryEntry['verificationStatus'],
      geographicSource: String(row.geographic_source),
      provenance: String(row.provenance),
      version: Number(row.version),
      updatedAt: Number(row.updated_at),
      canonical: decode<NodeRecord>(row.record_json),
    };
  }

  async snapshot(userId?: UserRecord['id']): Promise<PersistenceSnapshot> {
    if (!userId) throw new Error('A verified user identity is required for PostgreSQL snapshots.');
    return withUserTransaction(
      this.pool,
      userId,
      (client) => loadSnapshot(client),
      true,
    );
  }

  async transaction<T>(
    userId: UserRecord['id'],
    work: (transaction: SessionPersistenceTransaction) => T,
  ): Promise<T> {
    return withUserTransaction(this.pool, userId, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(74299377)');
      const staged = await loadSnapshot(client);
      const dirty = {
        users: new Map<string, UserRecord>(),
        nodes: new Map<string, NodeRecord>(),
        sessions: new Map<string, ProcessingSession>(),
        observations: new Map<string, LocationObservation>(),
        events: new Map<string, CanonicalEventRecord>(),
        xpEntries: new Map<string, XPEntry>(),
      };
      const transaction: SessionPersistenceTransaction = {
        snapshot: staged,
        saveUser: (user) => {
          staged.users = [...staged.users.filter((item) => item.id !== user.id), user];
          dirty.users.set(user.id, user);
        },
        saveNode: (node) => {
          staged.nodes = [...staged.nodes.filter((item) => item.id !== node.id), node];
          dirty.nodes.set(node.id, node);
        },
        saveSession: (session) => {
          staged.sessions = [...staged.sessions, session];
          dirty.sessions.set(session.activity.id, session);
        },
        replaceSession: (session) => {
          staged.sessions = staged.sessions.map((item) =>
            item.activity.id === session.activity.id ? session : item);
          dirty.sessions.set(session.activity.id, session);
        },
        saveObservation: (observation) => {
          staged.observations = [...staged.observations, observation];
          dirty.observations.set(observation.id, observation);
        },
        saveEvent: (event) => {
          staged.events = [...staged.events, event];
          dirty.events.set(event.id, event);
        },
        saveXPEntry: (entry) => {
          staged.xpEntries = [...staged.xpEntries, entry];
          dirty.xpEntries.set(entry.id, entry);
        },
      };

      const result = work(transaction);
      await this.flushChanges(client, dirty);
      return result;
    });
  }

  private async flushChanges(
    client: PoolClient,
    dirty: {
      users: Map<string, UserRecord>;
      nodes: Map<string, NodeRecord>;
      sessions: Map<string, ProcessingSession>;
      observations: Map<string, LocationObservation>;
      events: Map<string, CanonicalEventRecord>;
      xpEntries: Map<string, XPEntry>;
    },
  ): Promise<void> {
    for (const user of dirty.users.values()) {
      await client.query(
        `INSERT INTO users(id,record_json,created_at,updated_at)
         VALUES ($1,$2::jsonb,$3,$4)
         ON CONFLICT(id) DO UPDATE SET record_json=EXCLUDED.record_json,
           updated_at=EXCLUDED.updated_at`,
        [user.id, JSON.stringify(user), user.createdAt, user.updatedAt],
      );
    }
    for (const node of dirty.nodes.values()) {
      await client.query(
        `INSERT INTO nodes(id,record_json) VALUES ($1,$2::jsonb)
         ON CONFLICT(id) DO UPDATE SET record_json=EXCLUDED.record_json`,
        [node.id, JSON.stringify(node)],
      );
    }
    for (const session of dirty.sessions.values()) {
      await client.query(
        `INSERT INTO sessions(id,user_id,lifecycle,activity_json,started_at)
         VALUES ($1,$2,$3,$4::jsonb,$5)
         ON CONFLICT(id) DO UPDATE SET lifecycle=EXCLUDED.lifecycle,
           activity_json=EXCLUDED.activity_json`,
        [
          session.activity.id,
          session.activity.userId,
          session.lifecycle,
          JSON.stringify(session.activity),
          session.activity.startedAt,
        ],
      );
    }
    for (const observation of dirty.observations.values()) {
      await client.query(
        `INSERT INTO observations(id,idempotency_key,user_id,session_id,observed_at,record_json)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT(id) DO NOTHING`,
        [
          observation.id,
          observation.idempotencyKey,
          observation.userId,
          observation.sessionId,
          observation.observedAt,
          JSON.stringify(observation),
        ],
      );
    }
    for (const event of dirty.events.values()) {
      await client.query(
        `INSERT INTO events(id,idempotency_key,user_id,session_id,occurred_at,record_json)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT(id) DO NOTHING`,
        [
          event.id,
          event.idempotencyKey,
          event.userId,
          event.sessionId,
          event.occurredAt,
          JSON.stringify(event),
        ],
      );
    }
    for (const entry of dirty.xpEntries.values()) {
      await client.query(
        `INSERT INTO xp_entries(id,idempotency_key,user_id,session_id,category,economy_scope,economy_version,awarded_at,record_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
         ON CONFLICT(id) DO NOTHING`,
        [
          entry.id,
          entry.idempotencyKey,
          entry.userId,
          entry.source.activitySessionId,
          entry.category,
          entry.economyVersion.scope,
          entry.economyVersion.version,
          entry.awardedAt,
          JSON.stringify(entry),
        ],
      );
    }
  }
}
