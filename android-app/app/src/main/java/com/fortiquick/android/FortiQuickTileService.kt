package com.fortiquick.android

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Native Android Quick Settings Tile supporting both:
 * 1. Built-in SslVpnTunnelService (standalone HDLC/PPP-over-TLS VpnService)
 * 2. OpenConnect (F-Droid net.openconnect_vpn.android) with Trusted Wi-Fi Bypass
 */
class FortiQuickTileService : TileService() {

    companion object {
        const val PREF_ENGINE = "vpn_engine_mode"
        const val ENGINE_BUILTIN = "builtin"
        const val ENGINE_OPENCONNECT = "openconnect"

        fun requestTileSync(ctx: Context) {
            try {
                requestListeningState(ctx, ComponentName(ctx, FortiQuickTileService::class.java))
            } catch (_: Exception) {
            }
        }
    }

    override fun onStartListening() {
        super.onStartListening()
        refreshTile()
    }

    override fun onClick() {
        super.onClick()
        val profile = VpnConfigStore.loadActiveProfile(this)
        if (profile == null || profile.host.isBlank()) {
            openIntentAndCollapse(Intent(this, MainActivity::class.java))
            return
        }

        // Check trusted Wi-Fi bypass first
        val bypassedSsid = SslVpnTunnelService.findMatchingBypassSsid(this, profile.bypassNetworks)
        if (bypassedSsid != null) {
            qsTile?.apply {
                state = Tile.STATE_UNAVAILABLE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    subtitle = "Pas ($bypassedSsid)"
                }
                updateTile()
            }
            return
        }

        val engine = getSharedPreferences("fortiquick_standalone_prefs", Context.MODE_PRIVATE)
            .getString(PREF_ENGINE, ENGINE_BUILTIN) ?: ENGINE_BUILTIN

        if (engine == ENGINE_OPENCONNECT) {
            val ocIntent = packageManager.getLaunchIntentForPackage("net.openconnect_vpn.android")
                ?: packageManager.getLaunchIntentForPackage("app.openconnect")
            if (ocIntent != null) {
                qsTile?.apply {
                    state = if (state == Tile.STATE_ACTIVE) Tile.STATE_INACTIVE else Tile.STATE_ACTIVE
                    updateTile()
                }
                openIntentAndCollapse(ocIntent)
                return
            }
        }

        // Built-in standalone VpnService toggle
        if (SslVpnTunnelService.currentState == "CONNECTED" || SslVpnTunnelService.currentState == "CONNECTING") {
            val stopIntent = Intent(this, SslVpnTunnelService::class.java)
                .setAction(SslVpnTunnelService.ACTION_DISCONNECT)
            startService(stopIntent)
            refreshTile()
            return
        }

        val needsConsent = VpnService.prepare(this) != null
        val hasPassword = VpnConfigStore.hasSavedPassword(this, profile.id)
        if (needsConsent || !hasPassword) {
            openIntentAndCollapse(Intent(this, MainActivity::class.java))
            return
        }

        val startIntent = Intent(this, SslVpnTunnelService::class.java)
            .setAction(SslVpnTunnelService.ACTION_CONNECT)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(startIntent)
        } else {
            startService(startIntent)
        }
        refreshTile()
    }

    private fun refreshTile() {
        val profile = VpnConfigStore.loadActiveProfile(this)
        val bypassSsid = if (profile != null) {
            SslVpnTunnelService.findMatchingBypassSsid(this, profile.bypassNetworks)
        } else {
            null
        }

        qsTile?.apply {
            label = profile?.quickTileLabel?.ifBlank { profile.name } ?: getString(R.string.tile_label)
            when {
                bypassSsid != null -> {
                    state = Tile.STATE_UNAVAILABLE
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        subtitle = "Pas ($bypassSsid)"
                    }
                }
                SslVpnTunnelService.currentState == "CONNECTED" -> {
                    state = Tile.STATE_ACTIVE
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        subtitle = SslVpnTunnelService.assignedTunnelIp.ifBlank { "Bağlı" }
                    }
                }
                SslVpnTunnelService.currentState == "CONNECTING" -> {
                    state = Tile.STATE_ACTIVE
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        subtitle = "Bağlanıyor"
                    }
                }
                else -> {
                    state = Tile.STATE_INACTIVE
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        subtitle = "Kapalı"
                    }
                }
            }
            updateTile()
        }
    }

    private fun openIntentAndCollapse(target: Intent) {
        target.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pi = PendingIntent.getActivity(
                this,
                2001,
                target,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            startActivityAndCollapse(pi)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(target)
        }
    }
}
