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
 * Native Android Quick Settings Tile that toggles our standalone SslVpnTunnelService directly.
 * Zero dependency on FortiClient.
 */
class FortiQuickTileService : TileService() {

    companion object {
        fun requestTileSync(ctx: Context) {
            try {
                requestListeningState(ctx, ComponentName(ctx, FortiQuickTileService::class.java))
            } catch (_: Exception) {
                // Ignore if tile not pinned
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
            openMainApp()
            return
        }

        // Disconnect if currently active or connecting
        if (SslVpnTunnelService.currentState == "CONNECTED" || SslVpnTunnelService.currentState == "CONNECTING") {
            val stopIntent = Intent(this, SslVpnTunnelService::class.java)
                .setAction(SslVpnTunnelService.ACTION_DISCONNECT)
            startService(stopIntent)
            refreshTile()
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

        // Ensure Android VPN permission and saved password exist; otherwise open app to confirm once
        val needsConsent = VpnService.prepare(this) != null
        val hasPassword = VpnConfigStore.hasSavedPassword(this, profile.id)
        if (needsConsent || !hasPassword) {
            openMainApp()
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

    private fun openMainApp() {
        val intent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pi = PendingIntent.getActivity(
                this,
                2001,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            startActivityAndCollapse(pi)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}
