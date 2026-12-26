export type AuthMethod = 'password' | 'saml' | 'fortitoken' | 'cert';

export type PerAppMode = 'off' | 'auto_connect' | 'split_only';

export type ConnectionAction =
  | 'connected'
  | 'disconnected'
  | 'probe_ok'
  | 'probe_fail'
  | 'launched_android'
  | 'bypassed_network';

export interface InstalledAndroidApp {
  packageName: string;
  label: string;
}

export interface VpnProfile {
  id: string;
  ownerId: string;
  name: string;
  host: string;
  port: number;
  realm: string;
  username: string;
  authMethod: AuthMethod;
  trustedCert: string;
  useDtls: boolean;
  splitTunnel: boolean;
  alwaysOn: boolean;
  autoReconnect: boolean;
  ignoreInvalidCert: boolean;
  pinnedShortcut: boolean;
  quickTileEnabled: boolean;
  quickTileLabel: string;
  perAppMode: PerAppMode;
  autoTriggerApps: string[];
  bypassNetworks: string[];
  shortcutOrder: number;
  lastLatencyMs: number;
  notes: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export type VpnProfileDraft = Omit<VpnProfile, 'id' | 'ownerId' | 'createdAtMs' | 'updatedAtMs'>;

export interface ConnectionLog {
  id: string;
  ownerId: string;
  profileId: string;
  profileName: string;
  host: string;
  port: number;
  action: ConnectionAction;
  durationSec: number;
  latencyMs: number;
  createdAtMs: number;
}

export interface ProbeResult {
  reachable: boolean;
  host: string;
  port: number;
  resolvedIp?: string;
  latencyMs?: number;
  tlsProtocol?: string;
  authorized?: boolean;
  certSubject?: string;
  certIssuer?: string;
  certValidTo?: string;
  sha256Fingerprint?: string;
  fortiGateDetected?: boolean;
  httpStatus?: number | null;
  error?: string;
}

export const AUTH_METHOD_LABELS: Record<AuthMethod, string> = {
  password: 'Kullanıcı Adı & Parola',
  saml: 'SAML SSO (Kurumsal)',
  fortitoken: 'FortiToken (2FA / OTP)',
  cert: 'İstemci Sertifikası',
};

export const PER_APP_MODE_LABELS: Record<PerAppMode, string> = {
  off: 'Kapalı',
  auto_connect: 'Uygulama Açılınca Otomatik Bağlan',
  split_only: 'Yalnızca Seçili Uygulamaları Tünelle',
};

export const ACTION_LABELS: Record<ConnectionAction, string> = {
  connected: 'SSL VPN Açıldı',
  disconnected: 'SSL VPN Kapatıldı',
  probe_ok: 'Sunucu Erişilebilir',
  probe_fail: 'Sunucu Hatası',
  launched_android: 'Android Tüneli Başlatıldı',
  bypassed_network: 'Güvenilen Ağda Pas Geçildi',
};

export const DEFAULT_LOCAL_PROFILES: VpnProfile[] = [
  {
    id: 'local_akdeniz_vpn',
    ownerId: 'local',
    name: 'AkdenizVPN',
    host: 'sslvpn.akdeniz.edu.tr',
    port: 443,
    realm: '',
    username: '',
    authMethod: 'password',
    trustedCert: '',
    useDtls: false,
    splitTunnel: true,
    alwaysOn: false,
    autoReconnect: true,
    ignoreInvalidCert: true,
    pinnedShortcut: true,
    quickTileEnabled: true,
    quickTileLabel: 'AkdenizVPN',
    perAppMode: 'off',
    autoTriggerApps: [],
    bypassNetworks: [],
    shortcutOrder: 1,
    lastLatencyMs: 0,
    notes: '',
    createdAtMs: Date.now() - 86400000,
    updatedAtMs: Date.now() - 3600000,
  },
];
