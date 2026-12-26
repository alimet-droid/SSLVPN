import React, { useMemo, useState } from 'react';
import {
  AppWindow,
  Check,
  Copy,
  Download,
  Link2,
  Shield,
  ShieldOff,
  Smartphone,
  Wifi,
  Zap,
} from 'lucide-react';
import type { VpnProfile } from '../types/vpn';
import { PRESET_ANDROID_APPS } from '../types/vpn';
import {
  buildQuickToggleDeepLink,
  downloadTextFile,
  generateAndroidVpnSummaryKotlin,
  generateMacroDroidConfig,
  generateOpenFortiVpnConf,
  generateTermuxWidgetScript,
} from '../lib/exporters';

interface AndroidBridgeViewProps {
  profiles: VpnProfile[];
  activeProfile: VpnProfile | null;
  connectedProfileId: string | null;
  currentWifiSsid: string;
  isNativeApp: boolean;
  onSelectProfile: (profileId: string) => void;
  onToggleVpn: (profile: VpnProfile) => void;
  onEditProfile: (profile: VpnProfile) => void;
}

type ExportFormat = 'openfortivpn' | 'termux' | 'macrodroid' | 'kotlin';

export const AndroidBridgeView: React.FC<AndroidBridgeViewProps> = ({
  profiles,
  activeProfile,
  connectedProfileId,
  currentWifiSsid,
  isNativeApp,
  onSelectProfile,
  onToggleVpn,
  onEditProfile,
}) => {
  const [exportTab, setExportTab] = useState<ExportFormat>('openfortivpn');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [simAppPkg, setSimAppPkg] = useState<string>('');
  const [simNetwork, setSimNetwork] = useState<string>(currentWifiSsid || '');

  const profile = activeProfile ?? profiles[0] ?? null;

  const effectiveSimApp = useMemo(() => {
    if (!profile) return '';
    if (simAppPkg) return simAppPkg;
    return profile.autoTriggerApps[0] ?? PRESET_ANDROID_APPS[0].packageName;
  }, [profile, simAppPkg]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  if (!profile) {
    return (
      <div className="rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
        Android telefon ve tablet ayarlarını yapılandırmak için önce bir SSL VPN profili ekleyin.
      </div>
    );
  }

  const isConnected = connectedProfileId === profile.id;
  const trimmedSimNet = simNetwork.trim();
  const simIsBypassed =
    Boolean(trimmedSimNet) &&
    profile.bypassNetworks.some((n) => n.toLowerCase() === trimmedSimNet.toLowerCase());
  const simAppMatches =
    profile.perAppMode !== 'off' && profile.autoTriggerApps.includes(effectiveSimApp);

  const simDecision = simIsBypassed
    ? {
        status: 'bypass',
        title: `VPN Pas Geçilir (${trimmedSimNet})`,
        detail:
          'Cihaz güvenilen ağ listesinde olduğu için uygulama açılsa dahi bağımsız SSL VPN tüneli başlatılmaz.',
      }
    : simAppMatches
      ? {
          status: 'connect',
          title: 'Bağımsız SSL VPN Otomatik Açılır',
          detail:
            profile.perAppMode === 'auto_connect'
              ? `Seçili uygulama açıldığında FortiQuick yerleşik Android VpnService ile ${profile.host}:${profile.port} tünelini başlatır.`
              : `Android VpnService yalnızca bu uygulamanın trafiğini ${profile.name} tünelinden yönlendirir.`,
        }
      : {
          status: 'idle',
          title: 'Normal İnternet Bağlantısı Kullanılır',
          detail: 'Bu uygulama tetikleyici listesinde değil; VPN manuel açılmadıkça kapalı kalır.',
        };

  const slug =
    profile.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'fortiquick';

  const exportContentMap: Record<ExportFormat, { filename: string; mime: string; content: string; note: string }> = {
    openfortivpn: {
      filename: `${slug}.conf`,
      mime: 'text/plain;charset=utf-8',
      content: generateOpenFortiVpnConf(profile),
      note: 'FortiClient gerektirmeyen açık kaynaklı openfortivpn yapılandırma dosyası (kullanıcı adı + parola ile bağlanır).',
    },
    termux: {
      filename: `fortiquick-${slug}.sh`,
      mime: 'text/x-shellscript;charset=utf-8',
      content: generateTermuxWidgetScript(profile),
      note: 'Android telefon/tablet ana ekranında Termux:Widget ile tek dokunuşla aç/kapa ve güvenilen Wi-Fi pas geçme betiği.',
    },
    macrodroid: {
      filename: `fortiquick-${slug}-android.json`,
      mime: 'application/json;charset=utf-8',
      content: generateMacroDroidConfig(profile),
      note: 'Bağımsız FortiQuick Android servisi (com.fortiquick.android) için uygulama tetikleyici ve Wi-Fi pas geçme otomasyon şablonu.',
    },
    kotlin: {
      filename: `FortiQuickProfileConfig.kt`,
      mime: 'text/plain;charset=utf-8',
      content: generateAndroidVpnSummaryKotlin(profile),
      note: 'GitHub Actions ile derlenen yerleşik Android VpnService + Quick Settings Tile APK yapılandırma özeti.',
    },
  };

  const currentExport = exportContentMap[exportTab];
  const deepLinkUrl = buildQuickToggleDeepLink(profile.id);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            Android Telefon &amp; Tablet APK Köprüsü
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            FortiClient kurulumu gerektirmeyen yerleşik Android VpnService, Hızlı Ayarlar Karesi ve güvenilen ağ pas geçme kontrolü.
          </p>
        </div>

        {profiles.length > 1 && (
          <div className="shrink-0">
            <label htmlFor="bridge-profile-select" className="sr-only">
              Hedef profil
            </label>
            <select
              id="bridge-profile-select"
              value={profile.id}
              onChange={(e) => onSelectProfile(e.target.value)}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-sm font-medium text-slate-900 dark:text-slate-100"
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Standalone APK Mode Info */}
      <div className="rounded-2xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300">
          <Smartphone className="w-4 h-4 text-[#D92D20] shrink-0" />
          <span>
            {isNativeApp
              ? 'Bağımsız Android APK içinde çalışıyor — yerleşik VpnService, Android Keystore parola şifrelemesi ve Quick Settings Karesi aktif.'
              : 'Tarayıcı önizlemesindesiniz. Telefon ve tabletinizde FortiClient olmadan doğrudan tünel açmak için GitHub üzerinden oluşturulan FortiQuick APK paketini kurun.'}
          </span>
        </div>
        <span className="font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
          com.fortiquick.android
        </span>
      </div>

      {/* Top Row: Quick Settings Tile Preview + Live Rule Simulator */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-stretch">
        {/* Android Quick Settings Notification Shade Simulator */}
        <section className="md:col-span-5 rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Yerleşik Quick Settings Karesi
              </h2>
              <button
                type="button"
                onClick={() => onEditProfile(profile)}
                className="text-xs font-medium text-[#D92D20] dark:text-red-400 hover:underline"
              >
                Etiketi Düzenle
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Bildirim panelindeki FortiQuick karesi doğrudan yerleşik SSL VPN servisini açıp kapatır.
            </p>

            {/* Simulated Android Quick Settings Grid */}
            <div className="mt-5 rounded-2xl bg-[#0F172A] text-slate-100 p-4">
              <div className="flex items-center justify-between text-[11px] text-slate-400 mb-3 font-mono tabular-nums">
                <span>Android Hızlı Ayarlar</span>
                <span>{trimmedSimNet || '5G'}</span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => onToggleVpn(profile)}
                  className={`min-h-[68px] px-3.5 py-3 rounded-2xl text-left flex items-center gap-3 transition-all active:scale-[0.98] ${
                    simIsBypassed
                      ? 'bg-amber-900/50 text-amber-200 border border-amber-700/60'
                      : isConnected
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
                  }`}
                >
                  <div
                    className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                      simIsBypassed
                        ? 'bg-amber-500/20'
                        : isConnected
                          ? 'bg-white/20'
                          : 'bg-[#D92D20]/20 text-red-400'
                    }`}
                  >
                    {simIsBypassed ? <ShieldOff className="w-4 h-4" /> : <Zap className="w-4 h-4" />}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold truncate">
                      {profile.quickTileLabel || profile.name}
                    </p>
                    <p className="text-[11px] opacity-80 truncate">
                      {simIsBypassed ? 'Pas Geçildi' : isConnected ? 'Bağlı' : 'Kapalı'}
                    </p>
                  </div>
                </button>

                <div className="min-h-[68px] px-3.5 py-3 rounded-2xl bg-slate-800/70 text-slate-300 flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-slate-700/80 flex items-center justify-center shrink-0">
                    <Wifi className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-medium truncate">İnternet</p>
                    <p className="text-[11px] text-slate-400 truncate">
                      {trimmedSimNet || 'Mobil 5G'}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Tek Dokunuş Profil Kısayol Bağlantısı (Deep Link)
            </p>
            <div className="mt-2 flex items-center gap-2">
              <code className="flex-1 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-700 dark:text-slate-300 truncate">
                {deepLinkUrl}
              </code>
              <button
                type="button"
                onClick={() => copyText('deeplink', deepLinkUrl)}
                className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
              >
                {copiedKey === 'deeplink' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Link2 className="w-3.5 h-3.5" />}
                {copiedKey === 'deeplink' ? 'Kopyalandı' : 'Kopyala'}
              </button>
            </div>
          </div>
        </section>

        {/* Live Per-App & Trusted Network Rule Simulator */}
        <section className="md:col-span-7 rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Uygulama &amp; Ağ Pas Geçme Kural Testi
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Hangi uygulama hangi Wi-Fi ağında açıldığında tünelin devreye gireceğini veya pas geçileceğini test edin.
            </p>

            <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Açılan Android Uygulaması
                </label>
                <select
                  value={effectiveSimApp}
                  onChange={(e) => setSimAppPkg(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100"
                >
                  {Array.from(
                    new Set([
                      ...profile.autoTriggerApps,
                      ...PRESET_ANDROID_APPS.map((a) => a.packageName),
                    ]),
                  ).map((pkg) => {
                    const preset = PRESET_ANDROID_APPS.find((p) => p.packageName === pkg);
                    const isTrigger = profile.autoTriggerApps.includes(pkg);
                    return (
                      <option key={pkg} value={pkg}>
                        {preset ? preset.label : pkg} {isTrigger ? '(Tetikleyici)' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Bağlı Olunan Ağ / Wi-Fi SSID
                </label>
                <select
                  value={simNetwork}
                  onChange={(e) => setSimNetwork(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="">Mobil Veri (4.5G / 5G)</option>
                  <option value="Ev-WiFi-Fiber">Ev-WiFi-Fiber (Harici Ağ)</option>
                  <option value="Kafe-Public-WiFi">Kafe-Public-WiFi (Harici Ağ)</option>
                  {profile.bypassNetworks.map((ssid) => (
                    <option key={ssid} value={ssid}>
                      {ssid} (Güvenilen / Pas Geç)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div
              className={`mt-5 rounded-2xl border p-4 ${
                simDecision.status === 'bypass'
                  ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900'
                  : simDecision.status === 'connect'
                    ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900'
                    : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5 shrink-0">
                  {simDecision.status === 'bypass' ? (
                    <Wifi className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  ) : simDecision.status === 'connect' ? (
                    <Shield className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <AppWindow className="w-4 h-4 text-slate-500" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {simDecision.title}
                  </p>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {simDecision.detail}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
            <span>
              Tetikleyici: <strong className="text-slate-800 dark:text-slate-200">{profile.autoTriggerApps.length}</strong> uygulama
              <span aria-hidden="true" className="mx-1.5">·</span>
              Pas Geçilen Ağ: <strong className="text-slate-800 dark:text-slate-200">{profile.bypassNetworks.length}</strong> Wi-Fi
            </span>
            <button
              type="button"
              onClick={() => onEditProfile(profile)}
              className="font-medium text-[#D92D20] dark:text-red-400 hover:underline"
            >
              Kuralları Güncelle
            </button>
          </div>
        </section>
      </div>

      {/* Exportable Independent Open-Protocol Configurations */}
      <section className="rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-[#D92D20] shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Bağımsız Açık Protokol Dışa Aktarma
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                FortiClient olmadan openfortivpn, Termux:Widget, MacroDroid veya yerleşik Android APK ile kullanılacak yapılandırmalar.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => copyText(exportTab, currentExport.content)}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {copiedKey === exportTab ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
              {copiedKey === exportTab ? 'Kopyalandı' : 'Kopyala'}
            </button>
            <button
              type="button"
              onClick={() =>
                downloadTextFile(currentExport.filename, currentExport.content, currentExport.mime)
              }
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              İndir ({currentExport.filename.split('.').pop()})
            </button>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 w-fit">
          {[
            { id: 'openfortivpn', label: 'openfortivpn (.conf)' },
            { id: 'termux', label: 'Termux:Widget (.sh)' },
            { id: 'macrodroid', label: 'Android Otomasyon (JSON)' },
            { id: 'kotlin', label: 'Android VpnService (Kotlin)' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setExportTab(item.id as ExportFormat)}
              className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                exportTab === item.id
                  ? 'bg-white dark:bg-[#1F2937] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">{currentExport.note}</p>

        <pre className="mt-3 p-4 rounded-2xl bg-[#0B1120] text-slate-200 text-xs font-mono overflow-x-auto max-h-80 leading-relaxed">
          <code>{currentExport.content}</code>
        </pre>
      </section>
    </div>
  );
};
