import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type { ConnectionAction, ConnectionLog, VpnProfile, VpnProfileDraft } from '../types/vpn';

const HOST_REGEX = /^[a-zA-Z0-9.-]+$/;
const REALM_REGEX = /^[a-zA-Z0-9_\-/]*$/;
const CERT_REGEX = /^[a-fA-F0-9:]*$/;

export function sanitizeVpnDraft(draft: VpnProfileDraft): VpnProfileDraft {
  const cleanHost = draft.host
    .trim()
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .replace(/[^a-zA-Z0-9.-]/g, '')
    .slice(0, 253);

  const cleanRealm = draft.realm
    .trim()
    .replace(/[^a-zA-Z0-9_\-/]/g, '')
    .slice(0, 100);

  const cleanCert = draft.trustedCert
    .trim()
    .replace(/[^a-fA-F0-9:]/g, '')
    .slice(0, 128);

  const cleanPort = Math.min(65535, Math.max(1, Math.round(Number(draft.port) || 443)));

  const cleanApps = Array.from(
    new Set(
      draft.autoTriggerApps
        .map((item) => item.trim().slice(0, 120))
        .filter((item) => item.length >= 2),
    ),
  ).slice(0, 10);

  const cleanNetworks = Array.from(
    new Set(
      draft.bypassNetworks
        .map((item) => item.trim().slice(0, 64))
        .filter((item) => item.length >= 1),
    ),
  ).slice(0, 10);

  return {
    name: draft.name.trim().slice(0, 80) || 'Yeni SSL VPN',
    host: HOST_REGEX.test(cleanHost) && cleanHost.length > 0 ? cleanHost : 'vpn.example.com',
    port: cleanPort,
    realm: REALM_REGEX.test(cleanRealm) ? cleanRealm : '',
    username: draft.username.trim().slice(0, 120),
    authMethod: draft.authMethod,
    trustedCert: CERT_REGEX.test(cleanCert) ? cleanCert : '',
    useDtls: Boolean(draft.useDtls),
    splitTunnel: Boolean(draft.splitTunnel),
    alwaysOn: Boolean(draft.alwaysOn),
    autoReconnect: Boolean(draft.autoReconnect),
    ignoreInvalidCert: Boolean(draft.ignoreInvalidCert),
    pinnedShortcut: Boolean(draft.pinnedShortcut),
    quickTileEnabled: Boolean(draft.quickTileEnabled),
    quickTileLabel: (draft.quickTileLabel.trim() || draft.name.trim()).slice(0, 24),
    perAppMode: draft.perAppMode,
    autoTriggerApps: cleanApps,
    bypassNetworks: cleanNetworks,
    shortcutOrder: Math.min(100, Math.max(0, Math.round(Number(draft.shortcutOrder) || 0))),
    lastLatencyMs: Math.min(60000, Math.max(0, Math.round(Number(draft.lastLatencyMs) || 0))),
    notes: draft.notes.trim().slice(0, 300),
  };
}

export function generateDocId(prefix: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}_${randomPart}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

function tsToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number') return val;
  return Date.now();
}

export function subscribeUserProfiles(
  uid: string,
  onData: (profiles: VpnProfile[]) => void,
  onError?: (err: Error) => void,
): () => void {
  const path = 'vpn_profiles';
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('shortcutOrder', 'asc'),
    limit(50),
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const list: VpnProfile[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId ?? uid),
          name: String(data.name ?? ''),
          host: String(data.host ?? ''),
          port: Number(data.port ?? 443),
          realm: String(data.realm ?? ''),
          username: String(data.username ?? ''),
          authMethod: data.authMethod ?? 'password',
          trustedCert: String(data.trustedCert ?? ''),
          useDtls: Boolean(data.useDtls),
          splitTunnel: Boolean(data.splitTunnel),
          alwaysOn: Boolean(data.alwaysOn),
          autoReconnect: Boolean(data.autoReconnect),
          ignoreInvalidCert: Boolean(data.ignoreInvalidCert),
          pinnedShortcut: Boolean(data.pinnedShortcut),
          quickTileEnabled: Boolean(data.quickTileEnabled),
          quickTileLabel: String(data.quickTileLabel ?? data.name ?? 'VPN').slice(0, 24),
          perAppMode: data.perAppMode ?? 'off',
          autoTriggerApps: Array.isArray(data.autoTriggerApps) ? data.autoTriggerApps.map(String) : [],
          bypassNetworks: Array.isArray(data.bypassNetworks) ? data.bypassNetworks.map(String) : [],
          shortcutOrder: Number(data.shortcutOrder ?? 0),
          lastLatencyMs: Number(data.lastLatencyMs ?? 0),
          notes: String(data.notes ?? ''),
          createdAtMs: tsToMs(data.createdAt),
          updatedAtMs: tsToMs(data.updatedAt),
        };
      });
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    },
  );
}

export function subscribeUserLogs(
  uid: string,
  onData: (logs: ConnectionLog[]) => void,
  onError?: (err: Error) => void,
): () => void {
  const path = 'connection_logs';
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(50),
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const list: ConnectionLog[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId ?? uid),
          profileId: String(data.profileId ?? ''),
          profileName: String(data.profileName ?? ''),
          host: String(data.host ?? ''),
          port: Number(data.port ?? 443),
          action: (data.action ?? 'connected') as ConnectionAction,
          durationSec: Number(data.durationSec ?? 0),
          latencyMs: Number(data.latencyMs ?? 0),
          createdAtMs: tsToMs(data.createdAt),
        };
      });
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    },
  );
}

export async function createCloudProfile(uid: string, draft: VpnProfileDraft): Promise<string> {
  const profileId = generateDocId('prof');
  const path = `vpn_profiles/${profileId}`;
  const clean = sanitizeVpnDraft(draft);
  try {
    await setDoc(doc(db, 'vpn_profiles', profileId), {
      ownerId: uid,
      ...clean,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return profileId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudProfile(profileId: string, draft: VpnProfileDraft): Promise<void> {
  const path = `vpn_profiles/${profileId}`;
  const clean = sanitizeVpnDraft(draft);
  try {
    await updateDoc(doc(db, 'vpn_profiles', profileId), {
      ...clean,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateCloudProfileProbe(
  profileId: string,
  lastLatencyMs: number,
  trustedCert?: string,
): Promise<void> {
  const path = `vpn_profiles/${profileId}`;
  const payload: Record<string, unknown> = {
    lastLatencyMs: Math.min(60000, Math.max(0, Math.round(lastLatencyMs))),
    updatedAt: serverTimestamp(),
  };
  if (typeof trustedCert === 'string') {
    payload.trustedCert = trustedCert.replace(/[^a-fA-F0-9:]/g, '').slice(0, 128);
  }
  try {
    await updateDoc(doc(db, 'vpn_profiles', profileId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudProfile(profileId: string): Promise<void> {
  const path = `vpn_profiles/${profileId}`;
  try {
    await deleteDoc(doc(db, 'vpn_profiles', profileId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createCloudLog(
  uid: string,
  profile: VpnProfile,
  action: ConnectionAction,
  durationSec = 0,
  latencyMs = 0,
): Promise<void> {
  const logId = generateDocId('log');
  const path = `connection_logs/${logId}`;
  try {
    await setDoc(doc(db, 'connection_logs', logId), {
      ownerId: uid,
      profileId: profile.id,
      profileName: profile.name.slice(0, 80),
      host: profile.host.slice(0, 253),
      port: Math.min(65535, Math.max(1, Math.round(profile.port))),
      action,
      durationSec: Math.min(864000, Math.max(0, Math.round(durationSec))),
      latencyMs: Math.min(60000, Math.max(0, Math.round(latencyMs))),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCloudLog(logId: string): Promise<void> {
  const path = `connection_logs/${logId}`;
  try {
    await deleteDoc(doc(db, 'connection_logs', logId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
