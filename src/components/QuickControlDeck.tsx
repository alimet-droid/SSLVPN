import React, { useMemo, useState } from 'react';
import {
  Activity,
  AppWindow,
  Eye,
  EyeOff,
  KeyRound,
  Power,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { InstalledAndroidApp, ProbeResult, VpnProfile } from '../types/vpn';
import { AUTH_METHOD_LABELS } from '../types/vpn';

export interface NativeTunnelStatus {
  isNativeApp: boolean;
  state: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'BYPASSED' | 'ERROR';
  detail: string;
  ip: string;
  hasSavedPassword: boolean;
  logs: string[];
  currentWifiSsid: string;
  matchedBypassSsid: string;
  hasUsageAccess: boolean;
  isWatcherRunning: boolean;
  hasVpnConsent: boolean;
}

interface QuickControlDeckProps {
  profiles: VpnProfile[];
  activeProfile: VpnProfile | null;
  installedApps: InstalledAndroidApp[];
  connectedProfileId: string | null;
  elapsedSec: number;
  currentWifiSsid: string;
  onChangeWifiSsid: (ssid: string) => void;
  trustedNetworkAlert: { ssid: string } | null;
  onDismissTrustedAlert: () => void;
  onOpenUsageAccessSettings: () => void;
  sessionPassword: string;
  onChangeSessionPassword: (val: string) => void;
  onUpdateUsername: (profileId: string, username: string) => void;
  rememberOnDevice: boolean;
  onChangeRememberOnDevice: (val: boolean) => void;
  nativeStatus: NativeTunnelStatus;
  probingId: string | null;
  lastProbe: ProbeResult | null;
  onSelectProfile: (profileId: string) => void;
  onToggleVpn: (profile: VpnProfile) => void;
  onProbeGateway: (profile: VpnProfile) => void;
  onEditProfile: (profile: VpnProfile) => void;
  onOpenAndroidBridge: () => void;
  onCreateProfile: () => void;
}

function formatDuration(totalSec: number): string {
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return [hrs, mins, secs].map((v) => String(v).padStart(2, '0')).join(':');
}

export const QuickControlDeck: React.FC<QuickControlDeckProps> = ({
  profiles,
  activeProfile,
  installedApps,
  connectedProfileId,
  elapsedSec,
  currentWifiSsid,
  onChangeWifiSsid,
  trustedNetworkAlert,
  onDismissTrustedAlert,
  onOpenUsageAccessSettings,
  sessionPassword,
  onChangeSessionPassword,
  onUpdateUsername,
  rememberOnDevice,
  onChangeRememberOnDevice,
  nativeStatus,
  probingId,
  lastProbe,
  onSelectProfile,
  onToggleVpn,
  onProbeGateway,
  onEditProfile,
  onOpenAndroidBridge,
  onCreateProfile,
}) => {
  const [showPassword, setShowPassword] = useState(false);

  const appLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const app of installedApps) {
      map.set(app.packageName, app.label);
    }
    return map;
  }, [installedApps]);

  if (!activeProfile) {
    return (
      <div className="rounded-2xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-8 text-center">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          Henüz kayıtlı SSL VPN profili yok
        </h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
          İş yerinizin SSL VPN sunucu adresi, portu ve kullanıcı adını ekleyerek bağımsız bağlantı profilinizi oluşturun.
        </p>
        <button
          type="button"
          onClick={onCreateProfile}
          className="mt-5 inline-flex items-center justify-center min-h-[44px] px-5 py-2.5 rounded-xl bg-[#D92D20] text-white text-sm font-medium hover:bg-[#B42318] transition-colors"
        >
          İlk SSL VPN Profilini Ekle
        </button>
      </div>
    );
  }

  const isConnected =
    nativeStatus.isNativeApp
      ? nativeStatus.state === 'CONNECTED'
      : connectedProfileId === activeProfile.id;
  const isConnecting = nativeStatus.isNativeApp && nativeStatus.state === 'CONNECTING';
  const isProbing = probingId === activeProfile.id;
  const trimmedSsid = currentWifiSsid.trim();
  const manualMatchedSsid =
    trimmedSsid &&
    activeProfile.bypassNetworks.find((n) => n.toLowerCase() === trimmedSsid.toLowerCase())
      ? trimmedSsid
      : '';
  const activeBypassSsid = nativeStatus.matchedBypassSsid || manualMatchedSsid;
  const isBypassedByNetwork = Boolean(activeBypassSsid);

  const pinnedProfiles = profiles.filter((p) => p.pinnedShortcut);
  const shortcutProfiles = pinnedProfiles.length > 0 ? pinnedProfiles : profiles.slice(0, 4);

  const knownBypassChoices = Array.from(
    new Set(profiles.flatMap((p) => p.bypassNetworks).filter(Boolean)),
  ).slice(0, 4);

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
      {/* Primary Standalone SSL VPN Control Card */}
      <section className="md:col-span-5 rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {nativeStatus.isNativeApp
                ? 'Yerleşik Android SSL VPN'
                : 'Seçili SSL VPN Profili'}
            </p>
            <h1 className="mt-1 text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 truncate">
              {activeProfile.name}
            </h1>
            <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
              {activeProfile.host}:{activeProfile.port}
              {activeProfile.realm ? `/${activeProfile.realm}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onEditProfile(activeProfile)}
            aria-label="Profil ayarlarını düzenle"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>

        {/* Central Tactile Power Button */}
        <div className="my-6 flex flex-col items-center">
          <button
            type="button"
            onClick={() => onToggleVpn(activeProfile)}
            aria-pressed={isConnected}
            aria-label={isConnected ? 'VPN bağlantısını kapat' : 'VPN bağlantısını aç'}
            className={`relative w-36 h-36 rounded-full flex flex-col items-center justify-center transition-all duration-200 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-4 ${
              isBypassedByNetwork
                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-2 border-amber-400 dark:border-amber-700 focus-visible:outline-amber-500'
                : isConnected
                  ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/25 hover:bg-emerald-700 focus-visible:outline-emerald-600'
                  : isConnecting
                    ? 'bg-slate-900 dark:bg-slate-200 text-white dark:text-slate-900'
                    : 'bg-[#D92D20] text-white shadow-lg shadow-red-600/20 hover:bg-[#B42318] focus-visible:outline-red-600'
            }`}
          >
            <Power className="w-10 h-10 stroke-[2.2]" />
            <span className="mt-2 text-xs font-semibold tracking-wide">
              {isBypassedByNetwork
                ? 'Pas Geçildi'
                : isConnecting
                  ? 'Bağlanıyor...'
                  : isConnected
                    ? 'Bağlantıyı Kes'
                    : 'Bağlan'}
            </span>
          </button>

          {/* Explicit Status Text + Live Session Timer */}
          <div className="mt-5 text-center">
            <div className="inline-flex items-center gap-2 text-sm font-semibold">
              {isBypassedByNetwork ? (
                <>
                  <Wifi className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <span className="text-amber-700 dark:text-amber-300">
                    Güvenilen Ağdasınız ({activeBypassSsid})
                  </span>
                </>
              ) : isConnected ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {nativeStatus.isNativeApp && nativeStatus.ip
                      ? `Bağlı · ${nativeStatus.ip}`
                      : 'SSL VPN Tüneli Açık'}
                  </span>
                </>
              ) : nativeStatus.isNativeApp && nativeStatus.state === 'ERROR' ? (
                <span className="text-red-600 dark:text-red-400">{nativeStatus.detail}</span>
              ) : (
                <span className="text-slate-600 dark:text-slate-400">Bağlantı Hazır · Kapalı</span>
              )}
            </div>

            <div className="mt-1.5 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              <span>{isConnected ? formatDuration(elapsedSec) : '00:00:00'}</span>
              <span aria-hidden="true">·</span>
              <span>{AUTH_METHOD_LABELS[activeProfile.authMethod]}</span>
              {activeProfile.lastLatencyMs > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{activeProfile.lastLatencyMs} ms</span>
                </>
              )}
            </div>
          </div>

          {trustedNetworkAlert && (
            <div
              role="alert"
              className="mt-4 w-full rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 px-4 py-3 text-left"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Wifi className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <p className="font-semibold text-amber-900 dark:text-amber-200">
                      Güvenilen Ağ: {trustedNetworkAlert.ssid}
                    </p>
                    <p className="mt-0.5 text-amber-800/90 dark:text-amber-300/90 leading-relaxed">
                      Bu Wi-Fi ağı güvenilen ağlar listesinde olduğu için VPN bağlantısı açılmadı.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onDismissTrustedAlert}
                  className="text-xs font-semibold text-amber-800 dark:text-amber-300 hover:underline shrink-0"
                >
                  Tamam
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Built-in SSL VPN Credentials & Live Diagnostics */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-slate-400" />
              Giriş Bilgileri
            </span>
            {nativeStatus.isNativeApp && nativeStatus.hasSavedPassword && (
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                Cihazda şifreli kayıtlı
              </span>
            )}
          </div>

          <div>
            <label htmlFor="vpn-session-username" className="sr-only">
              SSL VPN Kullanıcı Adı
            </label>
            <input
              id="vpn-session-username"
              type="text"
              autoComplete="username"
              maxLength={120}
              value={activeProfile.username}
              onChange={(e) => onUpdateUsername(activeProfile.id, e.target.value)}
              placeholder="Kullanıcı adınız"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
            />
          </div>

          <div className="relative">
            <label htmlFor="vpn-session-password" className="sr-only">
              SSL VPN Parolası
            </label>
            <input
              id="vpn-session-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={sessionPassword}
              onChange={(e) => onChangeSessionPassword(e.target.value)}
              placeholder={
                nativeStatus.isNativeApp && nativeStatus.hasSavedPassword
                  ? 'Cihazda şifreli parola kayıtlı (değiştirmek için yazın)'
                  : 'İş yeri VPN parolanız'
              }
              className="w-full min-h-[44px] pl-3.5 pr-11 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Parolayı gizle' : 'Parolayı göster'}
              className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          {nativeStatus.isNativeApp && (
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={rememberOnDevice}
                onChange={(e) => onChangeRememberOnDevice(e.target.checked)}
                className="w-4 h-4 accent-[#D92D20] rounded"
              />
              <span>Quick Settings ile tek dokunuş için parolayı bu cihazda şifreli sakla</span>
            </label>
          )}

          {nativeStatus.isNativeApp && nativeStatus.logs.length > 0 && (
            <div className="rounded-xl bg-[#0B1120] text-slate-200 p-3 text-[11px] font-mono space-y-1 max-h-36 overflow-y-auto">
              {nativeStatus.logs.map((line, idx) => (
                <div key={`${idx}-${line.slice(0, 12)}`}>{line}</div>
              ))}
            </div>
          )}
        </div>

        {/* Live Gateway Probe Button */}
        <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => onProbeGateway(activeProfile)}
            disabled={isProbing}
            className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium flex items-center justify-center gap-2 hover:opacity-90 transition-opacity disabled:opacity-60 whitespace-nowrap"
          >
            <Activity className="w-4 h-4 shrink-0" />
            {isProbing ? 'Test Ediliyor...' : 'Sunucu & SSL Testi'}
          </button>
        </div>

        {/* Live Gateway Probe Diagnostics */}
        {lastProbe && lastProbe.host === activeProfile.host && (
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div className="flex items-center gap-2 font-semibold">
              {lastProbe.reachable ? (
                <>
                  <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-emerald-700 dark:text-emerald-400">
                    Geçit Erişilebilir ({lastProbe.latencyMs} ms · {lastProbe.tlsProtocol || 'TLS'})
                  </span>
                </>
              ) : (
                <>
                  <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                  <span className="text-red-700 dark:text-red-400">Sunucu Erişilemedi</span>
                </>
              )}
            </div>
            {lastProbe.reachable ? (
              <div className="mt-2 space-y-1 text-slate-600 dark:text-slate-400">
                <p>
                  Sertifika: <span className="text-slate-900 dark:text-slate-200">{lastProbe.certSubject}</span> ·{' '}
                  {lastProbe.certIssuer}
                </p>
                {lastProbe.sha256Fingerprint && (
                  <p className="font-mono text-[11px] truncate" title={lastProbe.sha256Fingerprint}>
                    SHA-256: {lastProbe.sha256Fingerprint}
                  </p>
                )}
              </div>
            ) : (
              <p className="mt-1.5 text-slate-600 dark:text-slate-400">{lastProbe.error}</p>
            )}
          </div>
        )}
      </section>

      {/* Right Column: Quick Toggle Shortcut Tiles + Trusted Network Bypass + App Triggers */}
      <div className="md:col-span-7 space-y-6">
        <section className="rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Hızlı Aç / Kapa Profilleri
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Telefon ve tabletinizde yerleşik SSL VPN profilinizi tek dokunuşla yönetin.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenAndroidBridge}
              className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white underline underline-offset-4 whitespace-nowrap shrink-0"
            >
              Android APK &amp; Tile
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {shortcutProfiles.map((profile) => {
              const tileActive =
                nativeStatus.isNativeApp
                  ? nativeStatus.state === 'CONNECTED' && activeProfile.id === profile.id
                  : connectedProfileId === profile.id;
              const tileSelected = activeProfile.id === profile.id;
              const tileBypassed =
                Boolean(trimmedSsid) &&
                profile.bypassNetworks.some((n) => n.toLowerCase() === trimmedSsid.toLowerCase());

              return (
                <div
                  key={profile.id}
                  className={`rounded-2xl border p-4 transition-colors ${
                    tileActive
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800'
                      : tileSelected
                        ? 'bg-slate-50 dark:bg-slate-900/70 border-slate-300 dark:border-slate-700'
                        : 'bg-white dark:bg-[#0F172A]/60 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onSelectProfile(profile.id)}
                      className="text-left min-w-0 flex-1 min-h-[44px]"
                    >
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {profile.quickTileLabel || profile.name}
                      </p>
                      <p className="mt-0.5 text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                        {profile.host}:{profile.port}
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onSelectProfile(profile.id);
                        onToggleVpn(profile);
                      }}
                      aria-label={`${profile.name} hızlı aç kapa`}
                      className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors shrink-0 ${
                        tileBypassed
                          ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300'
                          : tileActive
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      <Power className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 truncate">
                    <span>
                      {tileBypassed
                        ? 'Ağ Pas Geçildi'
                        : tileActive
                          ? 'Bağlı'
                          : profile.quickTileEnabled
                            ? 'Quick Tile Aktif'
                            : 'Hazır'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{profile.splitTunnel ? 'Split Tunnel' : 'Tam Tünel'}</span>
                    {profile.autoTriggerApps.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{profile.autoTriggerApps.length} uygulama</span>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Active Network Bypass Check + Per-App Auto-Trigger Overview */}
        <section className="rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Trusted Wi-Fi Bypass Control */}
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isBypassedByNetwork ? (
                  <WifiOff className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                ) : (
                  <Wifi className="w-4 h-4 text-slate-600 dark:text-slate-400" />
                )}
                <h3>Güvenilen Ağ Pas Geçme</h3>
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Belirlediğiniz ofis Wi-Fi ağlarında VPN bağlantısı otomatik olarak pas geçilir.
              </p>

              {nativeStatus.isNativeApp && nativeStatus.currentWifiSsid && (
                <div className="mt-2.5 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <Wifi className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>
                    Bağlı Wi-Fi: <strong className="font-semibold">{nativeStatus.currentWifiSsid}</strong>
                  </span>
                </div>
              )}

              <div className="mt-3">
                <label htmlFor="active-wifi-ssid" className="sr-only">
                  Mevcut Wi-Fi SSID adı
                </label>
                <input
                  id="active-wifi-ssid"
                  type="text"
                  value={currentWifiSsid}
                  onChange={(e) => onChangeWifiSsid(e.target.value)}
                  placeholder="Örn: Mobil 5G veya Ofis-WiFi"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
                />
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangeWifiSsid('')}
                  className={`min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                    !trimmedSsid
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Mobil Veri (4.5G/5G)
                </button>
                {knownBypassChoices.map((ssid) => (
                  <button
                    key={ssid}
                    type="button"
                    onClick={() => onChangeWifiSsid(ssid)}
                    className={`min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                      trimmedSsid.toLowerCase() === ssid.toLowerCase()
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {ssid}
                  </button>
                ))}
              </div>
            </div>

            {/* Per-App Auto-VPN Trigger Summary */}
            <div className="lg:border-l lg:border-slate-100 dark:lg:border-slate-800 lg:pl-6">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <AppWindow className="w-4 h-4 text-slate-600 dark:text-slate-400" />
                <h3>Uygulama Bazlı VPN</h3>
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {activeProfile.perAppMode === 'off'
                  ? 'Tüm cihaz trafiği standart kurallarla yönlendirilir.'
                  : activeProfile.perAppMode === 'auto_connect'
                    ? 'Seçtiğiniz uygulamalar açıldığında (güvenilen Wi-Fi dışında) VPN otomatik başlar:'
                    : 'Yalnızca seçtiğiniz uygulamalar Android VpnService tünelinden geçer:'}
              </p>

              {nativeStatus.isNativeApp &&
                activeProfile.perAppMode === 'auto_connect' &&
                activeProfile.autoTriggerApps.length > 0 && (
                  <div className="mt-3">
                    {!nativeStatus.hasUsageAccess ? (
                      <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-3 space-y-2">
                        <p className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                          Seçili uygulamalar açıldığında VPN&apos;in otomatik başlaması için Android <strong>Kullanım Erişimi</strong> izni gereklidir.
                        </p>
                        <button
                          type="button"
                          onClick={onOpenUsageAccessSettings}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 transition-colors"
                        >
                          Kullanım Erişimi İzni Ver
                        </button>
                      </div>
                    ) : !nativeStatus.hasSavedPassword ? (
                      <p className="rounded-xl bg-slate-100 dark:bg-slate-800/80 px-3 py-2 text-xs text-slate-700 dark:text-slate-300">
                        Otomatik bağlantı için VPN parolanızı yukarıdaki alana yazıp cihazda şifreli kaydedin.
                      </p>
                    ) : !nativeStatus.hasVpnConsent ? (
                      <p className="rounded-xl bg-slate-100 dark:bg-slate-800/80 px-3 py-2 text-xs text-slate-700 dark:text-slate-300">
                        Otomatik bağlantı için önce bir kez <strong>Bağlan</strong> tuşuna basıp Android VPN iznini onaylayın.
                      </p>
                    ) : (
                      <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 px-3 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
                        <span>
                          {nativeStatus.isWatcherRunning
                            ? 'Otomatik uygulama izleyicisi aktif'
                            : 'Kullanım erişimi aktif · İzleyici hazırlanıyor'}
                        </span>
                      </div>
                    )}
                  </div>
                )}

              {activeProfile.autoTriggerApps.length > 0 ? (
                <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {activeProfile.autoTriggerApps.slice(0, 4).map((pkg) => (
                    <li key={pkg} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {appLabelMap.get(pkg) || pkg}
                      </span>
                    </li>
                  ))}
                  {activeProfile.autoTriggerApps.length > 4 && (
                    <li className="pt-2 text-slate-500 dark:text-slate-400">
                      +{activeProfile.autoTriggerApps.length - 4} uygulama daha
                    </li>
                  )}
                </ul>
              ) : (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                  Henüz yüklü uygulama seçilmedi.
                </p>
              )}

              <button
                type="button"
                onClick={() => onEditProfile(activeProfile)}
                className="mt-3 text-xs font-medium text-[#D92D20] dark:text-red-400 hover:underline underline-offset-4"
              >
                Uygulamaları ve Güvenilen Ağları Düzenle
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
