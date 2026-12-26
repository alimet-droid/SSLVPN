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
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * Independent Android VpnService implementing the open-protocol FortiGate SSL VPN handshake:
 * 1. GET /remote/login + POST /remote/logincheck -> SVPNCOOKIE
 * 2. GET /remote/fortisslvpn_xml -> DNS & split routes
 * 3. GET /remote/sslvpn-tunnel -> 6-byte 0x5050 header wrapping RFC 1662 async HDLC PPP frames
 *    (0x7E flags, 0x7D byte-stuffing, CCITT CRC-16 FCS)
 * 4. LCP (0xC021) + IPCP (0x8021) IP/DNS negotiation -> Android TUN interface IPv4 pump
 */
class SslVpnTunnelService : VpnService() {

    companion object {
        const val ACTION_CONNECT = "com.fortiquick.android.ACTION_CONNECT"
        const val ACTION_DISCONNECT = "com.fortiquick.android.ACTION_DISCONNECT"
        const val EXTRA_EPHEMERAL_PASSWORD = "extra_ephemeral_password"

        private const val CHANNEL_ID = "fortiquick_vpn_channel"
        private const val NOTIFICATION_ID = 4041
        private const val USER_AGENT = "Mozilla/5.0 (Linux; Android 14) OpenConnect-Compatible/1.0"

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

        val diagnosticLogs = CopyOnWriteArrayList<String>()

        fun appendDiag(msg: String) {
            if (diagnosticLogs.size > 30) {
                diagnosticLogs.removeAt(0)
            }
            diagnosticLogs.add(msg)
        }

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

        // RFC 1662 PPP CCITT CRC-16 FCS lookup table
        private val FCS_TABLE = IntArray(256) { i ->
            var v = i
            repeat(8) {
                v = if ((v and 1) != 0) (v ushr 1) xor 0x8408 else (v ushr 1)
            }
            v and 0xFFFF
        }

        private fun computeFcs16(data: ByteArray, offset: Int, len: Int): Int {
            var fcs = 0xFFFF
            for (i in offset until offset + len) {
                fcs = (fcs ushr 8) xor FCS_TABLE[(fcs xor (data[i].toInt() and 0xFF)) and 0xFF]
            }
            return fcs xor 0xFFFF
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
                    diagnosticLogs.clear()
                    appendDiag("Güvenilen Wi-Fi ($bypassMatch) algılandı -> VPN pas geçildi.")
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
                    appendDiag("Güvenilen Wi-Fi ($matched) bağlandı -> tünel kapatılıyor.")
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
        }
    }

    private fun unregisterWifiBypassWatcher() {
        val cb = networkCallback ?: return
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        try {
            cm?.unregisterNetworkCallback(cb)
        } catch (_: Exception) {
        }
        networkCallback = null
    }

    private fun startTunnel(profile: LocalVpnProfile, password: String) {
        stopTunnelInternal()
        diagnosticLogs.clear()
        running.set(true)
        activeProfileId = profile.id
        updateState("CONNECTING", "${profile.host}:${profile.port} doğrulaması yapılıyor...")

        workerThread = Thread {
            try {
                appendDiag("1. TLS bağlanıyor: ${profile.host}:${profile.port}")
                val sslFactory = createSslSocketFactory(profile.trustedCert, profile.ignoreInvalidCert)

                // Step 1: Login via /remote/logincheck to obtain SVPNCOOKIE
                appendDiag("2. /remote/logincheck kimlik doğrulaması...")
                val svpnCookie = authenticateSslVpn(sslFactory, profile, password)
                appendDiag("2. SVPNCOOKIE alındı.")

                // Step 2: Fetch XML tunnel parameters (DNS, split routes, optional assigned-addr)
                appendDiag("3. /remote/fortisslvpn_xml yapılandırması okunuyor...")
                val xmlConfig = fetchTunnelXml(sslFactory, profile, svpnCookie)
                val xmlIp = extractXmlTag(xmlConfig, "assigned-addr")
                val xmlDns = extractXmlTag(xmlConfig, "dns-server") ?: "1.1.1.1"
                val splitRoutes = extractSplitRoutes(xmlConfig)
                appendDiag("3. XML: ip=${xmlIp ?: "IPCP bekleniyor"}, dns=$xmlDns, rota=${splitRoutes.size}")

                // Step 3: Open persistent /remote/sslvpn-tunnel TLS stream
                appendDiag("4. /remote/sslvpn-tunnel açılıyor...")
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
                    append("User-Agent: $USER_AGENT\r\n")
                    append("Cookie: SVPNCOOKIE=$svpnCookie\r\n")
                    append("Connection: keep-alive\r\n\r\n")
                }
                out.write(tunnelReq.toByteArray(Charsets.US_ASCII))
                out.flush()

                val statusLine = readHttpHeaders(input)
                appendDiag("4. Tünel yanıtı: $statusLine")
                if (!statusLine.contains("200")) {
                    throw IllegalStateException("SSL VPN tüneli reddedildi ($statusLine).")
                }

                // Step 4: Perform RFC 1662 HDLC PPP LCP + IPCP negotiation to obtain real IP & DNS
                appendDiag("5. PPP LCP / IPCP el sıkışması başlıyor...")
                val negotiated = negotiatePppAndIpcp(input, out, xmlIp, xmlDns)
                appendDiag("5. IP alındı: ${negotiated.ip}, DNS: ${negotiated.dns}")

                // Step 5: Establish Android VpnService TUN interface
                val builder = Builder()
                    .setSession(profile.name)
                    .setMtu(1354)
                    .addAddress(negotiated.ip, 32)
                    .addDnsServer(negotiated.dns)

                if (profile.splitTunnel && splitRoutes.isNotEmpty()) {
                    for ((netIp, prefix) in splitRoutes) {
                        try {
                            builder.addRoute(netIp, prefix)
                        } catch (_: Exception) {
                        }
                    }
                } else {
                    builder.addRoute("0.0.0.0", 0)
                }

                if (profile.perAppMode == "split_only" && profile.autoTriggerApps.isNotEmpty()) {
                    for (pkg in profile.autoTriggerApps) {
                        try {
                            builder.addAllowedApplication(pkg)
                        } catch (_: Exception) {
                        }
                    }
                } else {
                    try {
                        builder.addDisallowedApplication(packageName)
                    } catch (_: Exception) {
                    }
                }

                val tun = builder.establish()
                    ?: throw IllegalStateException("Android VPN arayüzü oluşturulamadı.")
                vpnInterface = tun

                appendDiag("6. Tünel aktif! (${negotiated.ip})")
                updateState("CONNECTED", "Bağlı · ${negotiated.ip}", negotiated.ip)
                updateNotification(profile.name, "Bağlı · ${negotiated.ip} (${profile.host})")

                // Step 6: Bidirectional IPv4 packet forwarding over HDLC-wrapped 0x5050 frames
                runDataLoop(tun, input, out)
            } catch (e: Exception) {
                val reason = when {
                    e.message?.contains("Trust anchor", ignoreCase = true) == true ||
                        e.message?.contains("CertPathValidator", ignoreCase = true) == true ->
                        "Kurumsal SSL sertifikası doğrulanamadı. Profil ayarlarından 'Öz-İmzalı Sertifika Uyarısını Gizle' seçeneğini açın veya sertifika SHA-256 parmak izini çekin."
                    else -> e.message ?: "SSL VPN bağlantı hatası."
                }
                appendDiag("HATA: $reason")
                if (running.get()) {
                    updateState("ERROR", reason)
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

    private fun hostHeader(profile: LocalVpnProfile): String {
        return if (profile.port == 443) profile.host else "${profile.host}:${profile.port}"
    }

    private fun authenticateSslVpn(
        factory: SSLSocketFactory,
        profile: LocalVpnProfile,
        password: String
    ): String {
        // Warm-up GET /remote/login (required by some FortiOS firmware versions)
        try {
            val warm = (factory.createSocket(profile.host, profile.port) as SSLSocket).apply {
                soTimeout = 8_000
                startHandshake()
            }
            protect(warm)
            warm.use { s ->
                val realmPath = if (profile.realm.isNotBlank()) "/${profile.realm.trim('/')}" else "/remote/login"
                val getReq = "GET $realmPath HTTP/1.1\r\nHost: ${hostHeader(profile)}\r\nUser-Agent: $USER_AGENT\r\nConnection: close\r\n\r\n"
                s.outputStream.write(getReq.toByteArray(Charsets.US_ASCII))
                s.outputStream.flush()
                s.inputStream.read(ByteArray(1024))
            }
        } catch (_: Exception) {
            // Continue to logincheck
        }

        val sock = (factory.createSocket(profile.host, profile.port) as SSLSocket).apply {
            soTimeout = 12_000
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
                append("&just_logged_in=1")
                if (encRealm.isNotEmpty()) {
                    append("&realm=").append(encRealm)
                }
            }
            val bodyBytes = body.toByteArray(Charsets.UTF_8)
            val req = buildString {
                append("POST /remote/logincheck HTTP/1.1\r\n")
                append("Host: ${hostHeader(profile)}\r\n")
                append("User-Agent: $USER_AGENT\r\n")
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
            if (cookie.isNullOrEmpty() || cookie == "deleted") {
                if (response.contains("token", ignoreCase = true) || response.contains("ret=2")) {
                    throw IllegalStateException("Sunucu ek doğrulama (2FA / Token) istiyor.")
                }
                throw IllegalStateException("Kullanıcı adı veya parola kabul edilmedi (SVPNCOOKIE dönmedi).")
            }
            cookie
        }
    }

    private fun fetchTunnelXml(
        factory: SSLSocketFactory,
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
                    append("Host: ${hostHeader(profile)}\r\n")
                    append("User-Agent: $USER_AGENT\r\n")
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

    private data class NegotiatedParams(val ip: String, val dns: String)

    private fun negotiatePppAndIpcp(
        tlsIn: BufferedInputStream,
        tlsOut: OutputStream,
        fallbackIp: String?,
        fallbackDns: String
    ): NegotiatedParams {
        var lcpId = 1
        var ipcpId = 1
        var lcpDone = false
        var ipcpReqSent = false
        var assignedIp = if (!fallbackIp.isNullOrBlank() && fallbackIp != "0.0.0.0") fallbackIp else "0.0.0.0"
        var assignedDns = fallbackDns

        // Send initial LCP Configure-Request (MRU=1354)
        sendPppPacket(
            tlsOut,
            0xC021,
            byteArrayOf(0x01, (lcpId++).toByte(), 0x00, 0x08, 0x01, 0x04, 0x05, 0x4A)
        )

        val deadline = System.currentTimeMillis() + 12_000L
        while (running.get() && System.currentTimeMillis() < deadline) {
            val ppp = readFortiPppFrame(tlsIn) ?: break
            if (ppp.size < 2) continue
            val proto = ((ppp[0].toInt() and 0xFF) shl 8) or (ppp[1].toInt() and 0xFF)
            val payload = ppp.copyOfRange(2, ppp.size)
            if (payload.size < 4) continue
            val code = payload[0].toInt() and 0xFF

            when (proto) {
                0xC021 -> { // LCP
                    when (code) {
                        0x01 -> { // Configure-Request from FortiGate -> ACK it
                            val ack = payload.copyOf()
                            ack[0] = 0x02
                            sendPppPacket(tlsOut, 0xC021, ack)
                            if (!ipcpReqSent) {
                                ipcpReqSent = true
                                sendIpcpRequest(tlsOut, ipcpId++, assignedIp, "0.0.0.0")
                            }
                        }
                        0x02 -> { // Configure-Ack for our LCP
                            lcpDone = true
                            if (!ipcpReqSent) {
                                ipcpReqSent = true
                                sendIpcpRequest(tlsOut, ipcpId++, assignedIp, "0.0.0.0")
                            }
                        }
                        0x03, 0x04 -> { // Nak / Reject -> send minimal empty LCP req
                            sendPppPacket(tlsOut, 0xC021, byteArrayOf(0x01, (lcpId++).toByte(), 0x00, 0x04))
                        }
                        0x09 -> { // Echo-Request -> Echo-Reply
                            val reply = payload.copyOf()
                            reply[0] = 0x0A
                            sendPppPacket(tlsOut, 0xC021, reply)
                        }
                    }
                }
                0x8021 -> { // IPCP
                    when (code) {
                        0x01 -> { // FortiGate IPCP Configure-Request -> ACK
                            val ack = payload.copyOf()
                            ack[0] = 0x02
                            sendPppPacket(tlsOut, 0x8021, ack)
                        }
                        0x03 -> { // FortiGate IPCP Configure-Nak -> contains our real assigned IP & DNS!
                            val parsed = parseIpcpOptions(payload)
                            if (parsed.first != null) assignedIp = parsed.first!!
                            if (parsed.second != null) assignedDns = parsed.second!!
                            sendIpcpRequest(tlsOut, ipcpId++, assignedIp, assignedDns)
                        }
                        0x02 -> { // FortiGate IPCP Configure-Ack -> IPCP complete!
                            val parsed = parseIpcpOptions(payload)
                            if (parsed.first != null && parsed.first != "0.0.0.0") assignedIp = parsed.first!!
                            if (parsed.second != null && parsed.second != "0.0.0.0") assignedDns = parsed.second!!
                            if (assignedIp != "0.0.0.0") {
                                return NegotiatedParams(assignedIp, assignedDns)
                            }
                        }
                    }
                }
            }
            if (lcpDone && assignedIp != "0.0.0.0" && ipcpId > 2) {
                return NegotiatedParams(assignedIp, assignedDns)
            }
        }

        if (assignedIp != "0.0.0.0") {
            return NegotiatedParams(assignedIp, assignedDns)
        }
        throw IllegalStateException("PPP/IPCP üzerinden VPN IP adresi alınamadı. OpenConnect (F-Droid) motorunu deneyebilirsiniz.")
    }

    private fun sendIpcpRequest(out: OutputStream, id: Int, ip: String, dns: String) {
        val ipBytes = parseIpv4Bytes(ip)
        val dnsBytes = parseIpv4Bytes(dns)
        val payload = byteArrayOf(
            0x01, id.toByte(), 0x00, 0x10,
            0x03, 0x06, ipBytes[0], ipBytes[1], ipBytes[2], ipBytes[3],
            0x81.toByte(), 0x06, dnsBytes[0], dnsBytes[1], dnsBytes[2], dnsBytes[3]
        )
        sendPppPacket(out, 0x8021, payload)
    }

    private fun parseIpcpOptions(payload: ByteArray): Pair<String?, String?> {
        var ip: String? = null
        var dns: String? = null
        var i = 4
        while (i + 2 <= payload.size) {
            val optType = payload[i].toInt() and 0xFF
            val optLen = payload[i + 1].toInt() and 0xFF
            if (optLen < 2 || i + optLen > payload.size) break
            if (optLen == 6) {
                val addr = "${payload[i + 2].toInt() and 0xFF}.${payload[i + 3].toInt() and 0xFF}.${payload[i + 4].toInt() and 0xFF}.${payload[i + 5].toInt() and 0xFF}"
                if (optType == 3) ip = addr
                if (optType == 129) dns = addr
            }
            i += optLen
        }
        return ip to dns
    }

    private fun parseIpv4Bytes(ip: String): ByteArray {
        val parts = ip.split(".").mapNotNull { it.toIntOrNull() }
        if (parts.size != 4) return byteArrayOf(0, 0, 0, 0)
        return byteArrayOf(
            (parts[0] and 0xFF).toByte(),
            (parts[1] and 0xFF).toByte(),
            (parts[2] and 0xFF).toByte(),
            (parts[3] and 0xFF).toByte()
        )
    }

    private fun runDataLoop(
        tun: ParcelFileDescriptor,
        tlsIn: BufferedInputStream,
        tlsOut: OutputStream
    ) {
        val tunIn = FileInputStream(tun.fileDescriptor)
        val tunOut = FileOutputStream(tun.fileDescriptor)

        val uplink = Thread {
            val buf = ByteArray(2048)
            try {
                while (running.get()) {
                    val len = tunIn.read(buf)
                    if (len <= 0) continue
                    val ipPayload = buf.copyOf(len)
                    synchronized(tlsOut) {
                        sendPppPacket(tlsOut, 0x0021, ipPayload)
                    }
                }
            } catch (_: Exception) {
            }
        }.apply {
            name = "FortiQuick-Uplink"
            start()
        }

        try {
            while (running.get()) {
                val ppp = readFortiPppFrame(tlsIn) ?: break
                if (ppp.size < 2) continue
                val proto = ((ppp[0].toInt() and 0xFF) shl 8) or (ppp[1].toInt() and 0xFF)
                val payload = ppp.copyOfRange(2, ppp.size)

                when (proto) {
                    0x0021 -> {
                        if (payload.isNotEmpty()) {
                            tunOut.write(payload)
                        }
                    }
                    0xC021 -> {
                        if (payload.isNotEmpty() && (payload[0].toInt() and 0xFF) == 0x09) {
                            val reply = payload.copyOf()
                            reply[0] = 0x0A
                            synchronized(tlsOut) {
                                sendPppPacket(tlsOut, 0xC021, reply)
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

    /**
     * Wraps a PPP protocol + payload inside RFC 1662 async HDLC (0x7E + FF 03 + proto + data + FCS16 + 0x7E
     * with 0x7D byte-stuffing) and then prefixes the 6-byte Fortinet 0x50 0x50 tunnel header.
     */
    private fun sendPppPacket(out: OutputStream, protocol: Int, payload: ByteArray) {
        val raw = ByteArray(4 + payload.size)
        raw[0] = 0xFF.toByte()
        raw[1] = 0x03
        raw[2] = ((protocol ushr 8) and 0xFF).toByte()
        raw[3] = (protocol and 0xFF).toByte()
        System.arraycopy(payload, 0, raw, 4, payload.size)

        val fcs = computeFcs16(raw, 0, raw.size)
        val hdlc = ByteArrayOutputStream(raw.size + 16)
        hdlc.write(0x7E)
        fun writeEscaped(b: Int) {
            val v = b and 0xFF
            if (v == 0x7E || v == 0x7D || v < 0x20) {
                hdlc.write(0x7D)
                hdlc.write(v xor 0x20)
            } else {
                hdlc.write(v)
            }
        }
        for (b in raw) writeEscaped(b.toInt())
        writeEscaped(fcs and 0xFF)
        writeEscaped((fcs ushr 8) and 0xFF)
        hdlc.write(0x7E)

        val encoded = hdlc.toByteArray()
        val totalLen = encoded.size + 6
        val header = byteArrayOf(
            ((totalLen ushr 8) and 0xFF).toByte(),
            (totalLen and 0xFF).toByte(),
            0x50,
            0x50,
            ((encoded.size ushr 8) and 0xFF).toByte(),
            (encoded.size and 0xFF).toByte()
        )
        out.write(header)
        out.write(encoded)
        out.flush()
    }

    /**
     * Reads one 6-byte Fortinet 0x5050 frame and unwraps RFC 1662 HDLC (if present) + strips FF 03 + FCS16.
     * Returns [proto_hi, proto_lo, ...payload].
     */
    private fun readFortiPppFrame(input: InputStream): ByteArray? {
        val hdr = ByteArray(6)
        if (!readExact(input, hdr, 6)) return null
        val payloadLen = ((hdr[4].toInt() and 0xFF) shl 8) or (hdr[5].toInt() and 0xFF)
        if (payloadLen <= 0 || payloadLen > 8192) return null
        val raw = ByteArray(payloadLen)
        if (!readExact(input, raw, payloadLen)) return null

        // Check if HDLC-delimited (starts with 0x7E)
        val unstuffed = if (raw[0] == 0x7E.toByte()) {
            val baos = ByteArrayOutputStream(raw.size)
            var escape = false
            for (i in 1 until raw.size) {
                val b = raw[i].toInt() and 0xFF
                if (b == 0x7E) break
                if (escape) {
                    baos.write(b xor 0x20)
                    escape = false
                } else if (b == 0x7D) {
                    escape = true
                } else {
                    baos.write(b)
                }
            }
            val decoded = baos.toByteArray()
            if (decoded.size >= 4) decoded.copyOfRange(0, decoded.size - 2) else decoded
        } else {
            raw
        }

        // Strip optional PPP Address/Control (0xFF 0x03)
        return if (unstuffed.size >= 4 && unstuffed[0] == 0xFF.toByte() && unstuffed[1] == 0x03.toByte()) {
            unstuffed.copyOfRange(2, unstuffed.size)
        } else {
            unstuffed
        }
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
    ): SSLSocketFactory {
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
                        throw java.security.cert.CertificateException("Sunucu sertifika SHA-256 parmak izi uyuşmuyor.")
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
