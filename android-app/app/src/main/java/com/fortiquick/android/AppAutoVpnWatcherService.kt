package com.fortiquick.android

import android.app.AppOpsManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.IBinder
import android.os.Process
import androidx.core.app.NotificationCompat
import java.util.concurrent.atomic.AtomicBoolean

// Lightweight foreground watcher using UsageStatsManager to detect when the user
// opens any selected app in auto_connect mode and automatically start SslVpnTunnelService.
class AppAutoVpnWatcherService : Service() {

    companion object {
        const val ACTION_START = "com.fortiquick.android.ACTION_WATCHER_START"
        const val ACTION_STOP = "com.fortiquick.android.ACTION_WATCHER_STOP"

        private const val CHANNEL_ID = "fortiquick_app_watcher_channel"
        private const val NOTIFICATION_ID = 4042
        private const val POLL_INTERVAL_MS = 1_200L
        private const val MANUAL_DISCONNECT_COOLDOWN_MS = 20_000L

        @Volatile
        var isWatching: Boolean = false
            private set

        @Volatile
        var lastTriggeredPackage: String = ""
            private set

        @Volatile
        private var lastManualDisconnectMs: Long = 0L

        fun markManualDisconnect() {
            lastManualDisconnectMs = System.currentTimeMillis()
        }

        fun hasUsageAccess(ctx: Context): Boolean {
            return try {
                val appOps = ctx.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager ?: return false
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    appOps.unsafeCheckOpNoThrow(
                        AppOpsManager.OPSTR_GET_USAGE_STATS,
                        Process.myUid(),
                        ctx.packageName
                    )
                } else {
                    @Suppress("DEPRECATION")
                    appOps.checkOpNoThrow(
                        AppOpsManager.OPSTR_GET_USAGE_STATS,
                        Process.myUid(),
                        ctx.packageName
                    )
                }
                mode == AppOpsManager.MODE_ALLOWED
            } catch (_: Exception) {
                false
            }
        }

        fun syncWatcher(ctx: Context) {
            val appCtx = ctx.applicationContext
            val profile = VpnConfigStore.loadActiveProfile(appCtx)
            val shouldWatch = profile != null &&
                profile.perAppMode == "auto_connect" &&
                profile.autoTriggerApps.isNotEmpty() &&
                hasUsageAccess(appCtx)

            if (shouldWatch) {
                if (!isWatching) {
                    val intent = Intent(appCtx, AppAutoVpnWatcherService::class.java).setAction(ACTION_START)
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            appCtx.startForegroundService(intent)
                        } else {
                            appCtx.startService(intent)
                        }
                    } catch (_: Exception) {
                    }
                }
            } else if (isWatching) {
                try {
                    val intent = Intent(appCtx, AppAutoVpnWatcherService::class.java).setAction(ACTION_STOP)
                    appCtx.startService(intent)
                } catch (_: Exception) {
                }
            }
        }
    }

    private val running = AtomicBoolean(false)
    private var watcherThread: Thread? = null
    private var lastObservedForegroundPkg: String = ""
    private var lastAutoTriggerAttemptMs: Long = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopWatcherLoop()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        val profile = VpnConfigStore.loadActiveProfile(this)
        val count = profile?.autoTriggerApps?.size ?: 0
        startForeground(NOTIFICATION_ID, buildWatcherNotification(count))

        if (profile == null || profile.perAppMode != "auto_connect" || profile.autoTriggerApps.isEmpty() || !hasUsageAccess(this)) {
            stopWatcherLoop()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        startWatcherLoop()
        return START_STICKY
    }

    override fun onDestroy() {
        stopWatcherLoop()
        super.onDestroy()
    }

    private fun startWatcherLoop() {
        if (running.getAndSet(true)) return
        isWatching = true

        watcherThread = Thread {
            val usm = getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
            while (running.get()) {
                try {
                    if (!hasUsageAccess(this)) {
                        stopWatcherLoop()
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                        break
                    }

                    val profile = VpnConfigStore.loadActiveProfile(this)
                    if (profile == null || profile.perAppMode != "auto_connect" || profile.autoTriggerApps.isEmpty()) {
                        stopWatcherLoop()
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                        break
                    }

                    val fgPkg = queryCurrentForegroundPackage(usm)
                    if (!fgPkg.isNullOrBlank() && fgPkg != packageName) {
                        val isNewEntry = fgPkg != lastObservedForegroundPkg
                        lastObservedForegroundPkg = fgPkg

                        if (profile.autoTriggerApps.contains(fgPkg)) {
                            handleSelectedAppActive(profile, fgPkg, isNewEntry)
                        }
                    }

                    Thread.sleep(POLL_INTERVAL_MS)
                } catch (_: InterruptedException) {
                    break
                } catch (_: Exception) {
                    try {
                        Thread.sleep(POLL_INTERVAL_MS)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }.apply {
            name = "FortiQuick-AppWatcher"
            start()
        }
    }

    private fun stopWatcherLoop() {
        running.set(false)
        isWatching = false
        watcherThread?.interrupt()
        watcherThread = null
    }

    private fun queryCurrentForegroundPackage(usm: UsageStatsManager?): String? {
        if (usm == null) return null
        val now = System.currentTimeMillis()
        val events = usm.queryEvents(now - 6_000L, now) ?: return null
        val event = UsageEvents.Event()
        var latestPkg: String? = null
        var latestTs = 0L

        while (events.hasNextEvent()) {
            events.getNextEvent(event)
            val isResumed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                event.eventType == UsageEvents.Event.ACTIVITY_RESUMED
            } else {
                @Suppress("DEPRECATION")
                event.eventType == UsageEvents.Event.MOVE_TO_FOREGROUND
            }
            if (isResumed && event.timeStamp >= latestTs && !event.packageName.isNullOrBlank()) {
                latestTs = event.timeStamp
                latestPkg = event.packageName
            }
        }
        return latestPkg
    }

    private fun handleSelectedAppActive(profile: LocalVpnProfile, fgPkg: String, isNewEntry: Boolean) {
        val state = SslVpnTunnelService.currentState
        if (state == "CONNECTED" || state == "CONNECTING") return

        val now = System.currentTimeMillis()
        if (now - lastManualDisconnectMs < MANUAL_DISCONNECT_COOLDOWN_MS) return
        if (!isNewEntry && now - lastAutoTriggerAttemptMs < 15_000L) return

        // Respect trusted Wi-Fi bypass without starting or crashing the tunnel service
        val bypassedSsid = SslVpnTunnelService.findMatchingBypassSsid(this, profile.bypassNetworks)
        if (bypassedSsid != null) {
            if (isNewEntry) {
                SslVpnTunnelService.markTrustedNetworkBypass(this, bypassedSsid)
                SslVpnTunnelService.appendDiag("Güvenilen ağ ($bypassedSsid) nedeniyle $fgPkg için otomatik VPN pas geçildi.")
            }
            return
        }

        // Cannot open interactive consent dialog from background; require prior one-time VPN consent & saved credentials
        if (VpnService.prepare(this) != null) {
            if (isNewEntry) {
                SslVpnTunnelService.appendDiag("Otomatik VPN ($fgPkg): Önce uygulamadan bir kez VPN izni verin.")
            }
            return
        }
        if (profile.username.isBlank() || !VpnConfigStore.hasSavedPassword(this, profile.id)) {
            if (isNewEntry) {
                SslVpnTunnelService.appendDiag("Otomatik VPN ($fgPkg): Otomatik bağlantı için parolayı cihazda şifreli kaydedin.")
            }
            return
        }

        lastAutoTriggerAttemptMs = now
        lastTriggeredPackage = fgPkg
        SslVpnTunnelService.appendDiag("Otomatik tetikleyici: $fgPkg açıldı -> ${profile.name} bağlanıyor...")

        val connectIntent = Intent(this, SslVpnTunnelService::class.java)
            .setAction(SslVpnTunnelService.ACTION_CONNECT)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(connectIntent)
            } else {
                startService(connectIntent)
            }
        } catch (e: Exception) {
            SslVpnTunnelService.appendDiag("Otomatik VPN başlatılamadı: ${e.message}")
        }
    }

    private fun buildWatcherNotification(appCount: Int): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Otomatik Uygulama VPN İzleyici",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                setShowBadge(false)
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(channel)
        }

        val openIntent = PendingIntent.getActivity(
            this,
            2,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_qs_fortiquick)
            .setContentTitle("AkdenizVPN Otomatik İzleyici")
            .setContentText("Seçili $appCount uygulama açıldığında VPN otomatik bağlanır")
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openIntent)
            .build()
    }
}
