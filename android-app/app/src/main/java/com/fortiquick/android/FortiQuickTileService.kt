package com.fortiquick.android

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.VpnService
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.Toast

// Native Android Quick Settings Tile with instant live updates while the shade is open,
// blinking/pulsing animation while connecting, solid active highlight once connected,
// and automatic Trusted Wi-Fi Bypass notice.
class FortiQuickTileService : TileService() {

    companion object {
        private const val BLINK_INTERVAL_MS = 450L
        private val mainHandler = Handler(Looper.getMainLooper())

        @Volatile
        private var activeInstance: FortiQuickTileService? = null

        fun requestTileSync(ctx: Context) {
            // 1. Update live immediately if Quick Settings panel is currently open
            mainHandler.post {
                activeInstance?.refreshTile()
            }
            // 2. Also notify SystemUI for next time the shade is pulled down
            try {
                requestListeningState(ctx, ComponentName(ctx, FortiQuickTileService::class.java))
            } catch (_: Exception) {
            }
        }
    }

    private var isListening = false
    private var blinkStep = 0
    private var blinkRunning = false

    private val blinkRunnable = object : Runnable {
        override fun run() {
            if (!isListening || SslVpnTunnelService.currentState != "CONNECTING") {
                blinkRunning = false
                refreshTile()
                return
            }
            blinkStep = (blinkStep + 1) % 6
            renderConnectingFrame()
            mainHandler.postDelayed(this, BLINK_INTERVAL_MS)
        }
    }

    override fun onStartListening() {
        super.onStartListening()
        isListening = true
        activeInstance = this
        refreshTile()
    }

    override fun onStopListening() {
        isListening = false
        stopBlinking()
        if (activeInstance === this) {
            activeInstance = null
        }
        super.onStopListening()
    }

    override fun onDestroy() {
        isListening = false
        stopBlinking()
        if (activeInstance === this) {
            activeInstance = null
        }
        super.onDestroy()
    }

    override fun onClick() {
        super.onClick()
        isListening = true
        activeInstance = this
        val profile = VpnConfigStore.loadActiveProfile(this)
        if (profile == null || profile.host.isBlank()) {
            openIntentAndCollapse(Intent(this, MainActivity::class.java))
            return
        }

        // Check trusted Wi-Fi bypass first and show a friendly notice instead of failing silently
        val bypassedSsid = SslVpnTunnelService.findMatchingBypassSsid(this, profile.bypassNetworks)
        if (bypassedSsid != null) {
            SslVpnTunnelService.markTrustedNetworkBypass(this, bypassedSsid)
            stopBlinking()
            refreshTile()
            Toast.makeText(
                applicationContext,
                "Güvenilen ağdasınız ($bypassedSsid) — VPN açılmadı",
                Toast.LENGTH_SHORT
            ).show()
            return
        }

        // Toggle off if already connected or connecting
        if (SslVpnTunnelService.currentState == "CONNECTED" || SslVpnTunnelService.currentState == "CONNECTING") {
            stopBlinking()
            val stopIntent = Intent(this, SslVpnTunnelService::class.java)
                .setAction(SslVpnTunnelService.ACTION_DISCONNECT)
            startService(stopIntent)
            qsTile?.apply {
                label = profile.quickTileLabel.ifBlank { profile.name }
                icon = Icon.createWithResource(this@FortiQuickTileService, R.drawable.ic_qs_fortiquick)
                state = Tile.STATE_INACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    subtitle = "Kapatılıyor..."
                }
                updateTile()
            }
            return
        }

        val needsConsent = VpnService.prepare(this) != null
        val hasPassword = VpnConfigStore.hasSavedPassword(this, profile.id)
        if (needsConsent || !hasPassword || profile.username.isBlank()) {
            openIntentAndCollapse(Intent(this, MainActivity::class.java))
            return
        }

        // Immediately enter CONNECTING state and begin pulsing animation before service starts
        SslVpnTunnelService.markConnectingStarting(this, profile.name)
        startBlinking()

        val startIntent = Intent(this, SslVpnTunnelService::class.java)
            .setAction(SslVpnTunnelService.ACTION_CONNECT)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(startIntent)
        } else {
            startService(startIntent)
        }
    }

    private fun startBlinking() {
        if (!isListening) return
        if (!blinkRunning) {
            blinkRunning = true
            blinkStep = 0
            renderConnectingFrame()
            mainHandler.removeCallbacks(blinkRunnable)
            mainHandler.postDelayed(blinkRunnable, BLINK_INTERVAL_MS)
        }
    }

    private fun stopBlinking() {
        blinkRunning = false
        mainHandler.removeCallbacks(blinkRunnable)
    }

    private fun renderConnectingFrame() {
        val tile = qsTile ?: return
        val profile = VpnConfigStore.loadActiveProfile(this)
        val lit = (blinkStep % 2 == 0)
        val dots = when (blinkStep % 3) {
            0 -> "."
            1 -> ".."
            else -> "..."
        }
        tile.label = profile?.quickTileLabel?.ifBlank { profile.name } ?: getString(R.string.tile_label)
        tile.state = if (lit) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        tile.icon = Icon.createWithResource(
            this,
            if (lit) R.drawable.ic_qs_fortiquick else R.drawable.ic_qs_fortiquick_connecting
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            tile.subtitle = "Bağlanıyor$dots"
        }
        tile.updateTile()
    }

    private fun refreshTile() {
        val tile = qsTile ?: return
        val profile = VpnConfigStore.loadActiveProfile(this)
        val bypassSsid = if (profile != null) {
            SslVpnTunnelService.findMatchingBypassSsid(this, profile.bypassNetworks)
        } else {
            null
        }

        val stateNow = SslVpnTunnelService.currentState
        if (stateNow == "CONNECTING" && bypassSsid == null) {
            startBlinking()
            return
        }

        stopBlinking()
        tile.label = profile?.quickTileLabel?.ifBlank { profile.name } ?: getString(R.string.tile_label)
        tile.icon = Icon.createWithResource(this, R.drawable.ic_qs_fortiquick)

        when {
            bypassSsid != null -> {
                tile.state = Tile.STATE_INACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    tile.subtitle = "Güvenilen ($bypassSsid)"
                }
            }
            stateNow == "CONNECTED" -> {
                tile.state = Tile.STATE_ACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val ip = SslVpnTunnelService.assignedTunnelIp
                    tile.subtitle = if (ip.isNotBlank()) "Bağlı · $ip" else "Bağlı"
                }
            }
            stateNow == "ERROR" -> {
                tile.state = Tile.STATE_INACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    tile.subtitle = "Bağlantı hatası"
                }
            }
            else -> {
                tile.state = Tile.STATE_INACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    tile.subtitle = "Kapalı"
                }
            }
        }
        tile.updateTile()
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
