import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  Cloud,
  CloudOff,
  History,
  LogOut,
  Moon,
  Plus,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Zap,
} from 'lucide-react';
import { auth, googleProvider } from './lib/firebase';
import {
  createCloudLog,
  createCloudProfile,
  deleteCloudLog,
  deleteCloudProfile,
  generateDocId,
  sanitizeVpnDraft,
  subscribeUserLogs,
  subscribeUserProfiles,
  updateCloudProfile,
  updateCloudProfileProbe,
} from './lib/vpnStorage';
import {
  DEFAULT_LOCAL_PROFILES,
  type ConnectionAction,
  type ConnectionLog,
  type ProbeResult,
  type VpnProfile,
  type VpnProfileDraft,
} from './types/vpn';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { QuickControlDeck, type NativeTunnelStatus, type VpnEngineMode } from './components/QuickControlDeck';
import { ProfileManager } from './components/ProfileManager';
import { AndroidBridgeView } from './components/AndroidBridgeView';
import { ConnectionHistoryView } from './components/ConnectionHistoryView';

type TabKey = 'shortcuts' | 'profiles' | 'android' | 'history';

interface NativeAndroidBridge {
  isNativeApp?: () => boolean;
  isOpenConnectInstalled?: () => boolean;
  setEngineMode?: (mode: string) => void;
  launchOpenConnect?: () => void;
  syncActiveProfile?: (profileJson: string) => void;
  saveEncryptedPassword?: (profileId: string, password: string) => void;
  hasEncryptedPassword?: (profileId: string) => boolean;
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
    if (!raw) return DEFAULT_LOCAL_PROFILES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_LOCAL_PROFILES;
  } catch {
    return DEFAULT_LOCAL_PROFILES;
  }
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

function AppContent() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [cloudProfiles, setCloudProfiles] = useState<VpnProfile[]>([]);
  const [cloudLogs, setCloudLogs] = useState<ConnectionLog[]>([]);
  const [localProfiles, setLocalProfiles] = useState<VpnProfile[]>(loadLocalProfiles);
  const [localLogs, setLocalLogs] = useState<ConnectionLog[]>(loadLocalLogs);

  const [activeTab, setActiveTab] = useState<TabKey>('shortcuts');
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [editingProfile, setEditingProfile] = useState<VpnProfile | 'new' | null>(null);

  const [connectedProfileId, setConnectedProfileId] = useState<string | null>(null);
  const [connectedSinceMs, setConnectedSinceMs] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [currentWifiSsid, setCurrentWifiSsid] = useState('');

  // Ephemeral in-memory password (never synced to cloud or localStorage; optionally encrypted in Android Keystore)
  const [sessionPassword, setSessionPassword] = useState('');
  const [rememberOnDevice, setRememberOnDevice] = useState(true);
  const [engineMode, setEngineMode] = useState<VpnEngineMode>(() => {
    try {
      const saved = localStorage.getItem('fortiquick_engine_mode_v1');
      return saved === 'openconnect' ? 'openconnect' : 'builtin';
    } catch {
      return 'builtin';
    }
  });
  const [nativeStatus, setNativeStatus] = useState<NativeTunnelStatus>(() => ({
    isNativeApp: Boolean(getNativeBridge()),
    state: 'DISCONNECTED',
    detail: 'Kapalı',
    ip: '',
    hasSavedPassword: false,
    openConnectInstalled: Boolean(getNativeBridge()?.isOpenConnectInstalled?.()),
    logs: [],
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
      localStorage.setItem(LOCAL_PROFILES_KEY, JSON.stringify(localProfiles));
    } catch {
      // Ignore storage error
    }
  }, [localProfiles]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_LOGS_KEY, JSON.stringify(localLogs));
    } catch {
      // Ignore storage error
    }
  }, [localLogs]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const uid = user?.uid ?? null;
  useEffect(() => {
    if (!authReady || !uid) {
      setCloudProfiles([]);
      setCloudLogs([]);
      return;
    }
    setSyncError(null);

    const unsubProfiles = subscribeUserProfiles(
      uid,
      (list) => setCloudProfiles(list),
      () => setSyncError('Bulut profilleri okunurken yetki veya bağlantı hatası oluştu.'),
    );

    const unsubLogs = subscribeUserLogs(
      uid,
      (list) => setCloudLogs(list),
      () => setSyncError('Bağlantı geçmişi senkronize edilemedi.'),
    );

    return () => {
      unsubProfiles();
      unsubLogs();
    };
  }, [authReady, uid]);

  const isCloudMode = Boolean(uid);
  const profiles = isCloudMode ? cloudProfiles : localProfiles;
  const logs = isCloudMode ? cloudLogs : localLogs;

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
    bridge.syncActiveProfile?.(
      JSON.stringify({
        id: activeProfile.id,
        name: activeProfile.name,
        host: activeProfile.host,
        port: activeProfile.port,
        realm: activeProfile.realm,
        username: activeProfile.username,
        trustedCert: activeProfile.trustedCert,
        splitTunnel: activeProfile.splitTunnel,
        ignoreInvalidCert: activeProfile.ignoreInvalidCert,
        quickTileLabel: activeProfile.quickTileLabel || activeProfile.name,
        perAppMode: activeProfile.perAppMode,
        autoTriggerApps: activeProfile.autoTriggerApps,
        bypassNetworks: activeProfile.bypassNetworks,
      }),
    );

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
          openConnectInstalled?: boolean;
          logs?: string[];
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
          openConnectInstalled: Boolean(parsed.openConnectInstalled),
          logs: Array.isArray(parsed.logs) ? parsed.logs.map(String) : [],
        }));
      } catch {
        // Ignore parse error
      }
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    return () => window.clearInterval(timer);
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
    async (profile: VpnProfile, action: ConnectionAction, durationSec = 0, latencyMs = 0) => {
      if (uid) {
        await createCloudLog(uid, profile, action, durationSec, latencyMs);
        return;
      }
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
      setLocalLogs((prev) => [nextLog, ...prev].slice(0, 50));
    },
    [uid],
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
      void appendLog(activeProfile, 'bypassed_network', duration, 0);
      showToast(`Güvenilen ağ (${ssid}) algılandı — VPN otomatik pas geçildi.`);
    }
  }, [currentWifiSsid, connectedProfileId, connectedSinceMs, activeProfile, appendLog, showToast]);

  const handleToggleVpn = useCallback(
    async (profile: VpnProfile) => {
      const bridge = getNativeBridge();
      const ssid = currentWifiSsid.trim();
      const isBypassed =
        Boolean(ssid) &&
        profile.bypassNetworks.some((n) => n.toLowerCase() === ssid.toLowerCase());

      if (isBypassed) {
        await appendLog(profile, 'bypassed_network', 0, 0);
        showToast(`"${ssid}" güvenilen ağ listesinde — VPN bağlantısı pas geçildi.`);
        return;
      }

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
        await appendLog(profile, 'disconnected', duration, 0);
        showToast(`${profile.name} bağlantısı kapatıldı.`);
        return;
      }

      // Starting connection
      if (engineMode === 'openconnect') {
        if (bridge) {
          bridge.launchOpenConnect?.();
          await appendLog(profile, 'launched_android', 0, profile.lastLatencyMs || 0);
          showToast('OpenConnect (F-Droid) başlatıldı.');
        } else {
          showToast('OpenConnect motoru Android APK üzerinde net.openconnect_vpn.android uygulamasını açar.');
        }
        return;
      }

      if (bridge) {
        const hasStoredPass = Boolean(bridge.hasEncryptedPassword?.(profile.id));
        if (!sessionPassword && !hasStoredPass) {
          showToast('Bağlanmak için lütfen iş yeri VPN parolanızı girin.');
          return;
        }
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
        if (sessionPassword && rememberOnDevice) {
          bridge.saveEncryptedPassword?.(profile.id, sessionPassword);
        }
        bridge.connectVpn?.(sessionPassword);
        setSelectedProfileId(profile.id);
        setConnectedProfileId(profile.id);
        setConnectedSinceMs(Date.now());
        await appendLog(profile, 'launched_android', 0, profile.lastLatencyMs || 0);
        showToast(`${profile.name} yerleşik Android SSL VPN tüneli başlatılıyor...`);
      } else {
        setSelectedProfileId(profile.id);
        setConnectedProfileId(profile.id);
        setConnectedSinceMs(Date.now());
        await appendLog(profile, 'connected', 0, profile.lastLatencyMs || 0);
        showToast(`${profile.name} oturumu aktif (gerçek tünel için Android APK kullanın).`);
      }
    },
    [
      appendLog,
      connectedProfileId,
      connectedSinceMs,
      currentWifiSsid,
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
          if (uid) {
            await updateCloudProfileProbe(
              profile.id,
              res.latencyMs,
              res.sha256Fingerprint || profile.trustedCert,
            );
          } else {
            setLocalProfiles((prev) =>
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
          }
          await appendLog(profile, 'probe_ok', 0, res.latencyMs);
          showToast(`${profile.host} erişilebilir (${res.latencyMs} ms).`);
        } else {
          await appendLog(profile, 'probe_fail', 0, 0);
          showToast(res.error || 'Sunucu erişilemedi.');
        }
      } finally {
        setProbingId(null);
      }
    },
    [appendLog, handleProbeRaw, showToast, uid],
  );

  const handleSaveProfile = useCallback(
    async (draft: VpnProfileDraft, existingId?: string) => {
      if (uid) {
        if (existingId) {
          await updateCloudProfile(existingId, draft);
          showToast('SSL VPN profili bulutta güncellendi.');
        } else {
          const newId = await createCloudProfile(uid, draft);
          setSelectedProfileId(newId);
          showToast('Yeni SSL VPN profili buluta kaydedildi.');
        }
        return;
      }

      const clean = sanitizeVpnDraft(draft);
      const now = Date.now();
      if (existingId) {
        setLocalProfiles((prev) =>
          prev.map((p) => (p.id === existingId ? { ...p, ...clean, updatedAtMs: now } : p)),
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
        setLocalProfiles((prev) => [...prev, newProfile]);
        setSelectedProfileId(newProfile.id);
        showToast('Yeni profil eklendi.');
      }
    },
    [showToast, uid],
  );

  const handleDeleteProfile = useCallback(
    async (profileId: string) => {
      if (connectedProfileId === profileId) {
        getNativeBridge()?.disconnectVpn?.();
        setConnectedProfileId(null);
        setConnectedSinceMs(null);
      }
      if (uid) {
        await deleteCloudProfile(profileId);
        showToast('Profil silindi.');
        return;
      }
      setLocalProfiles((prev) => prev.filter((p) => p.id !== profileId));
      showToast('Profil silindi.');
    },
    [connectedProfileId, showToast, uid],
  );

  const handleDeleteLog = useCallback(
    async (logId: string) => {
      if (uid) {
        await deleteCloudLog(logId);
        return;
      }
      setLocalLogs((prev) => prev.filter((item) => item.id !== logId));
    },
    [uid],
  );

  const handleSignIn = async () => {
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
      showToast('Google hesabı bağlandı — profilleriniz telefon ve tabletinizle eşitleniyor.');
    } catch {
      showToast('Giriş iptal edildi veya popup engellendi.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    showToast('Bulut oturumu kapatıldı.');
  };

  const handleImportSamplesToCloud = async () => {
    if (!uid) return;
    for (const sample of DEFAULT_LOCAL_PROFILES) {
      const { id: _id, ownerId: _owner, createdAtMs: _c, updatedAtMs: _u, ...draft } = sample;
      await createCloudProfile(uid, draft);
    }
    showToast('Örnek iş yeri profilleri bulut hesabınıza eklendi.');
  };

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
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 lg:h-16 flex items-center justify-between gap-8">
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

          <div className="shrink-0">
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
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
          <div className="flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-400 min-w-0">
            {isCloudMode ? (
              <>
                <Cloud className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate">
                  Telefon &amp; Tablet Eşitlemesi Aktif · <strong className="text-slate-800 dark:text-slate-200">{user?.email}</strong>
                </span>
              </>
            ) : (
              <>
                <CloudOff className="w-4 h-4 text-slate-400 shrink-0" />
                <span className="truncate">
                  Cihaz İçi Mod · Telefon ve tabletiniz arasında profilleri eşitlemek için giriş yapın
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />

            {isCloudMode ? (
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Çıkış
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                disabled={authBusy}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-60"
              >
                <Cloud className="w-3.5 h-3.5" />
                {authBusy ? 'Bağlanıyor...' : 'Google ile Eşitle'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Açık temaya geç' : 'Koyu temaya geç'}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {syncError && (
          <div className="mb-5 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 px-4 py-3 text-xs text-red-700 dark:text-red-300">
            {syncError}
          </div>
        )}

        {isCloudMode && profiles.length === 0 && activeTab === 'shortcuts' && (
          <div className="mb-6 rounded-2xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Bulut hesabınız hazır — henüz kayıtlı VPN profili yok
              </p>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Kendi iş yeri SSL VPN sunucunuzu ekleyebilir veya başlangıç şablonlarını yükleyip düzenleyebilirsiniz.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleImportSamplesToCloud}
                className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                Şablon Profilleri Yükle
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('profiles');
                  setEditingProfile('new');
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#D92D20] text-white text-xs font-medium hover:bg-[#B42318] whitespace-nowrap"
              >
                Profil Ekle
              </button>
            </div>
          </div>
        )}

        {activeTab === 'shortcuts' && (
          <QuickControlDeck
            profiles={profiles}
            activeProfile={activeProfile}
            connectedProfileId={connectedProfileId}
            elapsedSec={elapsedSec}
            currentWifiSsid={currentWifiSsid}
            onChangeWifiSsid={setCurrentWifiSsid}
            sessionPassword={sessionPassword}
            onChangeSessionPassword={setSessionPassword}
            rememberOnDevice={rememberOnDevice}
            onChangeRememberOnDevice={setRememberOnDevice}
            engineMode={engineMode}
            onChangeEngineMode={(mode) => {
              setEngineMode(mode);
              try {
                localStorage.setItem('fortiquick_engine_mode_v1', mode);
              } catch {
                // Ignore
              }
              getNativeBridge()?.setEngineMode?.(mode);
            }}
            onLaunchOpenConnect={() => {
              const bridge = getNativeBridge();
              if (bridge?.launchOpenConnect) {
                bridge.launchOpenConnect();
              } else {
                showToast('Android cihazınızda OpenConnect (F-Droid) uygulamasını kurup bağlanabilirsiniz.');
              }
            }}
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
            connectedProfileId={connectedProfileId}
            currentWifiSsid={currentWifiSsid}
            isNativeApp={nativeStatus.isNativeApp}
            onSelectProfile={setSelectedProfileId}
            onToggleVpn={handleToggleVpn}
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
