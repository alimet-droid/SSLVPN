import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  History,
  Moon,
  Plus,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Zap,
} from 'lucide-react';
import { generateDocId, sanitizeVpnDraft } from './lib/vpnStorage';
import {
  DEFAULT_LOCAL_PROFILES,
  type ConnectionAction,
  type ConnectionLog,
  type InstalledAndroidApp,
  type ProbeResult,
  type VpnProfile,
  type VpnProfileDraft,
} from './types/vpn';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator } from './components/PWAInstallButton';
import { QuickControlDeck, type NativeTunnelStatus } from './components/QuickControlDeck';
import { ProfileManager } from './components/ProfileManager';
import { AndroidBridgeView } from './components/AndroidBridgeView';
import { ConnectionHistoryView } from './components/ConnectionHistoryView';

type TabKey = 'shortcuts' | 'profiles' | 'android' | 'history';

interface NativeAndroidBridge {
  isNativeApp?: () => boolean;
  getNativeSavedProfileJson?: () => string;
  probeGatewayJson?: (host: string, port: number) => string;
  getInstalledAppsJson?: () => string;
  saveExportFile?: (filename: string, content: string, mimeType: string) => string;
  syncActiveProfile?: (profileJson: string) => void;
  saveEncryptedPassword?: (profileId: string, password: string) => void;
  hasEncryptedPassword?: (profileId: string) => boolean;
  hasUsageAccessPermission?: () => boolean;
  openUsageAccessSettings?: () => void;
  getCurrentWifiSsid?: () => string;
  checkTrustedNetworkBypass?: () => string;
  connectVpn?: (ephemeralPassword: string) => void;
  disconnectVpn?: () => void;
  getTunnelStatusJson?: () => string;
}

function getNativeBridge(): NativeAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { FortiQuickAndroid?: NativeAndroidBridge }).FortiQuickAndroid;
  return bridge?.isNativeApp?.() ? bridge : null;
}

const LOCAL_PROFILES_KEY = 'fortiquick_local_profiles_v1';
const LOCAL_LOGS_KEY = 'fortiquick_local_logs_v1';
const THEME_KEY = 'fortiquick_theme_v1';

function loadLocalProfiles(): VpnProfile[] {
  try {
    const raw = localStorage.getItem(LOCAL_PROFILES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // Fallback to native saved profile or default
  }

  try {
    const nativeRaw = getNativeBridge()?.getNativeSavedProfileJson?.();
    if (nativeRaw) {
      const p = JSON.parse(nativeRaw) as Record<string, unknown>;
      if (typeof p.host === 'string' && p.host.trim().length > 0) {
        const now = Date.now();
        return [
          {
            id: typeof p.id === 'string' && p.id ? p.id : generateDocId('local'),
            ownerId: 'local',
            name: typeof p.name === 'string' && p.name ? p.name : 'SSL VPN',
            host: p.host.trim(),
            port: Number(p.port) || 443,
            realm: typeof p.realm === 'string' ? p.realm : '',
            username: typeof p.username === 'string' ? p.username : '',
            authMethod: 'password',
            trustedCert: typeof p.trustedCert === 'string' ? p.trustedCert : '',
            useDtls: false,
            splitTunnel: p.splitTunnel !== false,
            alwaysOn: false,
            autoReconnect: true,
            ignoreInvalidCert: p.ignoreInvalidCert !== false,
            pinnedShortcut: true,
            quickTileEnabled: true,
            quickTileLabel:
              typeof p.quickTileLabel === 'string' && p.quickTileLabel
                ? p.quickTileLabel
                : typeof p.name === 'string' && p.name
                  ? p.name
                  : 'SSL VPN',
            perAppMode:
              p.perAppMode === 'auto_connect' || p.perAppMode === 'split_only'
                ? p.perAppMode
                : 'off',
            autoTriggerApps: Array.isArray(p.autoTriggerApps) ? p.autoTriggerApps.map(String) : [],
            bypassNetworks: Array.isArray(p.bypassNetworks) ? p.bypassNetworks.map(String) : [],
            shortcutOrder: 1,
            lastLatencyMs: 0,
            notes: '',
            createdAtMs: now,
            updatedAtMs: now,
          },
        ];
      }
    }
  } catch {
    // Ignore parse failure
  }

  return DEFAULT_LOCAL_PROFILES;
}

function loadLocalLogs(): ConnectionLog[] {
  try {
    const raw = localStorage.getItem(LOCAL_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadInstalledAndroidApps(): InstalledAndroidApp[] {
  try {
    const raw = getNativeBridge()?.getInstalledAppsJson?.();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is InstalledAndroidApp =>
          Boolean(item) &&
          typeof item.packageName === 'string' &&
          typeof item.label === 'string' &&
          item.packageName.trim().length > 0,
      )
      .map((item) => ({
        packageName: item.packageName.trim(),
        label: item.label.trim() || item.packageName.trim(),
      }));
  } catch {
    return [];
  }
}

function syncProfileToNative(bridge: NativeAndroidBridge | null, profile: VpnProfile | null): void {
  if (!bridge || !profile) return;
  bridge.syncActiveProfile?.(
    JSON.stringify({
      id: profile.id,
      name: profile.name,
      host: profile.host,
      port: profile.port,
      realm: profile.realm,
      username: profile.username,
      trustedCert: profile.trustedCert,
      splitTunnel: profile.splitTunnel,
      ignoreInvalidCert: profile.ignoreInvalidCert,
      quickTileLabel: profile.quickTileLabel || profile.name,
      perAppMode: profile.perAppMode,
      autoTriggerApps: profile.autoTriggerApps,
      bypassNetworks: profile.bypassNetworks,
    }),
  );
}

function AppContent() {
  const [profiles, setProfiles] = useState<VpnProfile[]>(loadLocalProfiles);
  const [logs, setLogs] = useState<ConnectionLog[]>(loadLocalLogs);
  const [installedApps, setInstalledApps] = useState<InstalledAndroidApp[]>(loadInstalledAndroidApps);

  const [activeTab, setActiveTab] = useState<TabKey>('shortcuts');
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [editingProfile, setEditingProfile] = useState<VpnProfile | 'new' | null>(null);

  const [connectedProfileId, setConnectedProfileId] = useState<string | null>(null);
  const [connectedSinceMs, setConnectedSinceMs] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [currentWifiSsid, setCurrentWifiSsid] = useState('');
  const [trustedNetworkAlert, setTrustedNetworkAlert] = useState<{ ssid: string } | null>(null);

  // Ephemeral in-memory password (optionally encrypted in Android Keystore on-device)
  const [sessionPassword, setSessionPassword] = useState('');
  const [rememberOnDevice, setRememberOnDevice] = useState(true);
  const [nativeStatus, setNativeStatus] = useState<NativeTunnelStatus>(() => ({
    isNativeApp: Boolean(getNativeBridge()),
    state: 'DISCONNECTED',
    detail: 'Kapalı',
    ip: '',
    hasSavedPassword: false,
    logs: [],
    currentWifiSsid: '',
    matchedBypassSsid: '',
    hasUsageAccess: false,
    isWatcherRunning: false,
    hasVpnConsent: false,
  }));

  const [probingId, setProbingId] = useState<string | null>(null);
  const [lastProbe, setLastProbe] = useState<ProbeResult | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  });

  const deepLinkHandledRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_KEY, darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage error
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_PROFILES_KEY, JSON.stringify(profiles));
    } catch {
      // Ignore storage error
    }
  }, [profiles]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_LOGS_KEY, JSON.stringify(logs));
    } catch {
      // Ignore storage error
    }
  }, [logs]);

  // Refresh installed Android apps list when running inside the APK
  useEffect(() => {
    const list = loadInstalledAndroidApps();
    if (list.length > 0) {
      setInstalledApps(list);
    }
  }, []);

  const activeProfile = useMemo(() => {
    if (profiles.length === 0) return null;
    if (selectedProfileId) {
      const found = profiles.find((p) => p.id === selectedProfileId);
      if (found) return found;
    }
    return profiles.find((p) => p.quickTileEnabled) ?? profiles[0];
  }, [profiles, selectedProfileId]);

  // Sync active profile to standalone Android APK VpnService & Quick Settings Tile
  useEffect(() => {
    const bridge = getNativeBridge();
    if (!bridge || !activeProfile) return;
    syncProfileToNative(bridge, activeProfile);

    const hasSaved = Boolean(bridge.hasEncryptedPassword?.(activeProfile.id));
    setNativeStatus((prev) => ({ ...prev, isNativeApp: true, hasSavedPassword: hasSaved }));
  }, [activeProfile]);

  // Poll native Android VpnService status ONLY when running inside the Android APK
  useEffect(() => {
    const bridge = getNativeBridge();
    if (!bridge) return;
    const poll = () => {
      try {
        const raw = bridge.getTunnelStatusJson?.();
        if (!raw) return;
        const parsed = JSON.parse(raw) as {
          state?: NativeTunnelStatus['state'];
          detail?: string;
          ip?: string;
          logs?: string[];
          currentWifiSsid?: string;
          matchedBypassSsid?: string;
          hasUsageAccess?: boolean;
          isWatcherRunning?: boolean;
          hasVpnConsent?: boolean;
        };
        setNativeStatus((prev) => ({
          ...prev,
          isNativeApp: true,
          state: parsed.state ?? 'DISCONNECTED',
          detail: parsed.detail ?? 'Kapalı',
          ip: parsed.ip ?? '',
          hasSavedPassword: activeProfile
            ? Boolean(bridge.hasEncryptedPassword?.(activeProfile.id))
            : false,
          logs: Array.isArray(parsed.logs) ? parsed.logs.map(String) : [],
          currentWifiSsid: typeof parsed.currentWifiSsid === 'string' ? parsed.currentWifiSsid : '',
          matchedBypassSsid:
            typeof parsed.matchedBypassSsid === 'string' ? parsed.matchedBypassSsid : '',
          hasUsageAccess: Boolean(parsed.hasUsageAccess),
          isWatcherRunning: Boolean(parsed.isWatcherRunning),
          hasVpnConsent: Boolean(parsed.hasVpnConsent),
        }));
      } catch {
        // Ignore parse error
      }
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    window.addEventListener('focus', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
    };
  }, [activeProfile]);

  const effectiveConnected = nativeStatus.isNativeApp
    ? nativeStatus.state === 'CONNECTED'
    : Boolean(connectedProfileId);

  useEffect(() => {
    if (!effectiveConnected || !connectedSinceMs) {
      if (effectiveConnected && !connectedSinceMs) {
        setConnectedSinceMs(Date.now());
      } else {
        setElapsedSec(0);
      }
      return;
    }
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - connectedSinceMs) / 1000)));
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [effectiveConnected, connectedSinceMs]);

  const appendLog = useCallback(
    (profile: VpnProfile, action: ConnectionAction, durationSec = 0, latencyMs = 0) => {
      const nextLog: ConnectionLog = {
        id: generateDocId('log'),
        ownerId: 'local',
        profileId: profile.id,
        profileName: profile.name,
        host: profile.host,
        port: profile.port,
        action,
        durationSec,
        latencyMs,
        createdAtMs: Date.now(),
      };
      setLogs((prev) => [nextLog, ...prev].slice(0, 50));
    },
    [],
  );

  useEffect(() => {
    if (!connectedProfileId || !activeProfile || connectedProfileId !== activeProfile.id) return;
    const ssid = currentWifiSsid.trim();
    if (!ssid) return;
    const matchesBypass = activeProfile.bypassNetworks.some(
      (n) => n.toLowerCase() === ssid.toLowerCase(),
    );
    if (matchesBypass) {
      const duration = connectedSinceMs ? Math.floor((Date.now() - connectedSinceMs) / 1000) : 0;
      getNativeBridge()?.disconnectVpn?.();
      setConnectedProfileId(null);
      setConnectedSinceMs(null);
      appendLog(activeProfile, 'bypassed_network', duration, 0);
      showToast(`Güvenilen ağ (${ssid}) algılandı — VPN otomatik pas geçildi.`);
    }
  }, [currentWifiSsid, connectedProfileId, connectedSinceMs, activeProfile, appendLog, showToast]);

  const handleOpenUsageAccessSettings = useCallback(() => {
    const bridge = getNativeBridge();
    if (bridge?.openUsageAccessSettings) {
      bridge.openUsageAccessSettings();
      showToast('Kullanım Erişimi listesinden FortiQuick iznini etkinleştirin.');
    }
  }, [showToast]);

  const handleToggleVpn = useCallback(
    async (profile: VpnProfile) => {
      const bridge = getNativeBridge();
      const ssid = currentWifiSsid.trim();
      const manualBypassMatch =
        Boolean(ssid) &&
        profile.bypassNetworks.some((n) => n.toLowerCase() === ssid.toLowerCase())
          ? ssid
          : '';

      if (bridge) {
        syncProfileToNative(bridge, profile);
      }

      const nativeBypassMatch =
        bridge?.checkTrustedNetworkBypass?.()?.trim() ||
        (nativeStatus.currentWifiSsid &&
        profile.bypassNetworks.some(
          (n) => n.toLowerCase() === nativeStatus.currentWifiSsid.toLowerCase(),
        )
          ? nativeStatus.currentWifiSsid
          : '');

      const matchedTrustedSsid = nativeBypassMatch || manualBypassMatch;
      if (matchedTrustedSsid) {
        setTrustedNetworkAlert({ ssid: matchedTrustedSsid });
        appendLog(profile, 'bypassed_network', 0, 0);
        showToast(`Güvenilen ağdasınız (${matchedTrustedSsid}) — VPN bağlantısı açılmadı.`);
        return;
      }

      setTrustedNetworkAlert(null);

      const currentlyOn = bridge
        ? nativeStatus.state === 'CONNECTED' || nativeStatus.state === 'CONNECTING'
        : connectedProfileId === profile.id;

      if (currentlyOn) {
        const duration = connectedSinceMs
          ? Math.max(1, Math.floor((Date.now() - connectedSinceMs) / 1000))
          : 0;
        bridge?.disconnectVpn?.();
        setConnectedProfileId(null);
        setConnectedSinceMs(null);
        appendLog(profile, 'disconnected', duration, 0);
        showToast(`${profile.name} bağlantısı kapatıldı.`);
        return;
      }

      if (bridge) {
        if (!profile.username.trim()) {
          showToast('Bağlanmak için lütfen kullanıcı adınızı girin.');
          return;
        }
        const hasStoredPass = Boolean(bridge.hasEncryptedPassword?.(profile.id));
        if (!sessionPassword && !hasStoredPass) {
          showToast('Bağlanmak için lütfen VPN parolanızı girin.');
          return;
        }
        if (sessionPassword && rememberOnDevice) {
          bridge.saveEncryptedPassword?.(profile.id, sessionPassword);
        }
        bridge.connectVpn?.(sessionPassword);
        setSelectedProfileId(profile.id);
        setConnectedProfileId(profile.id);
        setConnectedSinceMs(Date.now());
        appendLog(profile, 'launched_android', 0, profile.lastLatencyMs || 0);
        showToast(`${profile.name} yerleşik Android SSL VPN tüneli başlatılıyor...`);
      } else {
        setSelectedProfileId(profile.id);
        setConnectedProfileId(profile.id);
        setConnectedSinceMs(Date.now());
        appendLog(profile, 'connected', 0, profile.lastLatencyMs || 0);
        showToast(`${profile.name} oturumu aktif (gerçek tünel için Android APK kullanın).`);
      }
    },
    [
      appendLog,
      connectedProfileId,
      connectedSinceMs,
      currentWifiSsid,
      nativeStatus.currentWifiSsid,
      nativeStatus.state,
      rememberOnDevice,
      sessionPassword,
      showToast,
    ],
  );

  useEffect(() => {
    if (deepLinkHandledRef.current || profiles.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    const actionParam = params.get('action');
    const shortcutParam = params.get('shortcut');

    if (tabParam === 'profiles' || tabParam === 'android' || tabParam === 'history' || tabParam === 'shortcuts') {
      setActiveTab(tabParam);
    }

    if (shortcutParam) {
      const target = profiles.find((p) => p.id === shortcutParam);
      if (target) {
        setSelectedProfileId(target.id);
        if (actionParam === 'toggle') {
          void handleToggleVpn(target);
        }
      }
      deepLinkHandledRef.current = true;
    } else if (actionParam === 'quick-toggle') {
      const defaultProfile = profiles.find((p) => p.quickTileEnabled) ?? profiles[0];
      if (defaultProfile) {
        void handleToggleVpn(defaultProfile);
      }
      deepLinkHandledRef.current = true;
    }
  }, [profiles, handleToggleVpn]);

  const handleProbeRaw = useCallback(
    async (host: string, port: number, realm: string): Promise<ProbeResult> => {
      const bridge = getNativeBridge();
      if (bridge?.probeGatewayJson) {
        try {
          const raw = bridge.probeGatewayJson(host, port);
          const data = JSON.parse(raw) as ProbeResult;
          setLastProbe(data);
          return data;
        } catch {
          const fallback: ProbeResult = {
            reachable: false,
            host,
            port,
            error: 'Yerleşik TLS sunucu testi tamamlanamadı.',
          };
          setLastProbe(fallback);
          return fallback;
        }
      }

      try {
        const response = await fetch('/api/vpn/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ host, port, realm }),
        });
        const data = (await response.json()) as ProbeResult;
        setLastProbe(data);
        return data;
      } catch {
        const fallback: ProbeResult = {
          reachable: false,
          host,
          port,
          error: 'Sunucu testi servisine ulaşılamadı.',
        };
        setLastProbe(fallback);
        return fallback;
      }
    },
    [],
  );

  const handleProbeGateway = useCallback(
    async (profile: VpnProfile) => {
      setProbingId(profile.id);
      try {
        const res = await handleProbeRaw(profile.host, profile.port, profile.realm);
        if (res.reachable && typeof res.latencyMs === 'number') {
          setProfiles((prev) =>
            prev.map((p) =>
              p.id === profile.id
                ? {
                    ...p,
                    lastLatencyMs: res.latencyMs ?? p.lastLatencyMs,
                    trustedCert: res.sha256Fingerprint || p.trustedCert,
                    updatedAtMs: Date.now(),
                  }
                : p,
            ),
          );
          appendLog(profile, 'probe_ok', 0, res.latencyMs);
          showToast(`${profile.host} erişilebilir (${res.latencyMs} ms).`);
        } else {
          appendLog(profile, 'probe_fail', 0, 0);
          showToast(res.error || 'Sunucu erişilemedi.');
        }
      } finally {
        setProbingId(null);
      }
    },
    [appendLog, handleProbeRaw, showToast],
  );

  const handleSaveProfile = useCallback(
    async (draft: VpnProfileDraft, existingId?: string) => {
      const clean = sanitizeVpnDraft(draft);
      const now = Date.now();
      if (existingId) {
        setProfiles((prev) =>
          prev.map((p) => {
            if (p.id !== existingId) return p;
            const updated: VpnProfile = { ...p, ...clean, updatedAtMs: now };
            if (activeProfile?.id === existingId) {
              syncProfileToNative(getNativeBridge(), updated);
            }
            return updated;
          }),
        );
        showToast('Profil güncellendi.');
      } else {
        const newProfile: VpnProfile = {
          id: generateDocId('local'),
          ownerId: 'local',
          ...clean,
          createdAtMs: now,
          updatedAtMs: now,
        };
        setProfiles((prev) => [...prev, newProfile]);
        setSelectedProfileId(newProfile.id);
        syncProfileToNative(getNativeBridge(), newProfile);
        showToast('Yeni profil eklendi.');
      }
    },
    [activeProfile?.id, showToast],
  );

  const handleUpdateUsername = useCallback((profileId: string, nextUsername: string) => {
    const clean = nextUsername.slice(0, 120);
    setProfiles((prev) =>
      prev.map((p) => {
        if (p.id !== profileId) return p;
        const updated: VpnProfile = { ...p, username: clean, updatedAtMs: Date.now() };
        syncProfileToNative(getNativeBridge(), updated);
        return updated;
      }),
    );
  }, []);

  const handleUpdateQuickTileLabel = useCallback(
    (profileId: string, nextLabel: string) => {
      const trimmed = nextLabel.trim().slice(0, 24);
      if (!trimmed) {
        showToast('Kare etiketi boş bırakılamaz.');
        return;
      }
      const now = Date.now();
      setProfiles((prev) =>
        prev.map((p) => {
          if (p.id !== profileId) return p;
          const updated: VpnProfile = {
            ...p,
            quickTileLabel: trimmed,
            quickTileEnabled: true,
            updatedAtMs: now,
          };
          syncProfileToNative(getNativeBridge(), updated);
          return updated;
        }),
      );
      showToast(`Quick Settings karesi güncellendi: ${trimmed}`);
    },
    [showToast],
  );

  const handleDeleteProfile = useCallback(
    async (profileId: string) => {
      if (connectedProfileId === profileId) {
        getNativeBridge()?.disconnectVpn?.();
        setConnectedProfileId(null);
        setConnectedSinceMs(null);
      }
      setProfiles((prev) => prev.filter((p) => p.id !== profileId));
      showToast('Profil silindi.');
    },
    [connectedProfileId, showToast],
  );

  const handleDeleteLog = useCallback(async (logId: string) => {
    setLogs((prev) => prev.filter((item) => item.id !== logId));
  }, []);

  const navItems: { id: TabKey; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'shortcuts', label: 'Kısayollar', shortLabel: 'Kısayol', icon: Zap },
    { id: 'profiles', label: 'Profiller', shortLabel: 'Profiller', icon: SlidersHorizontal },
    { id: 'android', label: 'Android APK', shortLabel: 'Android', icon: Smartphone },
    { id: 'history', label: 'Geçmiş', shortLabel: 'Geçmiş', icon: History },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Desktop Top Bar (Strict 3-Zone Top Bar Contract) + Mobile Compact Top Bar */}
      <header className="sticky top-0 z-30 bg-white/90 dark:bg-[#0F172A]/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 lg:h-16 flex items-center justify-between gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('shortcuts')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 flex items-center gap-2"
          >
            <Shield className="w-5 h-5 text-[#D92D20] shrink-0" />
            <span>FortiQuick</span>
          </button>

          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium" aria-label="Ana gezinme">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'text-[#D92D20] dark:text-red-400 underline underline-offset-8 decoration-2'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Açık temaya geç' : 'Koyu temaya geç'}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('profiles');
                setEditingProfile('new');
              }}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#D92D20] text-white text-xs font-semibold hover:bg-[#B42318] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              Yeni Profil
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-5 pb-24 lg:pb-12">
        {activeTab === 'shortcuts' && (
          <QuickControlDeck
            profiles={profiles}
            activeProfile={activeProfile}
            installedApps={installedApps}
            connectedProfileId={connectedProfileId}
            elapsedSec={elapsedSec}
            currentWifiSsid={currentWifiSsid}
            onChangeWifiSsid={setCurrentWifiSsid}
            trustedNetworkAlert={trustedNetworkAlert}
            onDismissTrustedAlert={() => setTrustedNetworkAlert(null)}
            onOpenUsageAccessSettings={handleOpenUsageAccessSettings}
            sessionPassword={sessionPassword}
            onChangeSessionPassword={setSessionPassword}
            onUpdateUsername={handleUpdateUsername}
            rememberOnDevice={rememberOnDevice}
            onChangeRememberOnDevice={setRememberOnDevice}
            nativeStatus={nativeStatus}
            probingId={probingId}
            lastProbe={lastProbe}
            onSelectProfile={setSelectedProfileId}
            onToggleVpn={handleToggleVpn}
            onProbeGateway={handleProbeGateway}
            onEditProfile={(profile) => {
              setActiveTab('profiles');
              setEditingProfile(profile);
            }}
            onOpenAndroidBridge={() => setActiveTab('android')}
            onCreateProfile={() => {
              setActiveTab('profiles');
              setEditingProfile('new');
            }}
          />
        )}

        {activeTab === 'profiles' && (
          <ProfileManager
            profiles={profiles}
            activeProfileId={activeProfile?.id ?? null}
            installedApps={installedApps}
            isNativeApp={nativeStatus.isNativeApp}
            hasUsageAccess={nativeStatus.hasUsageAccess}
            currentNativeWifiSsid={nativeStatus.currentWifiSsid}
            onOpenUsageAccessSettings={handleOpenUsageAccessSettings}
            editingProfile={editingProfile}
            onStartEdit={setEditingProfile}
            onSelectProfile={setSelectedProfileId}
            onSaveProfile={handleSaveProfile}
            onDeleteProfile={handleDeleteProfile}
            onProbeRaw={handleProbeRaw}
          />
        )}

        {activeTab === 'android' && (
          <AndroidBridgeView
            profiles={profiles}
            activeProfile={activeProfile}
            installedApps={installedApps}
            connectedProfileId={connectedProfileId}
            currentWifiSsid={currentWifiSsid}
            isNativeApp={nativeStatus.isNativeApp}
            onSelectProfile={setSelectedProfileId}
            onToggleVpn={handleToggleVpn}
            onUpdateQuickTileLabel={handleUpdateQuickTileLabel}
            onNotify={showToast}
            onEditProfile={(profile) => {
              setActiveTab('profiles');
              setEditingProfile(profile);
            }}
          />
        )}

        {activeTab === 'history' && (
          <ConnectionHistoryView logs={logs} onDeleteLog={handleDeleteLog} />
        )}
      </main>

      <nav
        aria-label="Mobil alt gezinme"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe"
      >
        <div className="grid grid-cols-4 h-16">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex flex-col items-center justify-center min-h-[44px] transition-colors ${
                  active
                    ? 'text-[#D92D20] dark:text-red-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-medium tracking-tight mt-1">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-20 lg:bottom-6 right-4 z-50 max-w-sm rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-3 text-xs font-medium shadow-lg"
        >
          {toastMessage}
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
