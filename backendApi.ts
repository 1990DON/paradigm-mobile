import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  EXISTING_NODE_RECORDS,
  parseActivitySessionId,
  parseCanonicalEventId,
  parseCanonicalObservationId,
  CanonicalObservationId,
  parseNodeId,
  parseUserId,
  UserId,
  UserRecord,
  validateNodeRecord,
} from './canonicalDomain';
import { ScoringPipeline, STAGE6_BASELINE_WALKING_POLICY, UNDEFINED_PARTICIPATION_POLICY, UNDEFINED_PRESENCE_POLICY } from './scoringPipeline';
import { SessionProcessor } from './sessionProcessor';
import { SQLiteSessionPersistence } from './sqlitePersistence';
import { PostgreSQLSessionPersistence } from './postgresPersistence';
import { createSupabaseAccessTokenVerifier } from './supabaseAuth';
import {
  BackendPersistence,
  HttpReplay,
} from './backendPersistence';

export const DEFAULT_LOOPBACK_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 64 * 1024;

function json(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  response.statusCode = status;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('content-length', Buffer.byteLength(body));
  response.end(body);
}

function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let rejected = false;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        chunks.length = 0;
        reject(new Error('REQUEST_BODY_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (rejected) return;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        if (!text.trim()) return resolve({});
        const value = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          reject(new Error('INVALID_JSON_OBJECT'));
          return;
        }
        resolve(value as Record<string, unknown>);
      } catch (error) {
        reject(error instanceof Error && error.message === 'INVALID_JSON_OBJECT'
          ? error
          : new Error('INVALID_JSON'));
      }
    });
    request.on('error', () => reject(new Error('REQUEST_READ_FAILED')));
  });
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function isTrustedFixtureRequest(
  body: Record<string, unknown>,
  authMode: 'development' | 'supabase',
): boolean {
  if (authMode !== 'development') return false;
  const expected = process.env.PARADIGM_DEV_TRUSTED_FIXTURE;
  return Boolean(expected) &&
    typeof body.trustedFixture === 'string' &&
    safeTokenMatches(body.trustedFixture, expected);
}

function safeTokenMatches(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type BackendInstance = {
  persistence: BackendPersistence;
  processor: SessionProcessor;
  pipeline: ScoringPipeline;
  server: ReturnType<typeof createServer>;
};

export type DevelopmentBackend = BackendInstance;
export type BackendAuthentication =
  | { mode: 'development'; principal: UserRecord }
  | { mode: 'supabase'; verifyToken: (token: string) => Promise<UserId | null> };

export function createDevelopmentBackend(databaseFile: string): DevelopmentBackend {
  const persistence = new SQLiteSessionPersistence(databaseFile);
  const principalIdValue = parseUserId(
    process.env.PARADIGM_DEV_USER ?? 'dev-user',
  );
  if (!principalIdValue) throw new Error('Invalid development principal.');
  const now = Date.now();
  const principal: UserRecord = {
    id: principalIdValue,
    createdAt: now,
    updatedAt: now,
  };
  persistence.ensureUser(principal);
  persistence.seedLegacyNodes(EXISTING_NODE_RECORDS, now);
  return createBackendServer(persistence, { mode: 'development', principal }, 'sqlite-development-reference');
}

export async function createProductionBackend(
  databaseUrl: string,
  nodeAdminDatabaseUrl: string,
  supabaseUrl: string,
): Promise<BackendInstance> {
  const verifyToken = createSupabaseAccessTokenVerifier({
    supabaseUrl,
    nodeEnvironment: 'production',
  });
  const persistence = new PostgreSQLSessionPersistence(databaseUrl, nodeAdminDatabaseUrl);
  try {
    await persistence.assertSchemaVersion();
  } catch (error) {
    await persistence.close();
    throw error;
  }
  return createBackendServer(persistence, { mode: 'supabase', verifyToken }, 'supabase-postgresql');
}

export function createBackendServer(
  persistence: BackendPersistence,
  auth: BackendAuthentication,
  databaseKind: string,
): BackendInstance {
  const processor = new SessionProcessor(persistence);
  const pipeline = new ScoringPipeline(processor);
  const replayLocks = new Map<string, Promise<void>>();

  const server = createServer(async (request, response) => {
    const method = request.method ?? 'GET';
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (method === 'GET' && url.pathname === '/v1/health') {
      try {
        await persistence.healthcheck();
        json(response, 200, {
          status: 'ok',
          schemaVersion: auth.mode === 'development' ? 2 : 1,
          database: databaseKind,
        });
      } catch (error) {
        process.stderr.write(
          `Backend health check failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        json(response, 503, {
          status: 'unavailable',
          error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Backend persistence is unavailable.' },
        });
      }
      return;
    }

    let principalId: UserId;
    if (auth.mode === 'development') {
      const configuredToken = process.env.PARADIGM_DEV_TOKEN;
      if (!configuredToken) {
        json(response, 503, {
          error: { code: 'AUTH_NOT_CONFIGURED', message: 'Development API token is not configured.' },
        });
        return;
      }
      const suppliedToken = request.headers['x-api-key'];
      const token = Array.isArray(suppliedToken) ? suppliedToken[0] : suppliedToken;
      if (!token) {
        json(response, 401, {
          error: { code: 'AUTHENTICATION_REQUIRED', message: 'A development API token is required.' },
        });
        return;
      }
      if (!safeTokenMatches(token, configuredToken)) {
        json(response, 403, {
          error: { code: 'AUTHENTICATION_INVALID', message: 'Development API token is invalid.' },
        });
        return;
      }
      principalId = auth.principal.id;
    } else {
      const authorization = request.headers.authorization;
      const match = typeof authorization === 'string'
        ? authorization.match(/^Bearer ([^\s]+)$/)
        : null;
      if (!match) {
        json(response, 401, {
          error: { code: 'AUTHENTICATION_REQUIRED', message: 'A Supabase access token is required.' },
        });
        return;
      }
      try {
        const verifiedUserId = await auth.verifyToken(match[1]);
        if (!verifiedUserId) {
          json(response, 401, {
            error: { code: 'AUTHENTICATION_INVALID', message: 'Supabase access token is invalid.' },
          });
          return;
        }
        principalId = verifiedUserId;
        const now = Date.now();
        await persistence.ensureUser({
          id: principalId,
          createdAt: now,
          updatedAt: now,
        });
      } catch {
        json(response, 503, {
          error: { code: 'AUTHENTICATION_UNAVAILABLE', message: 'Identity verification is temporarily unavailable.' },
        });
        return;
      }
    }

    let body: Record<string, unknown> = {};
    try {
      if (method !== 'GET' && method !== 'DELETE') body = await readJson(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'INVALID_JSON';
      const status = message === 'REQUEST_BODY_TOO_LARGE' ? 413 : 400;
      json(response, status, {
        error: { code: message, message: message === 'REQUEST_BODY_TOO_LARGE'
          ? 'Request body exceeds the configured limit.'
          : 'Request body must be valid JSON.' },
      });
      return;
    }

    const replayKey = typeof body.idempotencyKey === 'string'
      ? body.idempotencyKey
      : null;
    const route = `${method} ${url.pathname}`;
    let replayRelease: (() => Promise<void>) | null = null;
    const releaseReplayResource = async (): Promise<boolean> => {
      try {
        await replayRelease?.();
        return true;
      } catch {
        return false;
      }
    };
    if (method !== 'GET' && replayKey) {
      const lockKey = JSON.stringify([principalId, route, replayKey]);
      const previous = replayLocks.get(lockKey) ?? Promise.resolve();
      await previous;
      let releaseReplayLock: (() => void) | undefined;
      const current = new Promise<void>((resolve) => {
        releaseReplayLock = resolve;
      });
      replayLocks.set(lockKey, current);
      let releaseStoreLock: (() => Promise<void>) | null = null;
      replayRelease = () => {
        releaseReplayLock?.();
        if (replayLocks.get(lockKey) === current) replayLocks.delete(lockKey);
        return releaseStoreLock ? releaseStoreLock() : Promise.resolve();
      };
      try {
        releaseStoreLock = await persistence.acquireHttpReplayLock(
          replayKey, principalId, route,
        );
      } catch {
        if (!await releaseReplayResource()) {
          json(response, 503, {
            error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Request replay lock could not be released.' },
          });
          return;
        }
        json(response, 503, {
          error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Request replay protection is temporarily unavailable.' },
        });
        return;
      }
      let existing: HttpReplay | null;
      try {
        existing = await persistence.getHttpReplay(replayKey, principalId, route);
      } catch {
        await releaseReplayResource();
        json(response, 503, {
          error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Request replay protection is temporarily unavailable.' },
        });
        return;
      }
      const requestHash = hash(body);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          const released = await releaseReplayResource();
          json(response, released ? 409 : 503, {
            error: released
              ? { code: 'IDEMPOTENCY_CONFLICT', message: 'Idempotency key was reused with a conflicting payload.' }
              : { code: 'PERSISTENCE_UNAVAILABLE', message: 'Request replay lock could not be released.' },
          });
          return;
        }
        if (!await releaseReplayResource()) {
          json(response, 503, {
            error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Request replay lock could not be released.' },
          });
          return;
        }
        json(response, existing.responseStatus, existing.response);
        return;
      }
    }

    let status = 200;
    let payload: unknown;
    try {
      const path = url.pathname;
      const sessionMatch = path.match(/^\/v1\/sessions\/([^/]+)(\/(activate|complete|score))?$/);
      if (method === 'GET' && path === '/v1/nodes') {
        payload = { nodes: await persistence.listNodeRegistry() };
        status = 200;
      } else if (method === 'GET' && path.startsWith('/v1/nodes/')) {
        const id = decodeURIComponent(path.slice('/v1/nodes/'.length));
        const node = await persistence.getNodeRegistry(id);
        if (!node) {
          status = 404;
          payload = { error: { code: 'NODE_NOT_FOUND', message: 'Node is not registered.' } };
        } else {
          status = 200;
          payload = { node };
        }
      } else if (method === 'POST' && path === '/v1/admin/nodes') {
        const adminToken = process.env.PARADIGM_ADMIN_TOKEN;
        const supplied = request.headers['x-admin-token'];
        const candidateToken = Array.isArray(supplied) ? supplied[0] : supplied;
        if (!adminToken || !candidateToken || !safeTokenMatches(candidateToken, adminToken)) {
          status = 401;
          payload = { error: { code: 'ADMIN_AUTHENTICATION_REQUIRED', message: 'A valid administrator token is required.' } };
        } else {
          const id = typeof body.id === 'string' ? parseNodeId(body.id) : null;
          const category = body.category;
          const source = body.geographicSource;
          const provenance = body.provenance;
          const canonical = body.canonical;
          if (!id || (category !== 'walking' && category !== 'presence' && category !== 'participation' && category !== 'mixed') ||
            typeof source !== 'string' || !source.trim() ||
            typeof provenance !== 'string' || !provenance.trim() ||
            !canonical) {
            status = 400;
            payload = { error: { code: 'INVALID_NODE_REGISTRATION', message: 'Node registration fields are invalid.' } };
          } else {
            const validation = validateNodeRecord(canonical);
            if (!validation.valid) {
              status = 400;
              payload = { error: { code: 'INVALID_NODE_GEOGRAPHY', errors: validation.errors } };
            } else {
              const record = validation.value;
              const node = await persistence.registerNode({
                id,
                name: record.name,
                category,
                verificationStatus: record.geography.verification,
                geographicSource: source,
                provenance,
                canonical: record,
              }, Date.now());
              status = 200;
              payload = { node };
            }
          }
        }
      } else if (method === 'POST' && path === '/v1/sessions') {
        const id = parseActivitySessionId(typeof body.id === 'string' ? body.id : '');
        const category = body.category;
        if (!id || (category !== 'walking' && category !== 'presence' && category !== 'participation')) {
          status = 400;
          payload = { error: { code: 'INVALID_SESSION', message: 'Session id and category are invalid.' } };
        } else {
          const startedAt = typeof body.startedAt === 'number' ? body.startedAt : Date.now();
          const nodeId = typeof body.nodeId === 'string' ? parseNodeId(body.nodeId) : null;
          const walking = category === 'walking' && body.walking && typeof body.walking === 'object'
            ? body.walking as { distanceMeters: number; distanceSource: 'simulated' | 'manual' | 'measured' }
            : undefined;
          if (walking?.distanceSource === 'measured' && !isTrustedFixtureRequest(body, auth.mode)) {
            status = 400;
            payload = { error: { code: 'MEASURED_EVIDENCE_NOT_AUTHORIZED', message: 'Measured walking evidence requires an explicitly configured trusted development fixture.' } };
          } else {
          const presence = category === 'presence' && nodeId ? { status: 'observed' as const } : undefined;
          const participation = category === 'participation' && nodeId &&
            body.participation && typeof body.participation === 'object'
            ? body.participation as { activityName: string; source: 'self_reported' | 'organized' }
            : undefined;
          const result = await processor.createSession({
            id, userId: principalId, category, startedAt, nodeId: nodeId ?? undefined,
            walking, presence, participation,
          });
          status = result.accepted ? 201 : 400;
          payload = result.accepted
            ? { session: result.value }
            : { error: { code: 'SESSION_REJECTED', message: 'Session could not be created.', errors: result.errors } };
          }
        }
      } else if (method === 'POST' && sessionMatch?.[3] === 'activate') {
        const id = parseActivitySessionId(decodeURIComponent(sessionMatch[1]));
        if (!id) throw new Error('INVALID_ID');
        const result = await processor.startSession(id, principalId);
        status = result.accepted ? 200 : 409;
        payload = result.accepted
          ? { session: result.value }
          : { error: { code: 'LIFECYCLE_REJECTED', errors: result.errors } };
      } else if (method === 'POST' && path === '/v1/observations') {
        const id = parseCanonicalObservationId(typeof body.id === 'string' ? body.id : '');
        const sessionId = parseActivitySessionId(typeof body.sessionId === 'string' ? body.sessionId : '');
        const nodeId = typeof body.nodeId === 'string' ? parseNodeId(body.nodeId) : undefined;
        const kind = body.kind;
        const observedAt = typeof body.observedAt === 'number' ? body.observedAt : NaN;
        if (!id || !sessionId || (kind !== 'walking' && kind !== 'presence' && kind !== 'participation') ||
          typeof body.idempotencyKey !== 'string') {
          status = 400;
          payload = { error: { code: 'INVALID_OBSERVATION', message: 'Observation fields are invalid.' } };
        } else {
          const result = await processor.acceptObservation({
            id, idempotencyKey: body.idempotencyKey, userId: principalId, sessionId,
            kind, nodeId: nodeId ?? undefined,
            observedAt,
            location: body.location && typeof body.location === 'object'
              ? body.location as { latitude: number; longitude: number } : undefined,
            evidenceStatus: body.evidenceStatus === 'verified' && isTrustedFixtureRequest(body, auth.mode) ? 'verified'
              : body.evidenceStatus === 'simulated' ? 'simulated' : 'unverified',
            source: typeof body.source === 'string' ? body.source : 'self_reported',
          });
          status = result.accepted ? 201 : 400;
          payload = result.accepted
            ? { observation: result.value }
            : { error: { code: 'OBSERVATION_REJECTED', errors: result.errors } };
        }
      } else if (method === 'POST' && path === '/v1/events') {
        const id = parseCanonicalEventId(typeof body.id === 'string' ? body.id : '');
        const sessionId = parseActivitySessionId(typeof body.sessionId === 'string' ? body.sessionId : '');
        const kind = body.kind;
        const observationIds = Array.isArray(body.observationIds)
          ? body.observationIds.map((value) => typeof value === 'string'
            ? parseCanonicalObservationId(value) : null)
          : [];
        const validObservationIds = observationIds.filter(
          (value): value is CanonicalObservationId => value !== null,
        );
        if (!id || !sessionId || validObservationIds.length !== observationIds.length ||
          (kind !== 'walking_observation' && kind !== 'presence_observation' && kind !== 'participation_observation') ||
          typeof body.idempotencyKey !== 'string') {
          status = 400;
          payload = { error: { code: 'INVALID_EVENT', message: 'Event fields are invalid.' } };
        } else {
          const nodeId = typeof body.nodeId === 'string' ? parseNodeId(body.nodeId) : undefined;
          const result = await processor.acceptEvent({
            id, idempotencyKey: body.idempotencyKey, userId: principalId, sessionId,
            kind, nodeId: nodeId ?? undefined,
            occurredAt: typeof body.occurredAt === 'number' ? body.occurredAt : NaN,
            evidenceStatus: body.evidenceStatus === 'verified' && isTrustedFixtureRequest(body, auth.mode) ? 'verified'
              : body.evidenceStatus === 'simulated' ? 'simulated' : 'unverified',
            observationIds: validObservationIds,
          });
          status = result.accepted ? 201 : 400;
          payload = result.accepted
            ? { event: result.value }
            : { error: { code: 'EVENT_REJECTED', errors: result.errors } };
        }
      } else if (method === 'POST' && sessionMatch?.[3] === 'complete') {
        const id = parseActivitySessionId(decodeURIComponent(sessionMatch[1]));
        if (!id) throw new Error('INVALID_ID');
        const completedAt = typeof body.completedAt === 'number' ? body.completedAt : Date.now();
        const result = await processor.completeSession(id, principalId, completedAt);
        status = result.accepted ? 200 : 409;
        payload = result.accepted
          ? { session: result.value }
          : { error: { code: 'COMPLETION_REJECTED', errors: result.errors } };
      } else if (method === 'POST' && sessionMatch?.[3] === 'score') {
        const id = parseActivitySessionId(decodeURIComponent(sessionMatch[1]));
        const eventId = parseCanonicalEventId(typeof body.eventId === 'string' ? body.eventId : '');
        const category = body.category === 'presence' ? 'presence'
          : body.category === 'participation' ? 'participation' : 'walking';
        const policy = category === 'presence' ? UNDEFINED_PRESENCE_POLICY
          : category === 'participation' ? UNDEFINED_PARTICIPATION_POLICY
          : STAGE6_BASELINE_WALKING_POLICY;
        if (!id || !eventId) {
          status = 400;
          payload = { error: { code: 'INVALID_SCORE_REQUEST', message: 'Session and event ids are required.' } };
        } else {
          const result = await pipeline.evaluate({ userId: principalId, sessionId: id, eventId, policy });
          status = result.status === 'ACCEPTED' || result.status === 'IDEMPOTENT_REPLAY' ? 200
            : result.status === 'DEFERRED' ? 200 : 400;
          payload = result;
        }
      } else if (method === 'GET' && sessionMatch && !sessionMatch[3]) {
        const id = parseActivitySessionId(decodeURIComponent(sessionMatch[1]));
        const session = id ? (await processor.getHistory(principalId)).sessions.find((item) => item.activity.id === id) : undefined;
        status = session ? 200 : 404;
        payload = session ? { session } : { error: { code: 'SESSION_NOT_FOUND' } };
      } else if (method === 'GET' && path === '/v1/history') {
        payload = { history: await processor.getHistory(principalId) };
        status = 200;
      } else if (method === 'GET' && path === '/v1/xp') {
        const history = await processor.getHistory(principalId);
        payload = { xpEntries: history.xpEntries, totals: await processor.deriveState(principalId) };
        status = 200;
      } else {
        status = 404;
        payload = { error: { code: 'ROUTE_NOT_FOUND', message: 'The requested API route does not exist.' } };
      }
    } catch (error) {
      const invalidId = error instanceof Error && error.message === 'INVALID_ID';
      status = invalidId ? 400 : auth.mode === 'supabase' ? 500 : 400;
      if (auth.mode === 'supabase' && status === 500) {
        process.stderr.write(
          `Production API request failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
      payload = {
        error: {
          code: auth.mode === 'supabase' && status === 500
            ? 'INTERNAL_ERROR'
            : error instanceof Error ? error.message : 'INVALID_REQUEST',
          message: 'The request could not be processed.',
        },
      };
    }

    if (method !== 'GET' && replayKey && status < 500) {
      try {
        await persistence.saveHttpReplay({
          replayKey,
          userId: principalId,
          route,
          requestHash: hash(body),
          responseStatus: status,
          response: payload,
        });
      } catch {
        if (!await releaseReplayResource()) {
          json(response, 503, {
            error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Request replay lock could not be released.' },
          });
          return;
        }
        json(response, 503, {
          error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Request replay outcome could not be stored.' },
        });
        return;
      }
    }
    await releaseReplayResource();
    json(response, status, payload);
  });

  return { persistence, processor, pipeline, server };
}
