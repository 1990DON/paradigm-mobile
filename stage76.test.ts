import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDevelopmentBackend,
  DevelopmentBackend,
  DEFAULT_LOOPBACK_HOST,
} from './backendApi';
import {
  deriveObservedWalkingDistance,
  DeviceLocationObservation,
  isValidDeviceLocation,
} from './mobileLocation';
import {
  ensureWalkingSession,
  finalizeWalkingSession,
  isCompletedWalkingRecoveryResolved,
  isExpectedWalkingEvent,
  isExpectedWalkingObservation,
  settlePendingWalkingObservations,
  WalkingBackendRequest,
  WalkingRecovery,
} from './walkingLifecycle';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function walkingRecovery(): WalkingRecovery {
  return {
    sessionId: 'session-stage76-recovery',
    startedAt: 1000,
    observationIds: ['observation-stage76-one'],
    pending: [],
    finalization: {
      eventId: 'event-walking-session-stage76-recovery',
      occurredAt: 2000,
      completedAt: 2100,
      observationIds: ['observation-stage76-one'],
    },
  };
}

function sessionResponse(
  sessionId: string,
  lifecycle: 'created' | 'active' | 'completed',
): unknown {
  return {
    session: {
      lifecycle,
      activity: { id: sessionId, activityType: 'walking' },
    },
  };
}

async function runWalkingLifecycleTests(): Promise<void> {
  {
    let requestCount = 0;
    let rejected = false;
    try {
      await ensureWalkingSession(
        walkingRecovery(),
        async () => { throw new Error('simulated storage failure'); },
        async () => {
          requestCount += 1;
          return { status: 500, value: {} };
        },
      );
    } catch {
      rejected = true;
    }
    assert(rejected, 'Recovery storage failure must stop session initialization.');
    assert(requestCount === 0, 'No backend operation may run before recovery is durable.');
  }

  {
    const recovery = walkingRecovery();
    let lifecycle: 'created' | 'active' | 'completed' | null = null;
    let creates = 0;
    let activations = 0;
    let storedRecovery = '';
    let loseReconciliationResponse = true;
    const keys: string[] = [];
    const request: WalkingBackendRequest = async (method, path, _body, key) => {
      if (key) keys.push(key);
      if (method === 'GET') {
        return lifecycle
          ? { status: 200, value: sessionResponse(recovery.sessionId, lifecycle) }
          : { status: 404, value: {} };
      }
      if (path === '/v1/sessions') {
        creates += 1;
        lifecycle = 'created';
        return { status: 201, value: sessionResponse(recovery.sessionId, 'created') };
      }
      if (path.endsWith('/activate')) {
        activations += 1;
        lifecycle = 'active';
        throw new Error('activation response lost');
      }
      return { status: 500, value: {} };
    };
    const persist = async () => { storedRecovery = JSON.stringify(recovery); };
    let interrupted = false;
    const interruptingRequest: WalkingBackendRequest = async (method, path, body, key) => {
      if (method === 'GET' && path.endsWith(recovery.sessionId) &&
          lifecycle === 'active' && loseReconciliationResponse) {
        loseReconciliationResponse = false;
        throw new Error('simulated process interruption');
      }
      return request(method, path, body, key);
    };
    try {
      await ensureWalkingSession(recovery, persist, interruptingRequest);
    } catch {
      interrupted = true;
    }
    assert(interrupted, 'The fixture must interrupt after activation before reconciliation.');
    const recovered = JSON.parse(storedRecovery) as WalkingRecovery;
    assert(
      await ensureWalkingSession(recovered, persist, request) === 'active',
      'Restart recovery must reuse the original active session identity.',
    );
    assert(creates === 1, 'Recovery must not create another session.');
    assert(activations === 1, 'An already active session must not be activated twice.');
    assert(keys.includes(`create-${recovery.sessionId}`), 'Create retry identity must be stable.');
    assert(keys.includes(`activate-${recovery.sessionId}`), 'Activation retry identity must be stable.');
  }

  {
    const recovery = walkingRecovery();
    let completed = false;
    const result = await finalizeWalkingSession(recovery, async (method, path) => {
      if (method === 'POST' && path === '/v1/events') {
        return {
          status: 201,
          value: {
            event: {
              id: 'event-walking-wrong',
              sessionId: recovery.sessionId,
              kind: 'walking_observation',
              observationIds: recovery.finalization?.observationIds,
            },
          },
        };
      }
      if (path.endsWith('/complete')) completed = true;
      return { status: 200, value: {} };
    });
    assert(result === 'event-rejected', 'Mismatched canonical event response must be rejected.');
    assert(!completed, 'Completion must not proceed after an invalid event response.');
    assert(
      !isExpectedWalkingEvent({}, {
        eventId: recovery.finalization!.eventId,
        sessionId: recovery.sessionId,
        observationIds: recovery.finalization!.observationIds,
      }),
      'Missing event response must fail validation.',
    );
    assert(
      isExpectedWalkingObservation({
        observation: {
          id: 'observation-stage76-one',
          sessionId: recovery.sessionId,
          kind: 'walking',
        },
      }, {
        observationId: 'observation-stage76-one',
        sessionId: recovery.sessionId,
      }),
      'Observation acknowledgement must match its canonical identity and session.',
    );
    const invalidCompletion = await finalizeWalkingSession(
      recovery,
      async (_method, path) => path === '/v1/events'
        ? {
          status: 201,
          value: {
            event: {
              id: recovery.finalization!.eventId,
              sessionId: recovery.sessionId,
              kind: 'walking_observation',
              observationIds: recovery.finalization!.observationIds,
            },
          },
        }
        : { status: 200, value: {} },
    );
    assert(
      invalidCompletion === 'completion-rejected',
      'A malformed completion response must not be treated as confirmation.',
    );
  }

  {
    const recovery = walkingRecovery();
    const keys: string[] = [];
    const request: WalkingBackendRequest = async (_method, path, _body, key) => {
      if (key) keys.push(key);
      if (path.endsWith('/complete')) {
        return { status: 200, value: sessionResponse(recovery.sessionId, 'completed') };
      }
      return {
        status: 201,
        value: {
          event: {
            id: recovery.finalization!.eventId,
            sessionId: recovery.sessionId,
            kind: 'walking_observation',
            observationIds: recovery.finalization!.observationIds,
          },
        },
      };
    };
    await finalizeWalkingSession(recovery, request);
    await finalizeWalkingSession(recovery, request);
    assert(
      keys.join(',') === [
        `event-${recovery.finalization!.eventId}`,
        `complete-${recovery.sessionId}`,
        `event-${recovery.finalization!.eventId}`,
        `complete-${recovery.sessionId}`,
      ].join(','),
      'Event and completion retries must preserve their original idempotency identities.',
    );
  }

  {
    const recovery = walkingRecovery();
    const history = {
      history: {
        sessions: [{
          lifecycle: 'completed',
          activity: { id: recovery.sessionId, activityType: 'walking' },
        }],
        observations: [{
          id: recovery.observationIds[0],
          sessionId: recovery.sessionId,
          kind: 'walking',
        }],
        events: [{
          id: recovery.finalization!.eventId,
          sessionId: recovery.sessionId,
          kind: 'walking_observation',
          observationIds: recovery.observationIds,
        }],
      },
    };
    assert(
      isCompletedWalkingRecoveryResolved(history, recovery),
      'Completed recovery can clear only after backend history confirms its obligations.',
    );
    assert(
      !isCompletedWalkingRecoveryResolved({
        history: { ...history.history, events: [] },
      }, recovery),
      'Completed session without its canonical event must retain recovery.',
    );
    assert(
      !isCompletedWalkingRecoveryResolved(history, {
        ...recovery,
        finalization: {
          ...recovery.finalization!,
          observationIds: [],
        },
      }),
      'Inconsistent finalization evidence must retain recovery.',
    );
  }

  {
    const recovery = walkingRecovery();
    let activateCalled = false;
    let rejected = false;
    try {
      await ensureWalkingSession(recovery, async () => undefined, async (method) => {
        if (method === 'GET') {
          return {
            status: 200,
            value: {
              session: {
                lifecycle: 'active',
                activity: { id: recovery.sessionId, activityType: 'presence' },
              },
            },
          };
        }
        activateCalled = true;
        return { status: 200, value: sessionResponse(recovery.sessionId, 'active') };
      });
    } catch {
      rejected = true;
    }
    assert(rejected, 'A conflicting backend session must fail closed.');
    assert(!activateCalled, 'A conflicting session must not be activated as walking.');
  }

  {
    const pending = { id: 'observation-stage76-pending' };
    const pendingItems = [pending];
    let releaseRequest: (() => void) | undefined;
    const delayedRequest = new Promise<void>((resolve) => { releaseRequest = resolve; });
    let settledResult: boolean | undefined;
    const operation = settlePendingWalkingObservations(
      new Set([delayedRequest]),
      () => pendingItems,
      async () => false,
    ).then((value) => { settledResult = value; });
    await Promise.resolve();
    assert(settledResult === undefined, 'STOP must wait for delayed observation requests.');
    releaseRequest?.();
    await operation;
    assert(settledResult === false, 'Rejected observation retry must remain pending.');
    assert(pendingItems.length === 1, 'Failed evidence must remain recoverable.');
  }

  process.stdout.write('Stage 7.6 walking lifecycle regression tests: PASS\n');
}

async function listen(backend: DevelopmentBackend): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    backend.server.once('error', reject);
    backend.server.listen(0, DEFAULT_LOOPBACK_HOST, () => resolve());
  });
  const address = backend.server.address();
  if (!address || typeof address === 'string') throw new Error('Server did not bind.');
  return address.port;
}

async function close(backend: DevelopmentBackend): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    backend.server.close((error) => error ? reject(error) : resolve());
  });
  backend.persistence.close();
}

async function request(
  port: number,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; value: unknown }> {
  const response = await fetch(`http://${DEFAULT_LOOPBACK_HOST}:${port}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, value: await response.json() };
}

async function runStage76Tests(): Promise<void> {
  await runWalkingLifecycleTests();
  process.env.PARADIGM_DEV_TOKEN = 'stage76-test-token';
  process.env.PARADIGM_ADMIN_TOKEN = 'stage76-admin-token';
  const directory = mkdtempSync(join(tmpdir(), 'paradigm-stage76-'));
  const databaseFile = join(directory, 'stage76.sqlite');
  const backend = createDevelopmentBackend(databaseFile);
  const port = await listen(backend);

  const legacyNodes = await request(
    port,
    'GET',
    '/v1/nodes',
    undefined,
    { 'x-api-key': 'stage76-test-token' },
  );
  assert(legacyNodes.status === 200, 'Node registry retrieval should succeed.');
  const nodeValue = legacyNodes.value as {
    nodes: Array<{ id: string; verificationStatus: string }>;
  };
  const court = nodeValue.nodes.find((node) => node.id === 'court');
  assert(court !== undefined, 'Legacy court identity should remain registered.');
  assert(court.verificationStatus === 'unverified', 'Legacy prototype node must remain unverified.');

  const invalidDevelopmentToken = await request(
    port, 'GET', '/v1/history', undefined, { 'x-api-key': 'stage76-wrong-token' }
  );
  assert(
    invalidDevelopmentToken.status === 403,
    'Incorrect development token must return 403.'
  );

  const unauthorizedAdmin = await request(port, 'POST', '/v1/admin/nodes', {
    id: 'pilot-node',
    category: 'presence',
    geographicSource: 'reviewed-fixture',
    provenance: 'Test fixture only; not real geography.',
    canonical: {
      id: 'pilot-node',
      name: 'Pilot Fixture',
      geography: {
        verification: 'verified',
        location: { latitude: 0, longitude: 0 },
        boundary: [
          { latitude: -0.01, longitude: -0.01 },
          { latitude: 0.01, longitude: -0.01 },
          { latitude: 0.01, longitude: 0.01 },
          { latitude: -0.01, longitude: 0.01 },
        ],
      },
    },
  });
  assert(unauthorizedAdmin.status === 401, 'Node registration requires admin authentication.');

  const invalidAdmin = await request(
    port,
    'POST',
    '/v1/admin/nodes',
    {
      id: 'pilot-node',
      category: 'presence',
      geographicSource: 'reviewed-fixture',
      provenance: 'Invalid boundary test fixture.',
      canonical: {
        id: 'pilot-node',
        name: 'Pilot Fixture',
        geography: {
          verification: 'verified',
          location: { latitude: 10, longitude: 10 },
          boundary: [{ latitude: 0, longitude: 0 }],
        },
      },
    },
    { 'x-api-key': 'stage76-test-token', 'x-admin-token': 'stage76-admin-token' },
  );
  assert(invalidAdmin.status === 400, 'Invalid boundary registration must fail.');

  const validAdmin = await request(
    port,
    'POST',
    '/v1/admin/nodes',
    {
      id: 'pilot-node',
      category: 'presence',
      geographicSource: 'reviewed-fixture',
      provenance: 'Test fixture only; no real-world verification claim.',
      canonical: {
        id: 'pilot-node',
        name: 'Pilot Fixture',
        geography: {
          verification: 'verified',
          location: { latitude: 0, longitude: 0 },
          boundary: [
            { latitude: -0.01, longitude: -0.01 },
            { latitude: 0.01, longitude: -0.01 },
            { latitude: 0.01, longitude: 0.01 },
            { latitude: -0.01, longitude: 0.01 },
          ],
        },
      },
    },
    { 'x-api-key': 'stage76-test-token', 'x-admin-token': 'stage76-admin-token' },
  );
  assert(validAdmin.status === 200, 'Reviewed fixture node registration should succeed.');

  const registered = await request(
    port,
    'GET',
    '/v1/nodes/pilot-node',
    undefined,
    { 'x-api-key': 'stage76-test-token' },
  );
  assert(registered.status === 200, 'Registered node retrieval should succeed.');
  const registeredValue = registered.value as {
    node: { verificationStatus: string };
  };
  assert(registeredValue.node.verificationStatus === 'verified', 'Fixture registration must preserve verification.');

  const observations: DeviceLocationObservation[] = [
    { latitude: 0, longitude: 0, observedAt: 1000, accuracyMeters: 5, provenance: 'expo-foreground-location' },
    { latitude: 0.001, longitude: 0.001, observedAt: 2000, accuracyMeters: 5, provenance: 'expo-foreground-location' },
  ];
  assert(isValidDeviceLocation(observations[0]), 'Valid fixture GPS reading should be accepted by device validation.');
  assert(deriveObservedWalkingDistance(observations) !== null, 'Actual captured readings should support distance derivation.');

  const stale: DeviceLocationObservation = {
    latitude: 0,
    longitude: 181,
    observedAt: 3000,
    accuracyMeters: 5,
    provenance: 'expo-foreground-location',
  };
  assert(!isValidDeviceLocation(stale), 'Malformed longitude should be rejected.');

  const staleOrder = [
    observations[1],
    observations[0],
  ];
  assert(deriveObservedWalkingDistance(staleOrder) === null, 'Out-of-order readings must not derive distance.');

  const sessionId = 'session-stage76-walk-replay';
  const observationId = 'observation-stage76-walk-replay';
  const eventId = 'event-stage76-walk-replay';
  const createBody = {
    id: sessionId,
    category: 'walking',
    startedAt: 1000,
    walking: { distanceMeters: 0, distanceSource: 'manual' },
    idempotencyKey: `create-${sessionId}`,
  };
  assert(
    (await request(port, 'POST', '/v1/sessions', createBody, {
      'x-api-key': 'stage76-test-token',
    })).status === 201,
    'Walking replay fixture session should be created.',
  );
  assert(
    (await request(port, 'POST', `/v1/sessions/${sessionId}/activate`, {
      idempotencyKey: `activate-${sessionId}`,
    }, { 'x-api-key': 'stage76-test-token' })).status === 200,
    'Walking replay fixture session should activate.',
  );
  const activeSession = await request(
    port,
    'GET',
    `/v1/sessions/${sessionId}`,
    undefined,
    { 'x-api-key': 'stage76-test-token' },
  );
  assert(
    activeSession.status === 200 &&
      (activeSession.value as { session: { lifecycle: string; activity: { activityType: string } } })
      .session.lifecycle === 'active' &&
      (activeSession.value as { session: { lifecycle: string; activity: { activityType: string } } })
        .session.activity.activityType === 'walking',
    'Session lookup must expose canonical lifecycle and activity identity for recovery.',
  );
  const observationBody = {
    id: observationId,
    sessionId,
    kind: 'walking',
    observedAt: 1500,
    location: { latitude: 0, longitude: 0 },
    evidenceStatus: 'unverified',
    source: 'expo-foreground-location',
    idempotencyKey: `observation-${observationId}`,
  };
  assert(
    (await request(port, 'POST', '/v1/observations', observationBody, {
      'x-api-key': 'stage76-test-token',
    })).status === 201,
    'Unverified walking observation should be recorded as non-authoritative evidence.',
  );
  const eventBody = {
    id: eventId,
    sessionId,
    kind: 'walking_observation',
    occurredAt: 1600,
    evidenceStatus: 'unverified',
    observationIds: [observationId],
    idempotencyKey: `event-${eventId}`,
  };
  const firstEvent = await request(port, 'POST', '/v1/events', eventBody, {
    'x-api-key': 'stage76-test-token',
  });
  const replayedEvent = await request(port, 'POST', '/v1/events', eventBody, {
    'x-api-key': 'stage76-test-token',
  });
  assert(firstEvent.status === 201 && replayedEvent.status === 201, 'Exact event replay should succeed.');
  assert(
    JSON.stringify(firstEvent.value) === JSON.stringify(replayedEvent.value),
    'Event replay must return the original canonical response.',
  );
  const completionBody = {
    completedAt: 2000,
    idempotencyKey: `complete-${sessionId}`,
  };
  assert(
    (await request(port, 'POST', `/v1/sessions/${sessionId}/complete`, completionBody, {
      'x-api-key': 'stage76-test-token',
    })).status === 200,
    'Walking fixture session should complete.',
  );
  assert(
    (await request(port, 'POST', `/v1/sessions/${sessionId}/complete`, completionBody, {
      'x-api-key': 'stage76-test-token',
    })).status === 200,
    'Exact completion replay should return the original result.',
  );
  const completedSession = await request(
    port,
    'GET',
    `/v1/sessions/${sessionId}`,
    undefined,
    { 'x-api-key': 'stage76-test-token' },
  );
  assert(
    completedSession.status === 200 &&
      (completedSession.value as { session: { lifecycle: string } }).session.lifecycle === 'completed',
    'Session lookup must confirm completed state after interruption.',
  );
  const scoringAttempt = await request(
    port,
    'POST',
    `/v1/sessions/${sessionId}/score`,
    {
      eventId,
      category: 'walking',
      idempotencyKey: `score-${sessionId}`,
    },
    { 'x-api-key': 'stage76-test-token' },
  );
  assert(scoringAttempt.status === 400, 'Unverified movement must not receive authoritative XP.');
  const replayHistory = await request(port, 'GET', '/v1/history', undefined, {
    'x-api-key': 'stage76-test-token',
  });
  const replaySessions = (replayHistory.value as {
    history: {
      sessions: Array<{ activity: { id: string } }>;
      events: Array<{ id: string }>;
      observations: Array<{ id: string }>;
      xpEntries: unknown[];
    };
  }).history;
  assert(
    replaySessions.sessions.filter((item) => item.activity.id === sessionId).length === 1,
    'Create and completion retries must leave one canonical session.',
  );
  assert(
    replaySessions.events.filter((item) => item.id === eventId).length === 1,
    'Event retries must leave one canonical event.',
  );
  assert(
    replaySessions.observations.filter((item) => item.id === observationId).length === 1,
    'Observation retries must leave one canonical observation.',
  );
  assert(replaySessions.xpEntries.length === 0, 'Unverified movement must not create XP entries.');

  const noAuth = await request(port, 'GET', '/v1/history');
  assert(noAuth.status === 401, 'Protected history requires authentication.');

  await close(backend);
  rmSync(directory, { recursive: true });
  process.stdout.write('Stage 7.6 integration and mobile-contract tests: PASS\n');
}

void runStage76Tests().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
