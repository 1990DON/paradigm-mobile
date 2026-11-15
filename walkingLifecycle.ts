import { DeviceLocationObservation } from './mobileLocation';
import { ProcessingLifecycle } from './sessionProcessor';

export type PendingWalkingObservation = {
  id: string;
  observation: DeviceLocationObservation;
};

export type WalkingFinalization = {
  eventId: string;
  occurredAt: number;
  completedAt: number;
  observationIds: string[];
};

export type WalkingRecovery = {
  sessionId: string;
  startedAt?: number;
  observationIds: string[];
  pending: PendingWalkingObservation[];
  finalization?: WalkingFinalization;
};

type BackendResult = {
  status: number;
  value: unknown;
};

export type WalkingBackendRequest = (
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
  idempotencyKey?: string,
) => Promise<BackendResult>;

export function getWalkingSessionLifecycle(
  value: unknown,
  expectedSessionId: string,
): ProcessingLifecycle | null {
  if (!value || typeof value !== 'object') return null;
  const session = (value as { session?: unknown }).session;
  if (!session || typeof session !== 'object') return null;
  const record = session as {
    lifecycle?: unknown;
    activity?: { id?: unknown; activityType?: unknown };
  };
  if (
    record.activity?.id !== expectedSessionId ||
    record.activity.activityType !== 'walking' ||
    (record.lifecycle !== 'created' &&
      record.lifecycle !== 'active' &&
      record.lifecycle !== 'completed')
  ) {
    return null;
  }
  return record.lifecycle;
}

export function isExpectedWalkingEvent(
  value: unknown,
  expected: {
    eventId: string;
    sessionId: string;
    observationIds: readonly string[];
  },
): boolean {
  if (!value || typeof value !== 'object') return false;
  const event = (value as { event?: unknown }).event;
  if (!event || typeof event !== 'object') return false;
  const record = event as {
    id?: unknown;
    sessionId?: unknown;
    kind?: unknown;
    observationIds?: unknown;
  };
  return record.id === expected.eventId &&
    record.sessionId === expected.sessionId &&
    record.kind === 'walking_observation' &&
    Array.isArray(record.observationIds) &&
    record.observationIds.length === expected.observationIds.length &&
    record.observationIds.every((id, index) => id === expected.observationIds[index]);
}

export function isExpectedWalkingObservation(
  value: unknown,
  expected: { observationId: string; sessionId: string },
): boolean {
  if (!value || typeof value !== 'object') return false;
  const observation = (value as { observation?: unknown }).observation;
  if (!observation || typeof observation !== 'object') return false;
  const record = observation as {
    id?: unknown;
    sessionId?: unknown;
    kind?: unknown;
  };
  return record.id === expected.observationId &&
    record.sessionId === expected.sessionId &&
    record.kind === 'walking';
}

export function isCompletedWalkingRecoveryResolved(
  value: unknown,
  recovery: WalkingRecovery,
): boolean {
  if (!value || typeof value !== 'object') return false;
  const history = (value as { history?: unknown }).history;
  if (!history || typeof history !== 'object' || recovery.pending.length > 0) return false;
  const records = history as {
    sessions?: unknown;
    observations?: unknown;
    events?: unknown;
  };
  if (recovery.finalization &&
      (recovery.finalization.observationIds.length !== recovery.observationIds.length ||
       !recovery.finalization.observationIds.every(
         (id, index) => id === recovery.observationIds[index],
       ))) return false;
  if (!Array.isArray(records.sessions) ||
      !Array.isArray(records.observations) ||
      !Array.isArray(records.events)) return false;
  const session = records.sessions.find((item) =>
    item && typeof item === 'object' &&
    (item as { activity?: { id?: unknown } }).activity?.id === recovery.sessionId,
  ) as { lifecycle?: unknown; activity?: { activityType?: unknown } } | undefined;
  if (session?.lifecycle !== 'completed' || session.activity?.activityType !== 'walking') {
    return false;
  }
  const observations = records.observations.filter((item) =>
    item && typeof item === 'object' &&
    (item as { sessionId?: unknown; kind?: unknown }).sessionId === recovery.sessionId &&
    (item as { kind?: unknown }).kind === 'walking',
  ) as Array<{ id?: unknown }>;
  const observationIds = observations.map((item) => item.id);
  if (observationIds.length !== recovery.observationIds.length ||
      !recovery.observationIds.every((id) => observationIds.includes(id))) return false;
  if (observationIds.length === 0) return true;

  const events = records.events.filter((item) =>
    item && typeof item === 'object' &&
    (item as { sessionId?: unknown; kind?: unknown }).sessionId === recovery.sessionId &&
    (item as { kind?: unknown }).kind === 'walking_observation',
  ) as Array<{ id?: unknown; observationIds?: unknown }>;
  if (events.length !== 1) return false;
  const event = events[0];
  if (recovery.finalization && event.id !== recovery.finalization.eventId) return false;
  const eventObservationIds = event.observationIds;
  return Array.isArray(eventObservationIds) &&
    eventObservationIds.length === recovery.observationIds.length &&
    recovery.observationIds.every((id, index) => eventObservationIds[index] === id);
}

export async function ensureWalkingSession(
  recovery: WalkingRecovery,
  persist: () => Promise<void>,
  request: WalkingBackendRequest,
): Promise<ProcessingLifecycle> {
  await persist();
  const sessionPath = `/v1/sessions/${recovery.sessionId}`;
  let result = await request('GET', sessionPath);
  let lifecycle: ProcessingLifecycle;

  if (result.status === 404) {
    const startedAt = recovery.startedAt;
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || startedAt < 0) {
      throw new Error('Walking recovery lacks its original session start time.');
    }
    result = await request(
      'POST',
      '/v1/sessions',
      {
        id: recovery.sessionId,
        category: 'walking',
        startedAt,
        walking: { distanceMeters: 0, distanceSource: 'manual' },
      },
      `create-${recovery.sessionId}`,
    );
    if (result.status !== 201) {
      throw new Error(`Walking session creation failed (${result.status}).`);
    }
    const createdLifecycle = getWalkingSessionLifecycle(result.value, recovery.sessionId);
    if (createdLifecycle !== 'created') {
      throw new Error('Backend returned a mismatched created walking session.');
    }
    lifecycle = createdLifecycle;
  } else {
    if (result.status !== 200) {
      throw new Error(`Walking session lookup failed (${result.status}).`);
    }
    const currentLifecycle = getWalkingSessionLifecycle(result.value, recovery.sessionId);
    if (!currentLifecycle) throw new Error('Backend returned a mismatched walking session.');
    lifecycle = currentLifecycle;
  }

  if (lifecycle === 'completed') return lifecycle;
  if (lifecycle === 'active') return lifecycle;
  let activationFailure: unknown;
  try {
    const activated = await request(
      'POST',
      `${sessionPath}/activate`,
      {},
      `activate-${recovery.sessionId}`,
    );
    if (activated.status === 200 &&
        getWalkingSessionLifecycle(activated.value, recovery.sessionId) === 'active') {
      return 'active';
    }
    activationFailure = new Error(`Activation returned ${activated.status}.`);
  } catch (error) {
    activationFailure = error;
  }

  // An activation response can be lost after the backend commits it.
  const reconciled = await request('GET', sessionPath);
  if (reconciled.status === 200 &&
      getWalkingSessionLifecycle(reconciled.value, recovery.sessionId) === 'active') {
    return 'active';
  }
  if (activationFailure instanceof Error) throw activationFailure;
  throw new Error('Walking session activation could not be confirmed.');
}

export async function settlePendingWalkingObservations<T>(
  requests: Set<Promise<unknown>>,
  getPending: () => readonly T[],
  submit: (item: T) => Promise<boolean>,
): Promise<boolean> {
  await Promise.allSettled([...requests]);
  for (const item of [...getPending()]) {
    await submit(item);
  }
  return getPending().length === 0;
}

export async function finalizeWalkingSession(
  recovery: WalkingRecovery,
  request: WalkingBackendRequest,
): Promise<'completed' | 'event-rejected' | 'completion-rejected'> {
  const finalization = recovery.finalization;
  if (!finalization) throw new Error('Walking finalization is not durable.');
  if (finalization.observationIds.length !== recovery.observationIds.length ||
      !finalization.observationIds.every((id, index) => id === recovery.observationIds[index])) {
    throw new Error('Walking finalization evidence does not match accepted observations.');
  }
  if (finalization.observationIds.length > 0) {
    const event = await request(
      'POST',
      '/v1/events',
      {
        id: finalization.eventId,
        sessionId: recovery.sessionId,
        kind: 'walking_observation',
        occurredAt: finalization.occurredAt,
        evidenceStatus: 'unverified',
        observationIds: finalization.observationIds,
      },
      `event-${finalization.eventId}`,
    );
    if ((event.status !== 201 && event.status !== 200) ||
        !isExpectedWalkingEvent(event.value, {
          eventId: finalization.eventId,
          sessionId: recovery.sessionId,
          observationIds: finalization.observationIds,
        })) {
      return 'event-rejected';
    }
  }
  const completed = await request(
    'POST',
    `/v1/sessions/${recovery.sessionId}/complete`,
    { completedAt: finalization.completedAt },
    `complete-${recovery.sessionId}`,
  );
  return completed.status === 200 &&
    getWalkingSessionLifecycle(completed.value, recovery.sessionId) === 'completed'
    ? 'completed'
    : 'completion-rejected';
}
