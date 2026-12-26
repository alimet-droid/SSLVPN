export type AuthMethod = 'password' | 'saml' | 'fortitoken' | 'cert';

export type PerAppMode = 'off' | 'auto_connect' | 'split_only';

export type ConnectionAction =
  | 'connected'
  | 'disconnected'
  | 'probe_ok'
  | 'probe_fail'
  | 'launched_android'
  | 'bypassed_network';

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

export interface AndroidAppPreset {
  packageName: string;
  label: string;
  category: string;
}

export const PRESET_ANDROID_APPS: AndroidAppPreset[] = [
  { packageName: 'com.microsoft.rdc.androidx', label: 'Microsoft Remote Desktop', category: 'Uzak Masaüstü' },
  { packageName: 'com.sap.fiori.client', label: 'SAP Fiori / ERP', category: 'Kurumsal ERP' },
  { packageName: 'com.microsoft.office.outlook', label: 'Microsoft Outlook', category: 'E-Posta' },
  { packageName: 'com.microsoft.teams', label: 'Microsoft Teams', category: 'İletişim' },
  { packageName: 'com.termux', label: 'Termux / SSH', category: 'Terminal' },
  { packageName: 'com.sonelli.juicessh', label: 'JuiceSSH', category: 'Terminal' },
  { packageName: 'com.android.chrome', label: 'Chrome (İntranet)', category: 'Tarayıcı' },
  { packageName: 'com.anydesk.anydeskandroid', label: 'AnyDesk', category: 'Uzak Destek' },
  { packageName: 'com.Slack', label: 'Slack', category: 'İletişim' },
  { packageName: 'org.mozilla.firefox', label: 'Firefox (İç Ağ)', category: 'Tarayıcı' },
];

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
    id: 'local_office_main',
    ownerId: 'local',
    name: 'İş Yeri Ana SSL VPN',
    host: 'vpn.sirketiniz.com',
    port: 10443,
    realm: '',
    username: 'ad.soyad',
    authMethod: 'password',
    trustedCert: '',
    useDtls: false,
    splitTunnel: true,
    alwaysOn: false,
    autoReconnect: true,
    ignoreInvalidCert: false,
    pinnedShortcut: true,
    quickTileEnabled: true,
    quickTileLabel: 'Ofis VPN',
    perAppMode: 'auto_connect',
    autoTriggerApps: ['com.microsoft.rdc.androidx', 'com.sap.fiori.client'],
    bypassNetworks: ['Sirket-WiFi-5G', 'Merkez-Kurumsal'],
    shortcutOrder: 1,
    lastLatencyMs: 0,
    notes: 'Kullanıcı adı ve parola ile bağımsız SSL VPN profili (FortiClient gerektirmez).',
    createdAtMs: Date.now() - 86400000,
    updatedAtMs: Date.now() - 3600000,
  },
  {
    id: 'local_datacenter_ops',
    ownerId: 'local',
    name: 'Tablet / Saha Erişim VPN',
    host: 'uzak.sirketiniz.com',
    port: 443,
    realm: '',
    username: 'ad.soyad',
    authMethod: 'password',
    trustedCert: '',
    useDtls: false,
    splitTunnel: false,
    alwaysOn: true,
    autoReconnect: true,
    ignoreInvalidCert: false,
    pinnedShortcut: true,
    quickTileEnabled: false,
    quickTileLabel: 'Saha VPN',
    perAppMode: 'split_only',
    autoTriggerApps: ['com.microsoft.rdc.androidx', 'com.android.chrome'],
    bypassNetworks: ['Sirket-WiFi-5G'],
    shortcutOrder: 2,
    lastLatencyMs: 0,
    notes: 'Android telefon ve tablet için tam tünel SSL VPN profili.',
    createdAtMs: Date.now() - 172800000,
    updatedAtMs: Date.now() - 7200000,
  },
];
