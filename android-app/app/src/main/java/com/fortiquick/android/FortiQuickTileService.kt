package com.fortiquick.android

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.wifi.WifiManager
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

class FortiQuickTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        refreshTileState()
    }

    override fun onClick() {
        super.onClick()
        val bypassSsid = currentBypassedSsid()
        if (bypassSsid != null) {
            qsTile?.apply {
                state = Tile.STATE_INACTIVE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    subtitle = "Pas ($bypassSsid)"
                }
                updateTile()
            }
            return
        }

        val targetIntent = (
            packageManager.getLaunchIntentForPackage("com.fortinet.forticlient_fa")
                ?: Intent(this, MainActivity::class.java)
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }

        qsTile?.apply {
            state = if (state == Tile.STATE_ACTIVE) Tile.STATE_INACTIVE else Tile.STATE_ACTIVE
            updateTile()
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pendingIntent = PendingIntent.getActivity(
                this,
                1001,
                targetIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            startActivityAndCollapse(pendingIntent)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(targetIntent)
        }
    }

    private fun refreshTileState() {
        val prefs = getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
        val savedLabel = prefs.getString(MainActivity.KEY_TILE_LABEL, null)
        val bypassSsid = currentBypassedSsid()

        qsTile?.apply {
            label = if (!savedLabel.isNullOrBlank()) savedLabel else getString(R.string.tile_label)
            if (bypassSsid != null) {
                state = Tile.STATE_UNAVAILABLE
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    subtitle = "Pas ($bypassSsid)"
                }
            } else {
                if (state == Tile.STATE_UNAVAILABLE) {
                    state = Tile.STATE_INACTIVE
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    subtitle = if (state == Tile.STATE_ACTIVE) "Açık" else "Hazır"
                }
            }
            updateTile()
        }
    }

    @Suppress("DEPRECATION")
    private fun currentBypassedSsid(): String? {
        val prefs = getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
        val rawList = prefs.getString(MainActivity.KEY_BYPASS_SSIDS, "") ?: ""
        val trustedSsids = rawList
            .split(",")
            .map { it.trim() }
            .filter { it.isNotEmpty() }

        if (trustedSsids.isEmpty()) return null

        return try {
            val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val ssid = wifiManager?.connectionInfo?.ssid?.trim('"') ?: return null
            trustedSsids.firstOrNull { it.equals(ssid, ignoreCase = true) }
        } catch (_: SecurityException) {
            null
        }
    }
}
