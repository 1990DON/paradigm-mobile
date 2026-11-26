import { NodeRecord, UserRecord } from './canonicalDomain';
import { SessionPersistence } from './sessionProcessor';

export type NodeRegistryEntry = {
  id: string;
  name: string;
  category: 'walking' | 'presence' | 'participation' | 'mixed';
  verificationStatus: 'unverified' | 'verified';
  geographicSource: string;
  provenance: string;
  version: number;
  updatedAt: number;
  canonical: NodeRecord;
};

export type NodeRegistration = Omit<NodeRegistryEntry, 'version' | 'updatedAt'>;

export type HttpReplay = {
  replayKey: string;
  userId: string;
  route: string;
  requestHash: string;
  responseStatus: number;
  response: unknown;
};

export interface BackendPersistence extends SessionPersistence {
  close(): void | Promise<void>;
  healthcheck(): void | Promise<void>;
  ensureUser(user: UserRecord): void | Promise<void>;
  seedLegacyNodes(nodes: readonly NodeRecord[], updatedAt: number): void | Promise<void>;
  listNodeRegistry(): NodeRegistryEntry[] | Promise<NodeRegistryEntry[]>;
  getNodeRegistry(id: string): NodeRegistryEntry | null | Promise<NodeRegistryEntry | null>;
  registerNode(node: NodeRegistration, updatedAt: number): NodeRegistryEntry | Promise<NodeRegistryEntry>;
  getHttpReplay(key: string, userId: string, route: string): HttpReplay | null | Promise<HttpReplay | null>;
  saveHttpReplay(replay: HttpReplay): void | Promise<void>;
  acquireHttpReplayLock(key: string, userId: string, route: string): Promise<() => Promise<void>>;
}
