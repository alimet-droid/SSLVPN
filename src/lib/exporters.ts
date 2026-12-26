import type { VpnProfile } from '../types/vpn';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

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

export function buildAndroidFortiClientIntent(): string {
  return 'intent://#Intent;package=com.fortinet.forticlient_fa;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end';
}

export function buildQuickToggleDeepLink(profileId: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/?shortcut=${encodeURIComponent(profileId)}&action=toggle`;
}

export function generateFortiClientXml(profile: VpnProfile): string {
  const serverAddress =
    profile.realm.trim()
      ? `${profile.host}:${profile.port}/${profile.realm.trim().replace(/^\/+/, '')}`
      : `${profile.host}:${profile.port}`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<forticlient_configuration>
  <vpn>
    <sslvpn>
      <options>
        <enabled>1</enabled>
        <prefer_sslvpn_dns>1</prefer_sslvpn_dns>
        <dnscache_service_control>0</dnscache_service_control>
        <use_legacy_ssl_adapter>0</use_legacy_ssl_adapter>
        <prefer_dtls_tunnel>${profile.useDtls ? '1' : '0'}</prefer_dtls_tunnel>
        <no_warn_invalid_server_certificate>${profile.ignoreInvalidCert ? '1' : '0'}</no_warn_invalid_server_certificate>
      </options>
      <connections>
        <connection>
          <name>${escapeXml(profile.name)}</name>
          <description>${escapeXml(profile.notes || 'FortiQuick Android SSL VPN Profili')}</description>
          <server>${escapeXml(serverAddress)}</server>
          <username>${escapeXml(profile.username)}</username>
          <sso_enabled>${profile.authMethod === 'saml' ? '1' : '0'}</sso_enabled>
          <prompt_certificate>${profile.authMethod === 'cert' ? '1' : '0'}</prompt_certificate>
          <keep_running>${profile.alwaysOn ? '1' : '0'}</keep_running>
          <auto_reconnect>${profile.autoReconnect ? '1' : '0'}</auto_reconnect>
          <warn_invalid_server_cert>${profile.ignoreInvalidCert ? '0' : '1'}</warn_invalid_server_cert>
          <dual_stack>0</dual_stack>
        </connection>
      </connections>
    </sslvpn>
  </vpn>
</forticlient_configuration>
`;
}

export function generateOpenFortiVpnConf(profile: VpnProfile): string {
  const lines = [
    `# FortiQuick — openfortivpn yapılandırması (${profile.name})`,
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
  const confSlug = profile.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'work-vpn';

  return `#!/data/data/com.termux/files/usr/bin/bash
# Kaydedilecek konum: ~/.shortcuts/fortiquick-${confSlug}.sh
# Android Ana Ekran -> Termux:Widget ile tek dokunuşla aç/kapa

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
    schema: 'fortiquick-android-automation/v1',
    profileName: profile.name,
    gateway: `${profile.host}:${profile.port}`,
    realm: profile.realm || '/remote/login',
    quickSettingsTile: {
      enabled: profile.quickTileEnabled,
      tileLabel: profile.quickTileLabel || profile.name.slice(0, 16),
      action: 'TOGGLE_FORTICLIENT_SSL_VPN',
      targetPackage: 'com.fortinet.forticlient_fa',
    },
    perAppAutoConnect: {
      mode: profile.perAppMode,
      triggerPackages: profile.autoTriggerApps,
      onAppForeground: profile.perAppMode === 'auto_connect' ? 'CONNECT_VPN_IF_NOT_BYPASSED' : 'ROUTE_ONLY',
    },
    trustedNetworkBypass: {
      bypassSsids: profile.bypassNetworks,
      onTrustedWifiConnected: 'DISCONNECT_OR_SKIP_VPN',
    },
    setupSteps: [
      'MacroDroid içinde Yeni Makro oluşturun.',
      `Tetikleyici 1: Hızlı Ayarlar Karesi (Etiket: ${profile.quickTileLabel || profile.name.slice(0, 16)}).`,
      profile.autoTriggerApps.length > 0
        ? `Tetikleyici 2: Uygulama Başlatıldı -> ${profile.autoTriggerApps.join(', ')}.`
        : 'Tetikleyici 2: İstediğiniz iş uygulamalarını seçin.',
      profile.bypassNetworks.length > 0
        ? `Kısıtlama (Pas Geçme): Wi-Fi Bağlı DEĞİL -> ${profile.bypassNetworks.join(', ')}.`
        : 'Kısıtlama: Ofis Wi-Fi SSID adını "Bağlı Değil" olarak ekleyin.',
      'Eylem: FortiClient VPN (com.fortinet.forticlient_fa) başlat ve profili aç.',
    ],
  };
  return JSON.stringify(payload, null, 2);
}

export function generateAndroidTileKotlin(profile: VpnProfile): string {
  const appSet = profile.autoTriggerApps.map((a) => `"${a}"`).join(', ');
  const ssidSet = profile.bypassNetworks.map((s) => `"${s}"`).join(', ');

  return `package com.fortiquick.android

import android.content.Context
import android.content.Intent
import android.net.wifi.WifiManager
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Android Quick Settings Tile + Güvenilen Ağ Pas Geçme + Uygulama Tetikleyici
 * Profil: ${profile.name} (${profile.host}:${profile.port})
 */
class FortiQuickTileService : TileService() {

    private val trustedBypassSsids = setOf(${ssidSet})
    private val autoTriggerPackages = setOf(${appSet})

    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            label = "${(profile.quickTileLabel || profile.name).replace(/"/g, '\\"')}"
            subtitle = if (isOnTrustedWifi()) "Pas Geçildi" else "${profile.host}"
            state = if (isOnTrustedWifi()) Tile.STATE_UNAVAILABLE else Tile.STATE_INACTIVE
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        if (isOnTrustedWifi()) {
            // Güvenilen iş yeri Wi-Fi ağındayken VPN bağlantısını pas geç
            qsTile?.apply {
                state = Tile.STATE_INACTIVE
                subtitle = "Ofis Ağı (Pas)"
                updateTile()
            }
            return
        }

        val launchIntent = packageManager
            .getLaunchIntentForPackage("com.fortinet.forticlient_fa")
            ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        if (launchIntent != null) {
            startActivityAndCollapse(launchIntent)
            qsTile?.apply {
                state = if (state == Tile.STATE_ACTIVE) Tile.STATE_INACTIVE else Tile.STATE_ACTIVE
                updateTile()
            }
        }
    }

    fun shouldAutoConnectForApp(foregroundPackage: String): Boolean {
        if (isOnTrustedWifi()) return false
        return autoTriggerPackages.contains(foregroundPackage)
    }

    private fun isOnTrustedWifi(): Boolean {
        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val rawSsid = wifiManager?.connectionInfo?.ssid?.trim('"') ?: return false
        return trustedBypassSsids.any { it.equals(rawSsid, ignoreCase = true) }
    }
}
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
