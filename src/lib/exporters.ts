import type { VpnProfile } from '../types/vpn';

export function buildSafePortalUrl(profile: VpnProfile): string | null {
  const host = profile.host.trim();
  if (!host || !/^[a-zA-Z0-9.-]+$/.test(host)) return null;
  const port = Math.min(65535, Math.max(1, Math.round(profile.port || 443)));
  const realm = profile.realm.trim().replace(/^\/+/, '');
  const portSuffix = port === 443 ? '' : `:${port}`;
  const pathSuffix = realm ? `/${encodeURI(realm)}` : '/remote/login';
  try {
    const parsed = new URL(`https://${host}${portSuffix}${pathSuffix}`);
    if (parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildQuickToggleDeepLink(profileId: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/?shortcut=${encodeURIComponent(profileId)}&action=toggle`;
}

export function generateOpenFortiVpnConf(profile: VpnProfile): string {
  const lines = [
    `# FortiQuick — OpenConnect (--protocol=fortinet) & openfortivpn yapılandırması`,
    `# OpenConnect (F-Droid: net.openconnect_vpn.android) ayarları:`,
    `#   Sunucu: ${profile.host}:${profile.port}${profile.realm ? `/${profile.realm.replace(/^\/+/, '')}` : ''}`,
    `#   Protokol: Fortinet SSL VPN (--protocol=fortinet)`,
    `#   Kullanıcı Adı: ${profile.username || '<kullanici_adiniz>'}`,
    `#`,
    `# CLI komutu:`,
    `#   openconnect --protocol=fortinet ${profile.host}:${profile.port}${profile.realm ? `/${profile.realm.replace(/^\/+/, '')}` : ''}${profile.username ? ` --user=${profile.username}` : ''}${profile.trustedCert ? ` --servercert=pin-sha256:${profile.trustedCert.replace(/:/g, '').toLowerCase()}` : ''}`,
    ``,
    `# openfortivpn.conf:`,
    `host = ${profile.host}`,
    `port = ${profile.port}`,
  ];
  if (profile.username) lines.push(`username = ${profile.username}`);
  if (profile.realm) lines.push(`realm = ${profile.realm.replace(/^\/+/, '')}`);
  if (profile.trustedCert) lines.push(`trusted-cert = ${profile.trustedCert.replace(/:/g, '').toLowerCase()}`);
  lines.push(`set-dns = 1`);
  lines.push(`set-routes = ${profile.splitTunnel ? '0' : '1'}`);
  lines.push(`pppd-use-peerdns = 1`);
  return lines.join('\n') + '\n';
}

export function generateTermuxWidgetScript(profile: VpnProfile): string {
  const bypassList = profile.bypassNetworks.map((s) => `"${s.replace(/"/g, '\\"')}"`).join(' ');
  const confSlug =
    profile.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'work-vpn';

  return `#!/data/data/com.termux/files/usr/bin/bash
# Kaydedilecek konum: ~/.shortcuts/fortiquick-${confSlug}.sh
# Bağımsız SSL VPN — FortiClient gerektirmez (openfortivpn + Wi-Fi pas geçme)

PROFILE_NAME="${profile.name.replace(/"/g, '\\"')}"
CONF_FILE="$HOME/.config/openfortivpn/${confSlug}.conf"
BYPASS_SSIDS=(${bypassList})

# 1. Güvenilen Wi-Fi ağındaysa VPN bağlantısını pas geç
CURRENT_SSID=$(termux-wifi-connectioninfo 2>/dev/null | grep -o '"ssid": *"[^"]*"' | cut -d'"' -f4)
for trusted in "\${BYPASS_SSIDS[@]}"; do
  if [[ -n "$CURRENT_SSID" && "$CURRENT_SSID" == "$trusted" ]]; then
    termux-notification --id fortiquick --title "$PROFILE_NAME" --content "Güvenilen ağ ($CURRENT_SSID) — VPN pas geçildi."
    exit 0
  fi
done

# 2. Açıksa kapat, kapalıysa başlat
if pgrep -f "openfortivpn.*$CONF_FILE" >/dev/null 2>&1; then
  pkill -f "openfortivpn.*$CONF_FILE"
  termux-notification --id fortiquick --title "$PROFILE_NAME" --content "SSL VPN bağlantısı kapatıldı."
else
  openfortivpn -c "$CONF_FILE" >/dev/null 2>&1 &
  termux-notification --id fortiquick --title "$PROFILE_NAME" --content "SSL VPN bağlanıyor (${profile.host}:${profile.port})..."
fi
`;
}

export function generateMacroDroidConfig(profile: VpnProfile): string {
  const payload = {
    schema: 'fortiquick-standalone-android/v2',
    independentClient: true,
    targetPackage: 'com.fortiquick.android',
    serviceActionConnect: 'com.fortiquick.android.ACTION_CONNECT',
    serviceActionDisconnect: 'com.fortiquick.android.ACTION_DISCONNECT',
    profileName: profile.name,
    gateway: `${profile.host}:${profile.port}`,
    username: profile.username,
    authMethod: 'username_password',
    quickSettingsTile: {
      enabled: profile.quickTileEnabled,
      tileLabel: profile.quickTileLabel || profile.name.slice(0, 16),
      builtInNativeTile: 'com.fortiquick.android.FortiQuickTileService',
    },
    perAppAutoConnect: {
      mode: profile.perAppMode,
      triggerPackages: profile.autoTriggerApps,
      onAppForeground: profile.perAppMode === 'auto_connect' ? 'START_FORTIQUICK_VPN_SERVICE' : 'PER_APP_TUNNEL_ONLY',
    },
    trustedNetworkBypass: {
      bypassSsids: profile.bypassNetworks,
      onTrustedWifiConnected: 'STOP_OR_BYPASS_VPN',
    },
    setupSteps: [
      'FortiQuick APK kurulduğunda Bildirim Panelinde yerleşik Quick Settings karesi otomatik görünür (FortiClient gerekmez).',
      profile.autoTriggerApps.length > 0
        ? `Uygulama Tetikleyici (MacroDroid / Tasker): ${profile.autoTriggerApps.join(', ')} açıldığında com.fortiquick.android.ACTION_CONNECT yayınını tetikleyin.`
        : 'Uygulama Tetikleyici: İstediğiniz iş uygulamalarını seçip profili güncelleyin.',
      profile.bypassNetworks.length > 0
        ? `Güvenilen Ağ Pas Geçme: ${profile.bypassNetworks.join(', ')} Wi-Fi ağlarında tünel otomatik pas geçilir.`
        : 'Güvenilen Ağ Pas Geçme: Ofis Wi-Fi SSID adını profile ekleyin.',
    ],
  };
  return JSON.stringify(payload, null, 2);
}

export function generateAndroidVpnSummaryKotlin(profile: VpnProfile): string {
  const appSet = profile.autoTriggerApps.map((a) => `"${a}"`).join(', ');
  const ssidSet = profile.bypassNetworks.map((s) => `"${s}"`).join(', ');

  return `// Bağımsız Android VpnService + Quick Settings Karesi (FortiClient Gerektirmez)
// Dosya: android-app/app/src/main/java/com/fortiquick/android/SslVpnTunnelService.kt
// Profil: ${profile.name} (${profile.host}:${profile.port})

val profileConfig = LocalVpnProfile(
    id = "${profile.id}",
    name = "${profile.name.replace(/"/g, '\\"')}",
    host = "${profile.host}",
    port = ${profile.port},
    realm = "${profile.realm.replace(/"/g, '\\"')}",
    username = "${profile.username.replace(/"/g, '\\"')}",
    trustedCert = "${profile.trustedCert}",
    splitTunnel = ${profile.splitTunnel},
    ignoreInvalidCert = ${profile.ignoreInvalidCert},
    quickTileLabel = "${(profile.quickTileLabel || profile.name).replace(/"/g, '\\"')}",
    perAppMode = "${profile.perAppMode}",
    autoTriggerApps = listOf(${appSet}),
    bypassNetworks = listOf(${ssidSet})
)
// Kimlik doğrulama: Kullanıcı adı + Android Keystore (AES-256-GCM) ile cihazda şifreli parola
// Protokol: Doğrudan HTTPS /remote/logincheck -> SVPNCOOKIE -> /remote/sslvpn-tunnel (Android VpnService)
`;
}

export function downloadTextFile(filename: string, content: string, mimeType = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
