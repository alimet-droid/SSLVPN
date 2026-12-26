/**
 * Phase 0 Payload-First Security TDD specification for Firestore Rules.
 * Verifies all 12 Dirty Dozen payloads are rejected with PERMISSION_DENIED.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  path: string;
  operation: 'create' | 'update' | 'get' | 'list' | 'delete';
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Profile Create',
    path: '/vpn_profiles/prof_1',
    operation: 'create',
    auth: null,
    payload: { ownerId: 'user_a', name: 'Office', host: 'vpn.example.com', port: 443 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified Email Write',
    path: '/vpn_profiles/prof_2',
    operation: 'create',
    auth: { uid: 'user_a', email_verified: false },
    payload: { ownerId: 'user_a', name: 'Office', host: 'vpn.example.com', port: 443 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Identity Spoofing on Create',
    path: '/vpn_profiles/prof_3',
    operation: 'create',
    auth: { uid: 'attacker', email_verified: true },
    payload: { ownerId: 'victim', name: 'Hijack', host: 'vpn.example.com', port: 443 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Cross-Tenant Profile Read',
    path: '/vpn_profiles/victim_prof',
    operation: 'get',
    auth: { uid: 'attacker', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Blanket List Scraping',
    path: '/vpn_profiles',
    operation: 'list',
    auth: { uid: 'attacker', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Shadow Field Injection (password / isAdmin)',
    path: '/vpn_profiles/prof_6',
    operation: 'create',
    auth: { uid: 'user_a', email_verified: true },
    payload: { ownerId: 'user_a', name: 'Office', host: 'vpn.example.com', port: 443, password: 'plain', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'ID Poisoning with Invalid Characters',
    path: '/vpn_profiles/invalid$id!123',
    operation: 'create',
    auth: { uid: 'user_a', email_verified: true },
    payload: { ownerId: 'user_a', name: 'Office', host: 'vpn.example.com', port: 443 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Immutable ownerId / createdAt Tampering',
    path: '/vpn_profiles/prof_existing',
    operation: 'update',
    auth: { uid: 'user_a', email_verified: true },
    payload: { ownerId: 'user_b' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Client Timestamp Forgery',
    path: '/vpn_profiles/prof_9',
    operation: 'create',
    auth: { uid: 'user_a', email_verified: true },
    payload: { ownerId: 'user_a', createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'autoTriggerApps Array Overflow (>10 items)',
    path: '/vpn_profiles/prof_existing',
    operation: 'update',
    auth: { uid: 'user_a', email_verified: true },
    payload: {
      autoTriggerApps: Array.from({ length: 11 }, (_, i) => `com.example.app${i}`),
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Orphaned Connection Log Referencing Foreign Profile',
    path: '/connection_logs/log_11',
    operation: 'create',
    auth: { uid: 'attacker', email_verified: true },
    payload: { ownerId: 'attacker', profileId: 'victim_prof', action: 'connected' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Immutable Connection Log Tampering',
    path: '/connection_logs/log_existing',
    operation: 'update',
    auth: { uid: 'user_a', email_verified: true },
    payload: { durationSec: 99999 },
    expected: 'PERMISSION_DENIED',
  },
];
