import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import MapView, { Marker, Region } from 'react-native-maps';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  backendRequest,
  getBackendAuthMode,
  getConfiguredBackendOrigin,
  getDevelopmentToken,
  getSupabaseAccessToken,
  setDevelopmentToken,
  signInWithSupabase,
  signOutFromSupabase,
  signUpWithSupabase,
} from './backendClient';
import {
  deriveObservedWalkingDistance,
  DeviceLocationObservation,
  isValidDeviceLocation,
} from './mobileLocation';
import {
  ensureWalkingSession,
  finalizeWalkingSession,
  isCompletedWalkingRecoveryResolved,
  isExpectedWalkingObservation,
  PendingWalkingObservation,
  settlePendingWalkingObservations,
  WalkingFinalization,
  WalkingRecovery,
} from './walkingLifecycle';
import {
  BehavioralSignals,
  CompletedSession,
  deriveBehavioralSignals,
} from './behavioralSignals';
import { NodeInteractionPreview } from './NodeInteractionPreview';

type Coordinate = {
  latitude: number;
  longitude: number;
};

type NodeState = 'ACTIVE' | 'BOOSTED' | 'FAMILIAR' | 'NEW';

type ParadigmNode = {
  id: string;
  name: string;
  emoji: string;
  state: NodeState;
  xp: number;
  coordinate: Coordinate;
};

type ParadigmMemory = {
  xpToday: number;
  completedSessions: CompletedSession[];
};

const PARADIGM_MEMORY_KEY = 'PARADIGM_MEMORY_V1';
const WALKING_RECOVERY_KEY = 'PARADIGM_BACKEND_WALKING_RECOVERY_V1';
const NODE_INTERACTION_PREVIEW_ENABLED =
  process.env.EXPO_PUBLIC_NODE_INTERACTION_PREVIEW === 'true';
const BACKEND_AUTH_MODE = getBackendAuthMode();

function isParadigmMemory(value: unknown): value is ParadigmMemory {
  if (!value || typeof value !== 'object') return false;

  const memory = value as Record<string, unknown>;

  if (!Number.isFinite(memory.xpToday)) return false;
  if (!Array.isArray(memory.completedSessions)) return false;

  return memory.completedSessions.every((session) => {
    if (!session || typeof session !== 'object') return false;

    const completedSession = session as Record<string, unknown>;

    return (
      typeof completedSession.nodeId === 'string' &&
      typeof completedSession.nodeName === 'string' &&
      Number.isFinite(completedSession.startedAt) &&
      Number.isFinite(completedSession.completedAt) &&
      Number.isFinite(completedSession.xpAwarded)
    );
  });
}

export default function App() {
  const [region, setRegion] = useState<Region | null>(null);
  const [userLocation, setUserLocation] =
    useState<Coordinate | null>(null);

  const [worldStatus, setWorldStatus] =
    useState('LOCATING...');

  const [selectedNode, setSelectedNode] =
    useState<ParadigmNode | null>(null);
  const [activeSession, setActiveSession] = useState<{
    nodeId: string;
    startedAt: number;
  } | null>(null);
  const [xpToday, setXpToday] = useState(0);
  const [completedSessions, setCompletedSessions] = useState<
    CompletedSession[]
  >([]);
  const backendOrigin = getConfiguredBackendOrigin();
  const [backendToken, setBackendToken] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [backendStatus, setBackendStatus] = useState(
    backendOrigin ? 'BACKEND CONFIGURED · SIGN IN REQUIRED' : 'LEGACY MODE',
  );
  const [backendWalkingSessionId, setBackendWalkingSessionId] = useState<string | null>(null);
  const [backendWalkingObservations, setBackendWalkingObservations] = useState<DeviceLocationObservation[]>([]);
  const [backendWalkingObservationIds, setBackendWalkingObservationIds] = useState<string[]>([]);
  const [observedWalkingDistance, setObservedWalkingDistance] = useState<number | null>(null);
  const [backendParticipationSessionId, setBackendParticipationSessionId] = useState<string | null>(null);
  const locationSubscriptionRef =
    useRef<Awaited<ReturnType<typeof Location.watchPositionAsync>> | null>(null);
  const backendWalkingObservationsRef =
    useRef<DeviceLocationObservation[]>([]);
  const walkingRecoveryRef = useRef<WalkingRecovery | null>(null);
  const walkingRecoveryWriteRef = useRef<Promise<void>>(Promise.resolve());
  const walkingPendingRequestsRef = useRef<Set<Promise<void>>>(new Set());
  const walkingOperationRef = useRef(false);
  const walkingCaptureActiveRef = useRef(false);
  const [walkingHydrated, setWalkingHydrated] = useState(false);
  const [walkingHydrationFailed, setWalkingHydrationFailed] = useState(false);
  const [walkingBusy, setWalkingBusy] = useState(false);

  // Serialize writes so an older GPS callback cannot overwrite newer recovery data.
  async function persistWalkingRecovery(): Promise<void> {
    const nextWrite = walkingRecoveryWriteRef.current.catch(() => undefined).then(async () => {
      const recovery = walkingRecoveryRef.current;
      if (recovery) {
        await AsyncStorage.setItem(WALKING_RECOVERY_KEY, JSON.stringify(recovery));
      } else {
        await AsyncStorage.removeItem(WALKING_RECOVERY_KEY);
      }
    });
    walkingRecoveryWriteRef.current = nextWrite;
    await nextWrite;
  }

  function beginWalkingOperation(): boolean {
    if (!walkingHydrated) {
      setBackendStatus('WAIT FOR WALKING RECOVERY TO LOAD');
      return false;
    }
    if (walkingOperationRef.current) return false;
    walkingOperationRef.current = true;
    setWalkingBusy(true);
    return true;
  }

  function endWalkingOperation(): void {
    walkingOperationRef.current = false;
    setWalkingBusy(false);
  }

  async function hydrateWalkingRecovery(): Promise<void> {
    try {
      const value = await AsyncStorage.getItem(WALKING_RECOVERY_KEY);
      if (value) {
        const parsed = JSON.parse(value) as Partial<WalkingRecovery>;
        if (typeof parsed.sessionId !== 'string' || !parsed.sessionId ||
            !Array.isArray(parsed.observationIds) ||
            !parsed.observationIds.every((id) => typeof id === 'string')) {
          throw new Error('Corrupt walking recovery');
        }
        const recovery: WalkingRecovery = {
          sessionId: parsed.sessionId,
          ...(Number.isFinite(parsed.startedAt)
            ? { startedAt: Number(parsed.startedAt) }
            : {}),
          observationIds: parsed.observationIds,
          pending: Array.isArray(parsed.pending) ? parsed.pending : [],
        };
        if (parsed.finalization !== undefined &&
            !(typeof parsed.finalization.eventId === 'string' &&
            Number.isFinite(parsed.finalization.occurredAt) &&
            Number.isFinite(parsed.finalization.completedAt) &&
            Array.isArray(parsed.finalization.observationIds) &&
            parsed.finalization.observationIds.every((id) => typeof id === 'string'))) {
          throw new Error('Corrupt walking finalization');
        }
        if (parsed.finalization &&
            typeof parsed.finalization.eventId === 'string' &&
            Number.isFinite(parsed.finalization.occurredAt) &&
            Number.isFinite(parsed.finalization.completedAt) &&
            Array.isArray(parsed.finalization.observationIds)) {
          recovery.finalization = parsed.finalization;
        }
        if (!recovery.pending.every((item) => item !== null &&
            typeof item === 'object' && typeof item.id === 'string' &&
            item.observation !== null && typeof item.observation === 'object' &&
            isValidDeviceLocation(item.observation))) {
          throw new Error('Corrupt pending walking recovery');
        }
        walkingRecoveryRef.current = recovery;
        setBackendWalkingSessionId(recovery.sessionId);
        setBackendWalkingObservationIds(recovery.observationIds);
        setBackendStatus('RECOVERED BACKEND WALK · PRESS STOP TO RETRY/COMPLETE');
      } else {
        walkingRecoveryRef.current = null;
        setBackendWalkingSessionId(null);
        setBackendWalkingObservationIds([]);
      }
      setWalkingHydrationFailed(false);
      setWalkingHydrated(true);
    } catch {
      setWalkingHydrationFailed(true);
      setBackendStatus('WALKING RECOVERY UNAVAILABLE; RETRY STORAGE LOAD');
    }
  }

  const behavioralSignals = useMemo(
    () => deriveBehavioralSignals(completedSessions),
    [completedSessions],
  );

  useEffect(() => {
    async function hydrateMemory() {
      try {
        const savedMemory = await AsyncStorage.getItem(
          PARADIGM_MEMORY_KEY,
        );

        if (!savedMemory) return;

        const parsedMemory: unknown = JSON.parse(savedMemory);

        if (!isParadigmMemory(parsedMemory)) return;

        setXpToday(parsedMemory.xpToday);
        setCompletedSessions(parsedMemory.completedSessions);
      } catch {
        return;
      }
    }

    hydrateMemory();
  }, []);

  useEffect(() => {
    const storedToken = BACKEND_AUTH_MODE === 'development'
      ? getDevelopmentToken()
      : getSupabaseAccessToken();
    storedToken.then((token) => {
      if (token) setBackendToken(token);
    }).catch(() => setBackendStatus('AUTHENTICATION LOAD FAILED · SIGN IN AGAIN'));
    void hydrateWalkingRecovery();
    return () => {
      walkingCaptureActiveRef.current = false;
      locationSubscriptionRef.current?.remove();
    };
  }, []);

  useEffect(() => {
    async function startWorld() {
      const permission =
        await Location.requestForegroundPermissionsAsync();

      if (permission.status !== 'granted') {
        const fallback = {
          latitude: 40.8075,
          longitude: -73.9626,
        };

        setRegion({
          ...fallback,
          latitudeDelta: 0.012,
          longitudeDelta: 0.012,
        });

        setWorldStatus('LOCATION NEEDED');
        return;
      }

      const location =
        await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });

      const coordinate = {
        latitude: location.coords.latitude,
        longitude: location.coords.longitude,
      };

      setUserLocation(coordinate);

      setRegion({
        ...coordinate,
        latitudeDelta: 0.012,
        longitudeDelta: 0.012,
      });

      setWorldStatus('WORLD LIVE');
    }

    startWorld();
  }, []);

  const nodes = useMemo<ParadigmNode[]>(() => {
    if (backendOrigin) return [];
    if (!region) return [];

    const center = userLocation ?? {
      latitude: region.latitude,
      longitude: region.longitude,
    };

    return [
      {
        id: 'court',
        name: 'Basketball Court',
        emoji: '🏀',
        state: 'ACTIVE',
        xp: 45,
        coordinate: {
          latitude: center.latitude + 0.0024,
          longitude: center.longitude + 0.001,
        },
      },

      {
        id: 'bodega',
        name: 'Neighborhood Bodega',
        emoji: '🛒',
        state: 'FAMILIAR',
        xp: 12,
        coordinate: {
          latitude: center.latitude - 0.0012,
          longitude: center.longitude + 0.002,
        },
      },

      {
        id: 'transit',
        name: 'Transit Zone',
        emoji: '🚇',
        state: 'BOOSTED',
        xp: 28,
        coordinate: {
          latitude: center.latitude + 0.0008,
          longitude: center.longitude - 0.0023,
        },
      },

      {
        id: 'park',
        name: 'Park',
        emoji: '🌳',
        state: 'NEW',
        xp: 20,
        coordinate: {
          latitude: center.latitude - 0.0023,
          longitude: center.longitude - 0.001,
        },
      },
    ];
  }, [region, userLocation]);

  function makeStableId(prefix: string): string {
    const random = Math.random().toString(36).slice(2, 10);
    return `${prefix}-${Date.now().toString(36)}-${random}`;
  }

  async function saveBackendToken(): Promise<void> {
    await setDevelopmentToken(backendToken);
    setBackendStatus(backendToken.trim()
      ? 'DEVELOPMENT TOKEN SAVED LOCALLY'
      : 'DEVELOPMENT TOKEN REMOVED');
  }

  async function authenticateSupabase(createAccount: boolean): Promise<void> {
    try {
      const sessionCreated = createAccount
        ? await signUpWithSupabase(authEmail, authPassword)
        : await signInWithSupabase(authEmail, authPassword);
      setAuthPassword('');
      if (createAccount && !sessionCreated) await signOutFromSupabase();
      const token = await getSupabaseAccessToken();
      setBackendToken(token ?? '');
      setBackendStatus(sessionCreated
        ? createAccount ? 'ACCOUNT CREATED · AUTHENTICATED' : 'SIGNED IN'
        : 'CHECK YOUR EMAIL TO CONFIRM THE ACCOUNT');
    } catch (error) {
      setBackendStatus(
        error instanceof Error ? `AUTHENTICATION FAILED · ${error.message}` : 'AUTHENTICATION FAILED',
      );
    }
  }

  async function signOut(): Promise<void> {
    await signOutFromSupabase();
    setBackendToken('');
    setBackendStatus('SIGNED OUT');
  }

  async function runBackendParticipation(nodeId: string, activityName: string): Promise<void> {
    if (!backendOrigin || !backendToken.trim()) {
      setBackendStatus('BACKEND ORIGIN/TOKEN REQUIRED');
      return;
    }
    if (backendParticipationSessionId) {
      const sessionId = backendParticipationSessionId;
      const completedAt = Date.now();
      const completion = await backendRequest(
        backendOrigin,
        backendToken,
        'POST',
        `/v1/sessions/${sessionId}/complete`,
        { completedAt },
        `complete-${sessionId}`,
      );
      setBackendStatus(completion.status === 200
        ? 'PARTICIPATION RECORDED · XP DEFERRED'
        : 'PARTICIPATION COMPLETION RETRY REQUIRED');
      if (completion.status === 200) setBackendParticipationSessionId(null);
      return;
    }
    const sessionId = makeStableId('session-participation');
    const created = await backendRequest(
      backendOrigin,
      backendToken,
      'POST',
      '/v1/sessions',
      {
        id: sessionId,
        category: 'participation',
        startedAt: Date.now(),
        nodeId,
        participation: {
          activityName,
          source: 'self_reported',
        },
      },
      `create-${sessionId}`,
    );
    if (created.status !== 201) {
      setBackendStatus(`PARTICIPATION SESSION REJECTED (${created.status})`);
      return;
    }
    const activated = await backendRequest(
      backendOrigin,
      backendToken,
      'POST',
      `/v1/sessions/${sessionId}/activate`,
      {},
      `activate-${sessionId}`,
    );
    if (activated.status !== 200) {
      setBackendStatus(`PARTICIPATION ACTIVATION REJECTED (${activated.status})`);
      return;
    }
    const observationId = makeStableId('observation-participation');
    const observation = await backendRequest(
      backendOrigin,
      backendToken,
      'POST',
      '/v1/observations',
      {
        id: observationId,
        sessionId,
        kind: 'participation',
        nodeId,
        observedAt: Date.now(),
        evidenceStatus: 'unverified',
        source: 'self_reported',
      },
      `observation-${observationId}`,
    );
    if (observation.status === 201) {
      const eventId = makeStableId('event-participation');
      await backendRequest(
        backendOrigin,
        backendToken,
        'POST',
        '/v1/events',
        {
          id: eventId,
          sessionId,
          kind: 'participation_observation',
          nodeId,
          occurredAt: Date.now(),
          evidenceStatus: 'unverified',
          observationIds: [observationId],
        },
        `event-${eventId}`,
      );
    }
    setBackendParticipationSessionId(sessionId);
    setBackendStatus('PARTICIPATION CLAIM RECORDED · XP DEFERRED');
  }

  async function submitWalkingObservation(
    sessionId: string,
    pending: PendingWalkingObservation,
  ): Promise<boolean> {
    const recovery = walkingRecoveryRef.current;
    if (!recovery || recovery.sessionId !== sessionId) return false;
    try {
      // The pending observation must be durable BEFORE the HTTP request starts.
      await persistWalkingRecovery();
      const observation = pending.observation;
      const result = await backendRequest<{ observation?: { id: string } }>(
        backendOrigin!, backendToken, 'POST', '/v1/observations',
        {
          id: pending.id,
          sessionId,
          kind: 'walking',
          observedAt: observation.observedAt,
          location: { latitude: observation.latitude, longitude: observation.longitude },
          evidenceStatus: 'unverified',
          source: observation.provenance,
          accuracyMeters: observation.accuracyMeters,
        },
        `observation-${pending.id}`,
      );
      if ((result.status !== 201 && result.status !== 200) ||
          !isExpectedWalkingObservation(result.value, {
            observationId: pending.id,
            sessionId,
          })) {
        setBackendStatus(`OBSERVATION RETRY REQUIRED (${result.status})`);
        return false;
      }
      const latest = walkingRecoveryRef.current;
      if (!latest || latest.sessionId !== sessionId) return false;
      latest.pending = latest.pending.filter((item) => item.id !== pending.id);
      if (!latest.observationIds.includes(pending.id)) latest.observationIds.push(pending.id);
      setBackendWalkingObservationIds([...latest.observationIds]);
      await persistWalkingRecovery();
      return true;
    } catch {
      setBackendStatus('OBSERVATION NETWORK/STORAGE RETRY REQUIRED');
      return false;
    }
  }

  async function startBackendWalking(): Promise<void> {
    if (!beginWalkingOperation()) return;
    try {
      if (walkingRecoveryRef.current || backendWalkingSessionId) {
        setBackendStatus('ACTIVE/RECOVERED WALK EXISTS; COMPLETE IT FIRST');
        return;
      }
      if (!backendOrigin || !backendToken.trim()) {
        setBackendStatus('BACKEND ORIGIN/TOKEN REQUIRED');
        return;
      }
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        setBackendStatus('LOCATION PERMISSION DENIED');
        return;
      }
      const recovery: WalkingRecovery = {
        sessionId: makeStableId('session-walking'),
        startedAt: Date.now(),
        observationIds: [],
        pending: [],
      };
      walkingRecoveryRef.current = recovery;
      const sessionId = recovery.sessionId;
      setBackendWalkingSessionId(sessionId);
      setBackendWalkingObservations([]);
      setBackendWalkingObservationIds([]);
      backendWalkingObservationsRef.current = [];
      setObservedWalkingDistance(null);
      const lifecycle = await ensureWalkingSession(
        recovery,
        persistWalkingRecovery,
        (method, path, body, key) =>
          backendRequest(backendOrigin, backendToken, method, path, body, key),
      );
      if (lifecycle !== 'active') {
        setBackendStatus('WALKING SESSION ALREADY COMPLETED; RECOVERY REQUIRED');
        return;
      }
      locationSubscriptionRef.current?.remove();
      walkingCaptureActiveRef.current = true;
      locationSubscriptionRef.current = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.Balanced, timeInterval: 3000, distanceInterval: 5 },
        (location) => {
          if (!walkingCaptureActiveRef.current ||
              walkingRecoveryRef.current?.sessionId !== sessionId) return;
          const observation: DeviceLocationObservation = {
            latitude: location.coords.latitude,
            longitude: location.coords.longitude,
            observedAt: location.timestamp,
            accuracyMeters: location.coords.accuracy ?? null,
            provenance: 'expo-foreground-location',
          };
          if (!isValidDeviceLocation(observation)) {
            setBackendStatus('MALFORMED LOCATION REJECTED');
            return;
          }
          const duplicate = backendWalkingObservationsRef.current.some((item) =>
            item.observedAt === observation.observedAt &&
            item.latitude === observation.latitude &&
            item.longitude === observation.longitude);
          if (duplicate) return;
          const next = [...backendWalkingObservationsRef.current, observation];
          backendWalkingObservationsRef.current = next;
          setBackendWalkingObservations(next);
          const pending: PendingWalkingObservation = {
            id: makeStableId('observation-walking'), observation,
          };
          const recovery = walkingRecoveryRef.current;
          if (!recovery || recovery.sessionId !== sessionId) return;
          recovery.pending.push(pending);
          const task = submitWalkingObservation(sessionId, pending).then(() => undefined);
          walkingPendingRequestsRef.current.add(task);
          void task.finally(() => walkingPendingRequestsRef.current.delete(task));
        },
      );
      setBackendStatus('WALKING OBSERVATIONS RECORDING');
    } catch {
      // If the backend session is already active, leave recovery intact for STOP retry.
      walkingCaptureActiveRef.current = false;
      locationSubscriptionRef.current?.remove();
      locationSubscriptionRef.current = null;
      setBackendStatus('WALK START FAILED; RECOVER/COMPLETE ACTIVE SESSION');
    } finally {
      endWalkingOperation();
    }
  }

  async function stopBackendWalking(): Promise<void> {
    if (!beginWalkingOperation()) return;
    try {
      if (!backendOrigin || !backendToken.trim()) {
        setBackendStatus('BACKEND ORIGIN/TOKEN REQUIRED');
        return;
      }
      const recovery = walkingRecoveryRef.current;
      if (!recovery || recovery.sessionId !== backendWalkingSessionId) {
        setBackendStatus('NO RECOVERABLE WALKING SESSION');
        return;
      }
      const sessionId = recovery.sessionId;
      walkingCaptureActiveRef.current = false;
      locationSubscriptionRef.current?.remove();
      locationSubscriptionRef.current = null;
      setObservedWalkingDistance(deriveObservedWalkingDistance(backendWalkingObservationsRef.current));

      const lifecycle = await ensureWalkingSession(
        recovery,
        persistWalkingRecovery,
        (method, path, body, key) =>
          backendRequest(backendOrigin, backendToken, method, path, body, key),
      );
      if (lifecycle === 'completed') {
        const history = await backendRequest<unknown>(
          backendOrigin, backendToken, 'GET', '/v1/history',
        );
        if (history.status !== 200 ||
            !isCompletedWalkingRecoveryResolved(history.value, recovery)) {
          setBackendStatus('COMPLETED WALK HAS UNRESOLVED EVIDENCE · RECOVERY RETAINED');
          return;
        }
        await AsyncStorage.removeItem(WALKING_RECOVERY_KEY);
        walkingRecoveryRef.current = null;
        setBackendWalkingSessionId(null);
        setBackendWalkingObservations([]);
        setBackendWalkingObservationIds([]);
        backendWalkingObservationsRef.current = [];
        setBackendStatus('WALKING ALREADY COMPLETED · RECOVERY CLEARED');
        return;
      }

      // Wait for all callbacks already started before snapshotting accepted evidence.
      const observationsSettled = await settlePendingWalkingObservations(
        walkingPendingRequestsRef.current,
        () => recovery.pending,
        (pending) => submitWalkingObservation(sessionId, pending),
      );
      if (!observationsSettled) {
        setBackendStatus('PENDING GPS OBSERVATIONS · PRESS STOP TO RETRY');
        return;
      }
      if (!recovery.finalization) {
        recovery.finalization = {
          eventId: `event-walking-${sessionId}`,
          occurredAt: Date.now(),
          completedAt: Date.now(),
          observationIds: [...recovery.observationIds],
        };
        // Freeze the exact event and completion payloads before transmitting them.
        await persistWalkingRecovery();
      }
      const completion = await finalizeWalkingSession(
        recovery,
        (method, path, body, key) =>
          backendRequest(backendOrigin, backendToken, method, path, body, key),
      );
      if (completion !== 'completed') {
        setBackendStatus(completion === 'event-rejected'
          ? 'EVENT REJECTED · PRESS STOP TO RETRY'
          : 'COMPLETION REJECTED · PRESS STOP TO RETRY');
        return;
      }
      // Clear storage first; if it fails, keep the in-memory retry identity.
      await AsyncStorage.removeItem(WALKING_RECOVERY_KEY);
      walkingRecoveryRef.current = null;
      setBackendWalkingSessionId(null);
      setBackendWalkingObservations([]);
      setBackendWalkingObservationIds([]);
      backendWalkingObservationsRef.current = [];
      setBackendStatus('WALKING RECORDED · XP DEFERRED');
    } catch {
      setBackendStatus('WALKING NETWORK/STORAGE RETRY REQUIRED');
    } finally {
      endWalkingOperation();
    }
  }

  if (!region) {
    return (
      <View style={styles.loading}>
        <StatusBar style="light" />

        <Text style={styles.logo}>
          PARADIGM
        </Text>

        <ActivityIndicator
          size="large"
          color="#ffffff"
        />

        <Text style={styles.loadingText}>
          {worldStatus}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar style="light" />

      <MapView
        style={StyleSheet.absoluteFill}
        initialRegion={region}
        showsUserLocation={!!userLocation}
        showsCompass={false}
      >
        {!NODE_INTERACTION_PREVIEW_ENABLED && nodes.map((node) => (
          <Marker
            key={node.id}
            coordinate={node.coordinate}
            onPress={() => setSelectedNode(node)}
            title={node.name}
            description={`${node.state} · +${node.xp} XP`}
          >
            <View
              style={[
                styles.node,

                node.state === 'BOOSTED' &&
                  styles.boostedNode,

                node.state === 'FAMILIAR' &&
                  styles.familiarNode,

                node.state === 'NEW' &&
                  styles.newNode,
              ]}
            >
              <Text style={styles.nodeEmoji}>
                {node.emoji}
              </Text>
            </View>
          </Marker>
        ))}
      </MapView>

      <View style={styles.topBar}>
        <View>
          <Text style={styles.logo}>
            PARADIGM
          </Text>

          <View style={styles.liveRow}>
            <View style={styles.liveDot} />

            <Text style={styles.liveText}>
              {worldStatus}
            </Text>
          </View>
        </View>

        {NODE_INTERACTION_PREVIEW_ENABLED ? (
          <View style={styles.xpBox}>
            <Text style={styles.xpLabel}>PREVIEW · READ ONLY</Text>
          </View>
        ) : (
          <View style={styles.xpBox}>
            <Text style={styles.xpValue}>{xpToday}</Text>
            <Text style={styles.xpLabel}>XP TODAY</Text>
          </View>
        )}
      </View>

      {backendOrigin ? (
        <View style={styles.backendPanel}>
          <Text style={styles.backendStatus}>{backendStatus}</Text>
          {walkingHydrationFailed ? (
            <Pressable
              onPress={() => void hydrateWalkingRecovery()}
              style={styles.backendButton}
            >
              <Text style={styles.backendButtonText}>RETRY WALK RECOVERY LOAD</Text>
            </Pressable>
          ) : null}
          {BACKEND_AUTH_MODE === 'development' ? (
            <>
              <TextInput
                value={backendToken}
                onChangeText={setBackendToken}
                placeholder="Local development API token"
                placeholderTextColor="#888"
                autoCapitalize="none"
                secureTextEntry
                style={styles.backendInput}
              />
              <Pressable onPress={() => void saveBackendToken()} style={styles.backendButton}>
                <Text style={styles.backendButtonText}>SAVE LOCAL DEVELOPMENT TOKEN</Text>
              </Pressable>
            </>
          ) : backendToken ? (
            <Pressable onPress={() => void signOut()} style={styles.backendButton}>
              <Text style={styles.backendButtonText}>SIGN OUT</Text>
            </Pressable>
          ) : (
            <>
              <TextInput
                value={authEmail}
                onChangeText={setAuthEmail}
                placeholder="Email"
                placeholderTextColor="#888"
                autoCapitalize="none"
                keyboardType="email-address"
                autoComplete="email"
                style={styles.backendInput}
              />
              <TextInput
                value={authPassword}
                onChangeText={setAuthPassword}
                placeholder="Password"
                placeholderTextColor="#888"
                autoCapitalize="none"
                secureTextEntry
                autoComplete="password"
                style={styles.backendInput}
              />
              <Pressable
                onPress={() => void authenticateSupabase(false)}
                style={styles.backendButton}
              >
                <Text style={styles.backendButtonText}>SIGN IN</Text>
              </Pressable>
              <Pressable
                onPress={() => void authenticateSupabase(true)}
                style={styles.backendButton}
              >
                <Text style={styles.backendButtonText}>CREATE ACCOUNT</Text>
              </Pressable>
            </>
          )}
          <Pressable
            disabled={!walkingHydrated || walkingBusy}
            onPress={() =>
              backendWalkingSessionId
                ? void stopBackendWalking()
                : void startBackendWalking()}
            style={styles.backendButton}
          >
            <Text style={styles.backendButtonText}>
              {walkingBusy ? 'WALKING REQUEST IN PROGRESS' :
                !walkingHydrated ? 'LOADING WALK RECOVERY' :
                backendWalkingSessionId ? 'STOP WALKING · COMPLETE' : 'START BACKEND WALKING'}
            </Text>
          </Pressable>
          {observedWalkingDistance !== null ? (
            <Text style={styles.backendStatus}>
              OBSERVED DISTANCE: {Math.round(observedWalkingDistance)} m (Haversine from device readings)
            </Text>
          ) : null}
        </View>
      ) : null}

      {NODE_INTERACTION_PREVIEW_ENABLED ? (
        <NodeInteractionPreview />
      ) : selectedNode ? (
        <View style={styles.bottomPanel}>
          <View style={styles.debugSignals}>
            <Text style={styles.debugSignalText}>
              sessions: {behavioralSignals.completedSessionCount}
            </Text>
            <Text style={styles.debugSignalText}>
              nodes: {behavioralSignals.distinctNodeCount}
            </Text>
            <Text style={styles.debugSignalText}>
              xp: {behavioralSignals.totalCompletedXp}
            </Text>
            <Text style={styles.debugSignalText}>
              avg ms: {behavioralSignals.averageSessionDurationMs}
            </Text>
            <Text style={styles.debugSignalText}>
              last: {behavioralSignals.lastCompletedAt ?? '—'}
            </Text>
            <Text style={styles.debugSignalText}>
              streak: {behavioralSignals.consecutiveSameNodeCompletions}
            </Text>
          </View>

          <View style={styles.nodePanelHeader}>
            <View>
              <Text style={styles.nodePanelState}>
                {selectedNode.id === 'court' &&
                activeSession?.nodeId === selectedNode.id
                  ? 'PARTICIPATING'
                  : selectedNode.state}
              </Text>

              <Text style={styles.nodePanelTitle}>
                {selectedNode.emoji} {selectedNode.name}
              </Text>
            </View>

            <Pressable
              onPress={() => setSelectedNode(null)}
              style={styles.closeButton}
            >
              <Text style={styles.closeButtonText}>×</Text>
            </Pressable>
          </View>

          <Text style={styles.nodePanelXP}>
            +{selectedNode.xp} XP opportunity
          </Text>

          <Text style={styles.nodePanelMeaning}>
            {selectedNode.id === 'court' &&
              'Activity is happening here. Participate to build court history.'}

            {selectedNode.id === 'bodega' &&
              'A familiar place in your world. Repeated visits strengthen your relationship here.'}

            {selectedNode.id === 'transit' &&
              'Movement is boosted in this zone right now.'}

            {selectedNode.id === 'park' &&
              'New territory. Explore this place to begin building history.'}
          </Text>

          <Pressable
            onPress={() => {
              if (backendOrigin) {
                void runBackendParticipation(
                  selectedNode.id,
                  selectedNode.id === 'court' ? 'Court participation' : selectedNode.name,
                );
                return;
              }
              if (selectedNode.id !== 'court') return;

              if (activeSession?.nodeId === selectedNode.id) {
                const completedAt = Date.now();
                const nextXp = xpToday + selectedNode.xp;
                const completedSession: CompletedSession = {
                  nodeId: selectedNode.id,
                  nodeName: selectedNode.name,
                  startedAt: activeSession.startedAt,
                  completedAt,
                  xpAwarded: selectedNode.xp,
                };
                const nextCompletedSessions = [
                  ...completedSessions,
                  completedSession,
                ];

                setXpToday(nextXp);
                setCompletedSessions(nextCompletedSessions);
                setActiveSession(null);

                AsyncStorage.setItem(
                  PARADIGM_MEMORY_KEY,
                  JSON.stringify({
                    xpToday: nextXp,
                    completedSessions: nextCompletedSessions,
                  }),
                ).catch(() => undefined);
                return;
              }

              setActiveSession({
                nodeId: selectedNode.id,
                startedAt: Date.now(),
              });
            }}
            style={styles.participateButton}
          >
            <Text style={styles.participateButtonText}>
              {backendOrigin && selectedNode.id === 'court'
                ? (backendParticipationSessionId
                  ? 'COMPLETE BACKEND PARTICIPATION · DEFER XP'
                  : 'BEGIN BACKEND PARTICIPATION · DEFER XP')
                : selectedNode.id === 'court' &&
              activeSession?.nodeId === selectedNode.id
                ? 'COMPLETE PARTICIPATION'
                : selectedNode.id === 'court'
                  ? 'BEGIN PARTICIPATION'
                  : 'VIEW OPPORTUNITY'}
            </Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.bottomPanel}>
          <Text style={styles.worldTitle}>
            YOUR WORLD IS ACTIVE
          </Text>

          <Text style={styles.worldSubtitle}>
            Move through the city. Participate. Build history.
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },

  loading: {
    flex: 1,
    backgroundColor: '#101014',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
  },

  loadingText: {
    color: '#9b9ba3',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 1,
  },

  topBar: {
    position: 'absolute',
    top: 58,
    left: 18,
    right: 18,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',

    backgroundColor:
      'rgba(15,15,19,0.92)',

    borderRadius: 18,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },

  logo: {
    color: '#ffffff',
    fontWeight: '800',
    fontSize: 20,
    letterSpacing: 2,
  },

  liveRow: {
    marginTop: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },

  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 7,
    backgroundColor: '#7DFF89',
  },

  liveText: {
    color: '#aaaaaf',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },

  xpBox: {
    alignItems: 'flex-end',
  },

  xpValue: {
    color: '#ffffff',
    fontSize: 24,
    fontWeight: '800',
  },

  xpLabel: {
    color: '#aaaaaf',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 1,
  },

  node: {
    width: 48,
    height: 48,
    borderRadius: 24,

    backgroundColor: '#16161D',

    borderWidth: 3,
    borderColor: '#ffffff',

    justifyContent: 'center',
    alignItems: 'center',
  },

  boostedNode: {
    borderColor: '#B79CFF',
    transform: [{ scale: 1.14 }],
  },

  familiarNode: {
    borderColor: '#78D7FF',
  },

  newNode: {
    borderStyle: 'dashed',
  },

  nodeEmoji: {
    fontSize: 22,
  },

  bottomPanel: {
    position: 'absolute',
    left: 18,
    right: 18,
    bottom: 40,

    backgroundColor:
      'rgba(15,15,19,0.94)',

    borderRadius: 20,
    padding: 18,
  },

  worldTitle: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 1.2,
  },

  worldSubtitle: {
    color: '#aaaaaf',
    marginTop: 5,
    fontSize: 13,
  },

  debugSignals: {
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 14,
  },

  debugSignalText: {
    color: '#d7d7dc',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 2,
  },

  nodePanelHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },

nodePanelState: {
  color: '#7DFF89',
  fontSize: 10,
  fontWeight: '800',
  letterSpacing: 1.4,
  marginBottom: 5,
},

nodePanelTitle: {
  color: '#ffffff',
  fontSize: 21,
  fontWeight: '800',
},

nodePanelXP: {
  color: '#ffffff',
  fontSize: 14,
  fontWeight: '700',
  marginTop: 16,
},

nodePanelMeaning: {
  color: '#aaaaaf',
  fontSize: 13,
  lineHeight: 19,
  marginTop: 7,
},

closeButton: {
  width: 34,
  height: 34,
  borderRadius: 17,
  backgroundColor: '#292930',
  alignItems: 'center',
  justifyContent: 'center',
},

closeButtonText: {
  color: '#ffffff',
  fontSize: 24,
  lineHeight: 26,
},

participateButton: {
  backgroundColor: '#ffffff',
  borderRadius: 14,
  paddingVertical: 14,
  alignItems: 'center',
  marginTop: 18,
},

participateButtonText: {
  color: '#101014',
  fontSize: 12,
  fontWeight: '900',
  letterSpacing: 1,
},
backendPanel: {
  position: 'absolute',
  top: 130,
  left: 18,
  right: 18,
  backgroundColor: 'rgba(15,15,19,0.94)',
  borderRadius: 16,
  padding: 12,
  gap: 8,
},
backendStatus: {
  color: '#d7d7dc',
  fontSize: 10,
  fontWeight: '800',
  letterSpacing: 0.7,
},
backendInput: {
  height: 38,
  borderRadius: 10,
  backgroundColor: '#292930',
  color: '#ffffff',
  paddingHorizontal: 10,
  fontSize: 12,
},
backendButton: {
  height: 38,
  borderRadius: 10,
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: '#ffffff',
},
backendButtonText: {
  color: '#101014',
  fontSize: 10,
  fontWeight: '900',
  letterSpacing: 0.8,
},
});