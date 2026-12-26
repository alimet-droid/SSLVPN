package com.fortiquick.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.VpnService
import android.net.wifi.WifiManager
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.core.app.NotificationCompat
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * Independent Android VpnService implementing the open-protocol SSL VPN tunnel
 * (HTTPS logincheck + SVPNCOOKIE + XML tunnel parameters + PPP-over-TLS 0x5050 framing).
 * Requires zero third-party vendor VPN apps.
 */
class SslVpnTunnelService : VpnService() {

    companion object {
        const val ACTION_CONNECT = "com.fortiquick.android.ACTION_CONNECT"
        const val ACTION_DISCONNECT = "com.fortiquick.android.ACTION_DISCONNECT"
        const val EXTRA_EPHEMERAL_PASSWORD = "extra_ephemeral_password"

        private const val CHANNEL_ID = "fortiquick_vpn_channel"
        private const val NOTIFICATION_ID = 4041

        @Volatile
        var currentState: String = "DISCONNECTED"
            private set

        @Volatile
        var statusDetail: String = "Kapalı"
            private set

        @Volatile
        var assignedTunnelIp: String = ""
            private set

        @Volatile
        var activeProfileId: String = ""
            private set

        fun findMatchingBypassSsid(ctx: Context, bypassNetworks: List<String>): String? {
            if (bypassNetworks.isEmpty()) return null
            return try {
                val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                @Suppress("DEPRECATION")
                val rawSsid = wm?.connectionInfo?.ssid?.trim('"') ?: return null
                if (rawSsid.isBlank() || rawSsid == "<unknown ssid>") return null
                bypassNetworks.firstOrNull { it.equals(rawSsid, ignoreCase = true) }
            } catch (_: SecurityException) {
                null
            }
        }
    }

    private val running = AtomicBoolean(false)
    private var vpnInterface: ParcelFileDescriptor? = null
    private var tunnelSocket: SSLSocket? = null
    private var workerThread: Thread? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_DISCONNECT -> {
                stopTunnel("Bağlantı kapatıldı")
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_CONNECT -> {
                val profile = VpnConfigStore.loadActiveProfile(this)
                if (profile == null || profile.host.isBlank()) {
                    updateState("ERROR", "Geçerli SSL VPN profili bulunamadı.")
                    stopSelf()
                    return START_NOT_STICKY
                }

                val bypassMatch = findMatchingBypassSsid(this, profile.bypassNetworks)
                if (bypassMatch != null) {
                    updateState("BYPASSED", "Güvenilen ağ ($bypassMatch) — VPN pas geçildi")
                    stopSelf()
                    return START_NOT_STICKY
                }

                val suppliedPass = intent.getStringExtra(EXTRA_EPHEMERAL_PASSWORD)
                val password = if (!suppliedPass.isNullOrEmpty()) {
                    suppliedPass
                } else {
                    VpnConfigStore.loadPassword(this, profile.id)
                }

                if (profile.username.isBlank() || password.isBlank()) {
                    updateState("ERROR", "Kullanıcı adı ve parola gerekli.")
                    stopSelf()
                    return START_NOT_STICKY
                }

                startForeground(NOTIFICATION_ID, buildNotification(profile.name, "Bağlanıyor..."))
                registerWifiBypassWatcher(profile)
                startTunnel(profile, password)
                return START_STICKY
            }
        }
        return START_NOT_STICKY
    }

    override fun onRevoke() {
        stopTunnel("Sistem VPN izni iptal edildi")
        stopSelf()
        super.onRevoke()
    }

    override fun onDestroy() {
        stopTunnel("Kapalı")
        super.onDestroy()
    }

    private fun updateState(state: String, detail: String, ip: String = "") {
        currentState = state
        statusDetail = detail
        assignedTunnelIp = ip
        if (state == "DISCONNECTED" || state == "BYPASSED" || state == "ERROR") {
            activeProfileId = ""
        }
        FortiQuickTileService.requestTileSync(this)
    }

    private fun registerWifiBypassWatcher(profile: LocalVpnProfile) {
        unregisterWifiBypassWatcher()
        if (profile.bypassNetworks.isEmpty()) return
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val req = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .build()
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val matched = findMatchingBypassSsid(this@SslVpnTunnelService, profile.bypassNetworks)
                if (matched != null && running.get()) {
                    stopTunnel("Güvenilen ağ ($matched) algılandı — pas geçildi")
                    updateState("BYPASSED", "Güvenilen ağ ($matched) — pas geçildi")
                    stopSelf()
                }
            }
        }
        networkCallback = cb
        try {
            cm.registerNetworkCallback(req, cb)
        } catch (_: Exception) {
            // Ignore registration failure
        }
    }

    private fun unregisterWifiBypassWatcher() {
        val cb = networkCallback ?: return
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        try {
            cm?.unregisterNetworkCallback(cb)
        } catch (_: Exception) {
            // Ignore
        }
        networkCallback = null
    }

    private fun startTunnel(profile: LocalVpnProfile, password: String) {
        stopTunnelInternal()
        running.set(true)
        activeProfileId = profile.id
        updateState("CONNECTING", "${profile.host}:${profile.port} doğrulaması yapılıyor...")

        workerThread = Thread {
            try {
                val sslFactory = createSslSocketFactory(profile.trustedCert, profile.ignoreInvalidCert)

                // 1. Authenticate with username + password via HTTPS POST /remote/logincheck
                val svpnCookie = authenticateSslVpn(sslFactory, profile, password)
                    ?: throw IllegalStateException("Kullanıcı adı veya parola reddedildi (SVPNCOOKIE alınamadı).")

                // 2. Fetch tunnel XML configuration (assigned IP, DNS, split routes)
                val xmlConfig = fetchTunnelXml(sslFactory, profile, svpnCookie)
                val assignedIp = extractXmlTag(xmlConfig, "assigned-addr") ?: "10.212.134.200"
                val dnsServer = extractXmlTag(xmlConfig, "dns-server") ?: "1.1.1.1"
                val splitRoutes = extractSplitRoutes(xmlConfig)

                // 3. Open persistent /remote/sslvpn-tunnel TLS stream
                val sock = (sslFactory.createSocket(profile.host, profile.port) as SSLSocket).apply {
                    soTimeout = 30_000
                    startHandshake()
                }
                protect(sock)
                tunnelSocket = sock

                val out = sock.outputStream
                val input = BufferedInputStream(sock.inputStream)

                val tunnelReq = buildString {
                    append("GET /remote/sslvpn-tunnel HTTP/1.1\r\n")
                    append("Host: sslvpn\r\n")
                    append("Cookie: SVPNCOOKIE=$svpnCookie\r\n")
                    append("Connection: keep-alive\r\n\r\n")
                }
                out.write(tunnelReq.toByteArray(Charsets.US_ASCII))
                out.flush()

                val statusLine = readHttpHeaders(input)
                if (!statusLine.contains("200")) {
                    throw IllegalStateException("SSL VPN tüneli açılamadı ($statusLine).")
                }

                // 4. Establish Android VpnService TUN interface
                val builder = Builder()
                    .setSession(profile.name)
                    .setMtu(1354)
                    .addAddress(assignedIp, 32)
                    .addDnsServer(dnsServer)

                if (profile.splitTunnel && splitRoutes.isNotEmpty()) {
                    for ((netIp, prefix) in splitRoutes) {
                        try {
                            builder.addRoute(netIp, prefix)
                        } catch (_: Exception) {
                            // Skip invalid route
                        }
                    }
                } else {
                    builder.addRoute("0.0.0.0", 0)
                }

                // Per-App VPN routing built into native Android VpnService
                if (profile.perAppMode == "split_only" && profile.autoTriggerApps.isNotEmpty()) {
                    for (pkg in profile.autoTriggerApps) {
                        try {
                            builder.addAllowedApplication(pkg)
                        } catch (_: Exception) {
                            // App not installed on device
                        }
                    }
                } else {
                    try {
                        builder.addDisallowedApplication(packageName)
                    } catch (_: Exception) {
                        // Ignore
                    }
                }

                val tun = builder.establish()
                    ?: throw IllegalStateException("Android VPN arayüzü oluşturulamadı.")
                vpnInterface = tun

                updateState("CONNECTED", "Bağlı · $assignedIp", assignedIp)
                updateNotification(profile.name, "Bağlı · $assignedIp (${profile.host})")

                // 5. Perform PPP-over-TLS LCP/IPCP negotiation & IPv4 packet forwarding
                runPppTunnelLoop(tun, input, out)
            } catch (e: Exception) {
                if (running.get()) {
                    updateState("ERROR", e.message ?: "SSL VPN bağlantı hatası.")
                }
            } finally {
                stopTunnelInternal()
                if (currentState == "CONNECTED" || currentState == "CONNECTING") {
                    updateState("DISCONNECTED", "Bağlantı sonlandı")
                }
                stopSelf()
            }
        }.apply {
            name = "FortiQuick-Tunnel"
            start()
        }
    }

    private fun authenticateSslVpn(
        factory: javax.net.ssl.SSLSocketFactory,
        profile: LocalVpnProfile,
        password: String
    ): String? {
        val sock = (factory.createSocket(profile.host, profile.port) as SSLSocket).apply {
            soTimeout = 10_000
            startHandshake()
        }
        protect(sock)
        return sock.use { s ->
            val encUser = URLEncoder.encode(profile.username, "UTF-8")
            val encPass = URLEncoder.encode(password, "UTF-8")
            val encRealm = URLEncoder.encode(profile.realm.trim('/'), "UTF-8")
            val body = buildString {
                append("ajax=1&username=").append(encUser)
                append("&credential=").append(encPass)
                if (encRealm.isNotEmpty()) {
                    append("&realm=").append(encRealm)
                }
            }
            val bodyBytes = body.toByteArray(Charsets.UTF_8)
            val req = buildString {
                append("POST /remote/logincheck HTTP/1.1\r\n")
                append("Host: ${profile.host}\r\n")
                append("Content-Type: application/x-www-form-urlencoded\r\n")
                append("Content-Length: ${bodyBytes.size}\r\n")
                append("Connection: close\r\n\r\n")
            }
            s.outputStream.write(req.toByteArray(Charsets.US_ASCII))
            s.outputStream.write(bodyBytes)
            s.outputStream.flush()

            val response = s.inputStream.bufferedReader(Charsets.UTF_8).readText()
            val match = Regex("Set-Cookie:\\s*SVPNCOOKIE=([^;\\r\\n]+)", RegexOption.IGNORE_CASE)
                .find(response)
            val cookie = match?.groupValues?.getOrNull(1)?.trim()
            if (cookie.isNullOrEmpty() || cookie == "deleted") null else cookie
        }
    }

    private fun fetchTunnelXml(
        factory: javax.net.ssl.SSLSocketFactory,
        profile: LocalVpnProfile,
        cookie: String
    ): String {
        return try {
            val sock = (factory.createSocket(profile.host, profile.port) as SSLSocket).apply {
                soTimeout = 10_000
                startHandshake()
            }
            protect(sock)
            sock.use { s ->
                val req = buildString {
                    append("GET /remote/fortisslvpn_xml HTTP/1.1\r\n")
                    append("Host: ${profile.host}\r\n")
                    append("Cookie: SVPNCOOKIE=$cookie\r\n")
                    append("Connection: close\r\n\r\n")
                }
                s.outputStream.write(req.toByteArray(Charsets.US_ASCII))
                s.outputStream.flush()
                s.inputStream.bufferedReader(Charsets.UTF_8).readText()
            }
        } catch (_: Exception) {
            ""
        }
    }

    private fun runPppTunnelLoop(
        tun: ParcelFileDescriptor,
        tlsIn: BufferedInputStream,
        tlsOut: OutputStream
    ) {
        val tunIn = FileInputStream(tun.fileDescriptor)
        val tunOut = FileOutputStream(tun.fileDescriptor)

        // Send initial PPP LCP Configure-Request (protocol 0xC021)
        val lcpReq = byteArrayOf(
            0xFF.toByte(), 0x03, 0xC0.toByte(), 0x21,
            0x01, 0x01, 0x00, 0x04
        )
        writeFortiPppFrame(tlsOut, lcpReq)

        // Thread 1: TUN -> TLS (encapsulate IPv4 packets in PPP 0x0021 + 0x5050 header)
        val uplink = Thread {
            val buf = ByteArray(2048)
            try {
                while (running.get()) {
                    val len = tunIn.read(buf)
                    if (len <= 0) continue
                    val pppPacket = ByteArray(len + 4)
                    pppPacket[0] = 0xFF.toByte()
                    pppPacket[1] = 0x03
                    pppPacket[2] = 0x00
                    pppPacket[3] = 0x21
                    System.arraycopy(buf, 0, pppPacket, 4, len)
                    synchronized(tlsOut) {
                        writeFortiPppFrame(tlsOut, pppPacket)
                    }
                }
            } catch (_: Exception) {
                // Socket or TUN closed
            }
        }.apply {
            name = "FortiQuick-Uplink"
            start()
        }

        // Thread 2 (current): TLS -> TUN (decode 6-byte 0x5050 frames, handle LCP/IPCP & write IPv4 to TUN)
        try {
            val hdr = ByteArray(6)
            while (running.get()) {
                if (!readExact(tlsIn, hdr, 6)) break
                val payloadLen = ((hdr[4].toInt() and 0xFF) shl 8) or (hdr[5].toInt() and 0xFF)
                if (payloadLen <= 0 || payloadLen > 4096) continue
                val frame = ByteArray(payloadLen)
                if (!readExact(tlsIn, frame, payloadLen)) break

                var offset = 0
                if (frame.size >= 2 && frame[0] == 0xFF.toByte() && frame[1] == 0x03.toByte()) {
                    offset = 2
                }
                if (frame.size < offset + 2) continue
                val proto = ((frame[offset].toInt() and 0xFF) shl 8) or (frame[offset + 1].toInt() and 0xFF)
                val dataOffset = offset + 2

                when (proto) {
                    0x0021 -> {
                        // IPv4 payload -> deliver to Android TUN interface
                        val ipLen = frame.size - dataOffset
                        if (ipLen > 0) {
                            tunOut.write(frame, dataOffset, ipLen)
                        }
                    }
                    0xC021, 0x8021 -> {
                        // LCP / IPCP Configure-Request -> reply Configure-Ack; Echo-Request -> Echo-Reply
                        if (frame.size > dataOffset) {
                            val code = frame[dataOffset].toInt() and 0xFF
                            if (code == 0x01 || code == 0x09) {
                                val reply = frame.copyOf()
                                reply[dataOffset] = if (code == 0x01) 0x02 else 0x0A
                                synchronized(tlsOut) {
                                    writeFortiPppFrame(tlsOut, reply)
                                }
                            }
                        }
                    }
                }
            }
        } finally {
            running.set(false)
            uplink.interrupt()
        }
    }

    private fun writeFortiPppFrame(out: OutputStream, pppPayload: ByteArray) {
        val totalLen = pppPayload.size + 6
        val header = byteArrayOf(
            ((totalLen ushr 8) and 0xFF).toByte(),
            (totalLen and 0xFF).toByte(),
            0x50,
            0x50,
            ((pppPayload.size ushr 8) and 0xFF).toByte(),
            (pppPayload.size and 0xFF).toByte()
        )
        out.write(header)
        out.write(pppPayload)
        out.flush()
    }

    private fun readExact(input: InputStream, buffer: ByteArray, length: Int): Boolean {
        var readTotal = 0
        while (readTotal < length) {
            val n = input.read(buffer, readTotal, length - readTotal)
            if (n < 0) return false
            readTotal += n
        }
        return true
    }

    private fun readHttpHeaders(input: BufferedInputStream): String {
        val baos = ByteArrayOutputStream()
        var prev1 = 0
        var prev2 = 0
        var prev3 = 0
        while (true) {
            val b = input.read()
            if (b < 0) break
            baos.write(b)
            if (prev3 == '\r'.code && prev2 == '\n'.code && prev1 == '\r'.code && b == '\n'.code) {
                break
            }
            prev3 = prev2
            prev2 = prev1
            prev1 = b
            if (baos.size() > 8192) break
        }
        return baos.toString("UTF-8").lineSequence().firstOrNull() ?: ""
    }

    private fun extractXmlTag(xml: String, tag: String): String? {
        val match = Regex("<$tag[^>]*>([^<]+)</$tag>", RegexOption.IGNORE_CASE).find(xml)
        return match?.groupValues?.getOrNull(1)?.trim()
    }

    private fun extractSplitRoutes(xml: String): List<Pair<String, Int>> {
        val routes = mutableListOf<Pair<String, Int>>()
        val regex = Regex("ip=['\"]([0-9.]+)['\"]\\s+mask=['\"]([0-9.]+)['\"]", RegexOption.IGNORE_CASE)
        for (m in regex.findAll(xml)) {
            val ip = m.groupValues[1]
            val mask = m.groupValues[2]
            val prefix = netmaskToPrefix(mask)
            if (prefix in 1..32) {
                routes.add(ip to prefix)
            }
        }
        return routes
    }

    private fun netmaskToPrefix(mask: String): Int {
        val parts = mask.split(".").mapNotNull { it.toIntOrNull() }
        if (parts.size != 4) return 0
        var bits = 0
        for (octet in parts) {
            bits += Integer.bitCount(octet and 0xFF)
        }
        return bits
    }

    private fun createSslSocketFactory(
        trustedCertSha256: String,
        ignoreInvalidCert: Boolean
    ): javax.net.ssl.SSLSocketFactory {
        val normalizedPin = trustedCertSha256.replace(":", "").lowercase().trim()
        if (normalizedPin.isEmpty() && !ignoreInvalidCert) {
            return SSLContext.getDefault().socketFactory
        }

        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<X509Certificate>?, authType: String?) {
                if (normalizedPin.isNotEmpty() && !chain.isNullOrEmpty()) {
                    val digest = MessageDigest.getInstance("SHA-256").digest(chain[0].encoded)
                    val hex = digest.joinToString("") { "%02x".format(it) }
                    if (hex != normalizedPin) {
                        throw java.security.cert.CertificateException("Sunucu sertifika parmak izi uyuşmuyor.")
                    }
                }
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }

        val ctx = SSLContext.getInstance("TLS")
        ctx.init(null, arrayOf<TrustManager>(trustManager), SecureRandom())
        return ctx.socketFactory
    }

    private fun stopTunnel(reason: String) {
        stopTunnelInternal()
        updateState("DISCONNECTED", reason)
    }

    private fun stopTunnelInternal() {
        running.set(false)
        unregisterWifiBypassWatcher()
        try {
            tunnelSocket?.close()
        } catch (_: Exception) {
        }
        tunnelSocket = null
        try {
            vpnInterface?.close()
        } catch (_: Exception) {
        }
        vpnInterface = null
        workerThread?.interrupt()
        workerThread = null
    }

    private fun buildNotification(title: String, text: String): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "FortiQuick SSL VPN",
                NotificationManager.IMPORTANCE_LOW
            )
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(channel)
        }

        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )

        val disconnectIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, SslVpnTunnelService::class.java).setAction(ACTION_DISCONNECT),
            PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_qs_fortiquick)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(0, "Bağlantıyı Kes", disconnectIntent)
            .build()
    }

    private fun updateNotification(title: String, text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm?.notify(NOTIFICATION_ID, buildNotification(title, text))
    }
}
