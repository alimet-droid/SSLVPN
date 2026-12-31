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
import android.net.wifi.WifiInfo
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
 * Independent Android VpnService implementing the exact OpenConnect-compatible
 * FortiGate SSL VPN v1 wire protocol:
 * 1. GET / + POST /remote/logincheck -> SVPNCOOKIE (Mozilla/5.0 SV1)
 * 2. GET /remote/fortisslvpn_xml?dual_stack=1 -> attribute-based XML (<assigned-addr ipv4="..."/>, <dns ip="..."/>)
 * 3. GET /remote/sslvpn-tunnel HTTP/1.1 (no HTTP 200 on success; immediate PPP_ENCAP_FORTINET)
 * 4. Raw synchronous PPP inside 6-byte 0x5050 frames (NO 0x7E HDLC, NO FCS-16)
 *    + GFtype\0heartbeat\0 keepalive echo
 * 5. Full LCP (MRU + Magic-Number) + IPCP negotiation -> Android TUN IPv4 forwarding
 */
class SslVpnTunnelService : VpnService() {

    companion object {
        const val ACTION_CONNECT = "com.fortiquick.android.ACTION_CONNECT"
        const val ACTION_DISCONNECT = "com.fortiquick.android.ACTION_DISCONNECT"
        const val EXTRA_EPHEMERAL_PASSWORD = "extra_ephemeral_password"

        private const val CHANNEL_ID = "fortiquick_vpn_channel"
        private const val NOTIFICATION_ID = 4041
        private const val USER_AGENT = "Mozilla/5.0 SV1"
        private const val TUNNEL_MTU = 1354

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
            if (diagnosticLogs.size > 40) {
                diagnosticLogs.removeAt(0)
            }
            diagnosticLogs.add(msg)
        }

        fun getCurrentWifiSsid(ctx: Context): String {
            return try {
                var ssid: String? = null
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val cm = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                    val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
                    if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        val wifiInfo = caps.transportInfo as? WifiInfo
                        ssid = wifiInfo?.ssid?.trim('"')
                    }
                }
                if (ssid.isNullOrBlank() || ssid == "<unknown ssid>") {
                    val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                    @Suppress("DEPRECATION")
                    ssid = wm?.connectionInfo?.ssid?.trim('"')
                }
                if (ssid.isNullOrBlank() || ssid == "<unknown ssid>") "" else ssid
            } catch (_: SecurityException) {
                ""
            } catch (_: Exception) {
                ""
            }
        }

        fun findMatchingBypassSsid(ctx: Context, bypassNetworks: List<String>): String? {
            if (bypassNetworks.isEmpty()) return null
            val currentSsid = getCurrentWifiSsid(ctx)
            if (currentSsid.isBlank()) return null
            return bypassNetworks.firstOrNull { it.equals(currentSsid, ignoreCase = true) }
        }

        fun markTrustedNetworkBypass(ctx: Context, ssid: String) {
            diagnosticLogs.clear()
            appendDiag("Güvenilen Wi-Fi ($ssid) algılandı -> VPN pas geçildi.")
            currentState = "BYPASSED"
            statusDetail = "Güvenilen ağ ($ssid) — VPN pas geçildi"
            assignedTunnelIp = ""
            activeProfileId = ""
            FortiQuickTileService.requestTileSync(ctx)
        }

        fun markConnectingStarting(ctx: Context, profileName: String) {
            if (currentState != "CONNECTED") {
                currentState = "CONNECTING"
                statusDetail = "$profileName bağlanıyor..."
                assignedTunnelIp = ""
                FortiQuickTileService.requestTileSync(ctx)
            }
        }
    }

    private data class XmlTunnelConfig(
        val assignedIp: String?,
        val dnsServers: List<String>,
        val searchDomain: String?,
        val splitRoutes: List<Pair<String, Int>>
    )

    private data class NegotiatedParams(
        val ip: String,
        val dnsServers: List<String>,
        val mtu: Int,
        val localMagic: ByteArray
    )

    private val running = AtomicBoolean(false)
    private var vpnInterface: ParcelFileDescriptor? = null
    private var tunnelSocket: SSLSocket? = null
    private var workerThread: Thread? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_DISCONNECT -> {
                AppAutoVpnWatcherService.markManualDisconnect()
                stopTunnel("Bağlantı kapatıldı")
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_CONNECT -> {
                val profile = VpnConfigStore.loadActiveProfile(this)
                // Always satisfy startForegroundService contract before any early exit
                // so Android never crashes the app with ForegroundServiceDidNotStartInTimeException.
                startForeground(
                    NOTIFICATION_ID,
                    buildNotification(profile?.name?.ifBlank { "SSL VPN" } ?: "SSL VPN", "Bağlantı hazırlanıyor...")
                )

                if (profile == null || profile.host.isBlank()) {
                    updateState("ERROR", "Geçerli SSL VPN profili bulunamadı.")
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                    return START_NOT_STICKY
                }

                val bypassMatch = findMatchingBypassSsid(this, profile.bypassNetworks)
                if (bypassMatch != null) {
                    markTrustedNetworkBypass(this, bypassMatch)
                    stopForeground(STOP_FOREGROUND_REMOVE)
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
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                    return START_NOT_STICKY
                }

                updateNotification(profile.name, "Bağlanıyor...")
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
                val host = sanitizeHost(profile.host)
                appendDiag("1. TLS bağlanıyor: $host:${profile.port}")
                val sslFactory = createSslSocketFactory(profile.trustedCert, profile.ignoreInvalidCert)

                // Step 1: Login via /remote/logincheck -> SVPNCOOKIE
                appendDiag("2. /remote/logincheck kimlik doğrulaması...")
                val svpnCookie = authenticateSslVpn(sslFactory, host, profile, password)
                appendDiag("2. SVPNCOOKIE alındı.")

                // Step 2: Fetch XML tunnel parameters (?dual_stack=1)
                appendDiag("3. /remote/fortisslvpn_xml?dual_stack=1 okunuyor...")
                val xmlRaw = fetchTunnelXml(sslFactory, host, profile, svpnCookie)
                val xmlCfg = parseFortinetXml(xmlRaw)
                appendDiag(
                    "3. XML: IP=${xmlCfg.assignedIp ?: "IPCP"}, DNS=${xmlCfg.dnsServers.joinToString(",")}, rota=${xmlCfg.splitRoutes.size}"
                )

                // Step 3: Open persistent /remote/sslvpn-tunnel TLS stream
                // Per OpenConnect fortinet.c, FortiGate normally sends NO HTTP response on success
                // and immediately transitions the TLS stream to 0x5050-encapsulated raw PPP frames.
                appendDiag("4. /remote/sslvpn-tunnel TLS akışı açılıyor...")
                val sock = (sslFactory.createSocket(host, profile.port) as SSLSocket).apply {
                    protect(this)
                    tcpNoDelay = true
                    soTimeout = 30_000
                    startHandshake()
                }
                tunnelSocket = sock

                val out = sock.outputStream
                val input = BufferedInputStream(sock.inputStream, 16_384)

                val tunnelReq = buildString {
                    append("GET /remote/sslvpn-tunnel HTTP/1.1\r\n")
                    append("Host: ${hostHeader(host, profile.port)}\r\n")
                    append("User-Agent: $USER_AGENT\r\n")
                    append("Cookie: SVPNCOOKIE=$svpnCookie\r\n")
                    append("\r\n")
                }
                out.write(tunnelReq.toByteArray(Charsets.US_ASCII))
                out.flush()

                // Step 4: Immediately start PPP LCP + IPCP negotiation (raw PPP inside 0x5050, NO HDLC)
                appendDiag("5. PPP LCP / IPCP el sıkışması başlıyor...")
                val negotiated = negotiatePppAndIpcp(input, out, xmlCfg)
                appendDiag(
                    "5. PPP NETWORK: IP=${negotiated.ip}, MTU=${negotiated.mtu}, DNS=${negotiated.dnsServers.joinToString(",")}"
                )

                // Step 5: Configure Android VpnService TUN interface
                val builder = Builder()
                    .setSession(profile.name)
                    .setMtu(negotiated.mtu)
                    .addAddress(negotiated.ip, 32)

                val dnsList = negotiated.dnsServers.ifEmpty { listOf("1.1.1.1") }
                for (dns in dnsList) {
                    try {
                        builder.addDnsServer(dns)
                    } catch (_: Exception) {
                    }
                }
                if (!xmlCfg.searchDomain.isNullOrBlank()) {
                    try {
                        builder.addSearchDomain(xmlCfg.searchDomain)
                    } catch (_: Exception) {
                    }
                }

                if (profile.splitTunnel && xmlCfg.splitRoutes.isNotEmpty()) {
                    for ((netIp, prefix) in xmlCfg.splitRoutes) {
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

                // Remove short handshake read timeout for steady-state tunnel traffic
                try {
                    sock.soTimeout = 0
                } catch (_: Exception) {
                }

                appendDiag("6. Tünel aktif! (${negotiated.ip})")
                updateState("CONNECTED", "Bağlı · ${negotiated.ip}", negotiated.ip)
                updateNotification(profile.name, "Bağlı · ${negotiated.ip} (${profile.host})")

                // Step 6: Bidirectional IPv4 packet forwarding + LCP Echo + GFtype.heartbeat echo
                runDataLoop(tun, input, out, negotiated.localMagic)
            } catch (e: Exception) {
                val reason = when {
                    e.message?.contains("Trust anchor", ignoreCase = true) == true ||
                        e.message?.contains("CertPathValidator", ignoreCase = true) == true ||
                        e.message?.contains("CertificateException", ignoreCase = true) == true ->
                        "Kurumsal SSL sertifikası doğrulanamadı. Profil ayarlarından 'Öz-İmzalı Sertifika Uyarısını Gizle' seçeneğini açın."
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

    private fun sanitizeHost(raw: String): String {
        return raw.trim()
            .removePrefix("https://")
            .removePrefix("http://")
            .substringBefore("/")
            .substringBefore(":")
            .trim()
    }

    private fun hostHeader(host: String, port: Int): String {
        return if (port == 443) host else "$host:$port"
    }

    private fun authenticateSslVpn(
        factory: SSLSocketFactory,
        host: String,
        profile: LocalVpnProfile,
        password: String
    ): String {
        // Warm-up GET / (same as OpenConnect)
        try {
            val warm = (factory.createSocket(host, profile.port) as SSLSocket).apply {
                protect(this)
                soTimeout = 8_000
                startHandshake()
            }
            warm.use { s ->
                val realmPath = if (profile.realm.isNotBlank()) "/${profile.realm.trim('/')}" else "/"
                val getReq = "GET $realmPath HTTP/1.1\r\nHost: ${hostHeader(host, profile.port)}\r\nUser-Agent: $USER_AGENT\r\nConnection: close\r\n\r\n"
                s.outputStream.write(getReq.toByteArray(Charsets.US_ASCII))
                s.outputStream.flush()
                readHttpHeadersRaw(BufferedInputStream(s.inputStream))
            }
        } catch (_: Exception) {
        }

        val sock = (factory.createSocket(host, profile.port) as SSLSocket).apply {
            protect(this)
            soTimeout = 15_000
            startHandshake()
        }
        return sock.use { s ->
            val encUser = URLEncoder.encode(profile.username, "UTF-8")
            val encPass = URLEncoder.encode(password, "UTF-8")
            val encRealm = URLEncoder.encode(profile.realm.trim('/'), "UTF-8")
            val body = "username=$encUser&credential=$encPass&realm=$encRealm&ajax=1&just_logged_in=1"
            val bodyBytes = body.toByteArray(Charsets.UTF_8)
            val req = buildString {
                append("POST /remote/logincheck HTTP/1.1\r\n")
                append("Host: ${hostHeader(host, profile.port)}\r\n")
                append("User-Agent: $USER_AGENT\r\n")
                append("Content-Type: application/x-www-form-urlencoded\r\n")
                append("Content-Length: ${bodyBytes.size}\r\n")
                append("Connection: close\r\n\r\n")
            }
            s.outputStream.write(req.toByteArray(Charsets.US_ASCII))
            s.outputStream.write(bodyBytes)
            s.outputStream.flush()

            val bis = BufferedInputStream(s.inputStream)
            val headers = readHttpHeadersRaw(bis)
            val statusLine = headers.lineSequence().firstOrNull()?.trim() ?: ""
            appendDiag("2. logincheck yanıtı: $statusLine")

            val match = Regex("Set-Cookie:\\s*SVPNCOOKIE=([^;\\r\\n]+)", RegexOption.IGNORE_CASE)
                .find(headers)
            val cookie = match?.groupValues?.getOrNull(1)?.trim()
            if (!cookie.isNullOrEmpty() && cookie != "deleted") {
                return@use cookie
            }

            // Only read body if login failed so we can diagnose 2FA vs wrong credentials
            val respBody = readHttpBody(bis, headers)
            if (respBody.contains("token", ignoreCase = true) || respBody.contains("ret=2")) {
                throw IllegalStateException("Sunucu ek doğrulama (2FA / Token) istiyor.")
            }
            throw IllegalStateException("Kullanıcı adı veya parola kabul edilmedi (SVPNCOOKIE dönmedi).")
        }
    }

    private fun fetchTunnelXml(
        factory: SSLSocketFactory,
        host: String,
        profile: LocalVpnProfile,
        cookie: String
    ): String {
        return try {
            val sock = (factory.createSocket(host, profile.port) as SSLSocket).apply {
                protect(this)
                soTimeout = 12_000
                startHandshake()
            }
            sock.use { s ->
                val req = buildString {
                    append("GET /remote/fortisslvpn_xml?dual_stack=1 HTTP/1.1\r\n")
                    append("Host: ${hostHeader(host, profile.port)}\r\n")
                    append("User-Agent: $USER_AGENT\r\n")
                    append("Cookie: SVPNCOOKIE=$cookie\r\n")
                    append("Connection: close\r\n\r\n")
                }
                s.outputStream.write(req.toByteArray(Charsets.US_ASCII))
                s.outputStream.flush()

                val bis = BufferedInputStream(s.inputStream)
                val headers = readHttpHeadersRaw(bis)
                val statusLine = headers.lineSequence().firstOrNull()?.trim() ?: ""
                appendDiag("3. fortisslvpn_xml: $statusLine")
                readHttpBody(bis, headers)
            }
        } catch (e: Exception) {
            appendDiag("3. XML okuma uyarısı: ${e.message}")
            ""
        }
    }

    /**
     * Parses FortiGate attribute-based XML from /remote/fortisslvpn_xml?dual_stack=1:
     * <ipv4>
     *   <dns ip="172.18.0.11" domain="akdeniz.edu.tr"/>
     *   <dns ip="172.18.0.12"/>
     *   <assigned-addr ipv4="10.76.100.2"/>
     *   <split-tunnel-info><addr ip="..." mask="..."/></split-tunnel-info>
     * </ipv4>
     */
    private fun parseFortinetXml(xml: String): XmlTunnelConfig {
        val ipv4Block = Regex("<ipv4[^>]*>(.*?)</ipv4>", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
            .find(xml)?.groupValues?.getOrNull(1) ?: xml

        // Assigned IPv4: attribute-based first, text-content fallback
        val assignedIp = Regex(
            "<assigned-addr[^>]*\\bipv4=['\"]([0-9.]+)['\"]",
            RegexOption.IGNORE_CASE
        ).find(ipv4Block)?.groupValues?.getOrNull(1)
            ?: Regex("<assigned-addr[^>]*>([0-9.]+)</assigned-addr>", RegexOption.IGNORE_CASE)
                .find(ipv4Block)?.groupValues?.getOrNull(1)

        // DNS servers (attribute-based <dns ip="..."/> + fallback <dns-server>...</dns-server>)
        val dnsList = linkedSetOf<String>()
        Regex("<dns\\b[^>]*\\bip=['\"]([0-9.]+)['\"]", RegexOption.IGNORE_CASE)
            .findAll(ipv4Block)
            .forEach { m -> dnsList.add(m.groupValues[1]) }
        Regex("<dns-server[^>]*>([0-9.]+)</dns-server>", RegexOption.IGNORE_CASE)
            .findAll(ipv4Block)
            .forEach { m -> dnsList.add(m.groupValues[1]) }

        // Optional search domain
        val searchDomain = Regex(
            "<dns\\b[^>]*\\bdomain=['\"]([^'\"]+)['\"]",
            RegexOption.IGNORE_CASE
        ).find(ipv4Block)?.groupValues?.getOrNull(1)?.trim()

        // Split-tunnel positive routes only (skip negate="1")
        val splitRoutes = mutableListOf<Pair<String, Int>>()
        val stRegex = Regex(
            "<split-tunnel-info([^>]*)>(.*?)</split-tunnel-info>",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        )
        val addrRegex = Regex(
            "<addr[^>]*\\bip=['\"]([0-9.]+)['\"][^>]*\\bmask=['\"]([0-9.]+)['\"]",
            RegexOption.IGNORE_CASE
        )
        for (stMatch in stRegex.findAll(ipv4Block)) {
            val attrs = stMatch.groupValues[1]
            if (attrs.contains("negate", ignoreCase = true) && attrs.contains("1")) {
                continue
            }
            val block = stMatch.groupValues[2]
            for (addrMatch in addrRegex.findAll(block)) {
                val ip = addrMatch.groupValues[1]
                val mask = addrMatch.groupValues[2]
                val prefix = netmaskToPrefix(mask)
                if (prefix in 1..32) {
                    splitRoutes.add(ip to prefix)
                }
            }
        }

        return XmlTunnelConfig(
            assignedIp = assignedIp,
            dnsServers = dnsList.toList(),
            searchDomain = searchDomain,
            splitRoutes = splitRoutes
        )
    }

    /**
     * Exact OpenConnect PPP LCP + IPCP state machine over PPP_ENCAP_FORTINET (0x5050).
     */
    private fun negotiatePppAndIpcp(
        tlsIn: BufferedInputStream,
        tlsOut: OutputStream,
        xmlCfg: XmlTunnelConfig
    ): NegotiatedParams {
        val localMagic = ByteArray(4)
        SecureRandom().nextBytes(localMagic)

        var lcpId = 1
        var ipcpId = 1
        var lcpAckSent = false
        var lcpAckRecv = false
        var ipcpSent = false
        var ipcpAckSent = false
        var ipcpAckRecv = false

        var negotiatedMtu = TUNNEL_MTU
        var assignedIp = if (!xmlCfg.assignedIp.isNullOrBlank() && xmlCfg.assignedIp != "0.0.0.0") {
            xmlCfg.assignedIp
        } else {
            "0.0.0.0"
        }
        val dnsServers = xmlCfg.dnsServers.toMutableList()
        var requestDnsViaIpcp = dnsServers.isEmpty()

        // Send initial LCP Configure-Request (MRU + Magic-Number, NO asyncmap/PFCOMP/ACCOMP)
        sendLcpConfigRequest(tlsOut, lcpId++, negotiatedMtu, localMagic)
        appendDiag("5. LCP/id 1 Configure-Request gönderildi (MTU=$negotiatedMtu)")

        var firstPacket = true
        val deadline = System.currentTimeMillis() + 15_000L
        while (running.get() && System.currentTimeMillis() < deadline) {
            val ppp = readFortiPppFrame(tlsIn, tlsOut, checkHttpOnFirst = firstPacket) ?: break
            firstPacket = false
            if (ppp.size < 2) continue

            val proto = ((ppp[0].toInt() and 0xFF) shl 8) or (ppp[1].toInt() and 0xFF)
            val payload = ppp.copyOfRange(2, ppp.size)
            if (payload.size < 4) continue
            val code = payload[0].toInt() and 0xFF
            val pktId = payload[1].toInt() and 0xFF

            when (proto) {
                0xC021 -> { // LCP
                    when (code) {
                        0x01 -> { // Configure-Request from FortiGate -> ACK it
                            val ack = payload.copyOf()
                            ack[0] = 0x02
                            sendFortiPppFrame(tlsOut, 0xC021, ack)
                            lcpAckSent = true
                            appendDiag("5. LCP/id $pktId ACK gönderildi")
                        }
                        0x02 -> { // Configure-Ack for our LCP
                            lcpAckRecv = true
                            appendDiag("5. LCP/id $pktId sunucu tarafından onaylandı")
                        }
                        0x03, 0x04 -> { // Configure-Nak / Configure-Reject -> fallback minimal LCP
                            appendDiag("5. LCP Nak/Reject (code=$code), sade LCP deneniyor")
                            sendFortiPppFrame(
                                tlsOut,
                                0xC021,
                                byteArrayOf(0x01, (lcpId++).toByte(), 0x00, 0x04)
                            )
                        }
                        0x09 -> { // Echo-Request -> Echo-Reply with our magic
                            val reply = payload.copyOf()
                            reply[0] = 0x0A
                            if (reply.size >= 8) {
                                System.arraycopy(localMagic, 0, reply, 4, 4)
                            }
                            sendFortiPppFrame(tlsOut, 0xC021, reply)
                        }
                    }

                    if (lcpAckSent && lcpAckRecv && !ipcpSent) {
                        ipcpSent = true
                        sendIpcpConfigRequest(tlsOut, ipcpId++, assignedIp, requestDnsViaIpcp)
                        appendDiag("5. IPCP/id ${ipcpId - 1} gönderildi (IP=$assignedIp)")
                    }
                }

                0x8021 -> { // IPCP
                    when (code) {
                        0x01 -> { // FortiGate IPCP Configure-Request (peer IP) -> ACK
                            val ack = payload.copyOf()
                            ack[0] = 0x02
                            sendFortiPppFrame(tlsOut, 0x8021, ack)
                            ipcpAckSent = true
                            appendDiag("5. IPCP/id $pktId (sunucu IP) ACK gönderildi")
                        }
                        0x03 -> { // IPCP Configure-Nak -> server offers our IP/DNS
                            val (nakIp, nakDns) = parseIpcpOptions(payload)
                            if (nakIp != null && nakIp != "0.0.0.0") assignedIp = nakIp
                            if (nakDns != null && nakDns != "0.0.0.0" && !dnsServers.contains(nakDns)) {
                                dnsServers.add(nakDns)
                            }
                            appendDiag("5. IPCP Nak -> yeni IP=$assignedIp")
                            sendIpcpConfigRequest(tlsOut, ipcpId++, assignedIp, false)
                        }
                        0x04 -> { // IPCP Configure-Reject -> drop DNS solicitation and retry with IP only
                            requestDnsViaIpcp = false
                            appendDiag("5. IPCP Reject -> sadece IP ile tekrar deneniyor")
                            sendIpcpConfigRequest(tlsOut, ipcpId++, assignedIp, false)
                        }
                        0x02 -> { // IPCP Configure-Ack -> our IP accepted!
                            val (ackIp, ackDns) = parseIpcpOptions(payload)
                            if (ackIp != null && ackIp != "0.0.0.0") assignedIp = ackIp
                            if (ackDns != null && ackDns != "0.0.0.0" && !dnsServers.contains(ackDns)) {
                                dnsServers.add(ackDns)
                            }
                            ipcpAckRecv = true
                            appendDiag("5. IPCP/id $pktId onaylandı (IP=$assignedIp)")
                        }
                    }

                    if (ipcpAckSent && ipcpAckRecv && assignedIp != "0.0.0.0") {
                        return NegotiatedParams(assignedIp, dnsServers, negotiatedMtu, localMagic)
                    }
                }

                0x8057 -> { // IP6CP -> reject cleanly if server offers IPv6 on IPv4-only tunnel
                    if (code == 0x01) {
                        val protRej = ByteArray(2 + payload.size)
                        protRej[0] = 0x80.toByte()
                        protRej[1] = 0x57
                        System.arraycopy(payload, 0, protRej, 2, payload.size)
                        val rejPkt = ByteArray(4 + protRej.size)
                        rejPkt[0] = 0x08 // Protocol-Reject
                        rejPkt[1] = (lcpId++).toByte()
                        rejPkt[2] = ((rejPkt.size ushr 8) and 0xFF).toByte()
                        rejPkt[3] = (rejPkt.size and 0xFF).toByte()
                        System.arraycopy(protRej, 0, rejPkt, 4, protRej.size)
                        sendFortiPppFrame(tlsOut, 0xC021, rejPkt)
                    }
                }
            }
        }

        if (assignedIp != "0.0.0.0" && lcpAckRecv) {
            return NegotiatedParams(assignedIp, dnsServers, negotiatedMtu, localMagic)
        }
        throw IllegalStateException("PPP/IPCP el sıkışması tamamlanamadı. Detay için canlı günlüğe bakın veya OpenConnect motorunu deneyin.")
    }

    private fun sendLcpConfigRequest(out: OutputStream, id: Int, mtu: Int, magic: ByteArray) {
        // LCP Configure-Request: MRU (4 bytes) + Magic-Number (6 bytes) = 14 bytes total
        val payload = byteArrayOf(
            0x01, id.toByte(), 0x00, 0x0E,
            0x01, 0x04, ((mtu ushr 8) and 0xFF).toByte(), (mtu and 0xFF).toByte(),
            0x05, 0x06, magic[0], magic[1], magic[2], magic[3]
        )
        sendFortiPppFrame(out, 0xC021, payload)
    }

    private fun sendIpcpConfigRequest(out: OutputStream, id: Int, ip: String, requestDns: Boolean) {
        val ipBytes = parseIpv4Bytes(ip)
        val payload = if (requestDns) {
            byteArrayOf(
                0x01, id.toByte(), 0x00, 0x10,
                0x03, 0x06, ipBytes[0], ipBytes[1], ipBytes[2], ipBytes[3],
                0x81.toByte(), 0x06, 0x00, 0x00, 0x00, 0x00
            )
        } else {
            byteArrayOf(
                0x01, id.toByte(), 0x00, 0x0A,
                0x03, 0x06, ipBytes[0], ipBytes[1], ipBytes[2], ipBytes[3]
            )
        }
        sendFortiPppFrame(out, 0x8021, payload)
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
        tlsOut: OutputStream,
        localMagic: ByteArray
    ) {
        val tunIn = FileInputStream(tun.fileDescriptor)
        val tunOut = FileOutputStream(tun.fileDescriptor)

        // Uplink: Android TUN IPv4 packets -> FortiGate 0x5050 PPP (0x0021)
        val uplink = Thread {
            val buf = ByteArray(2048)
            try {
                while (running.get()) {
                    val len = tunIn.read(buf)
                    if (len <= 0) continue
                    // Only forward IPv4 packets (version == 4)
                    val version = (buf[0].toInt() ushr 4) and 0x0F
                    if (version != 4) continue
                    val ipPayload = buf.copyOf(len)
                    synchronized(tlsOut) {
                        sendFortiPppFrame(tlsOut, 0x0021, ipPayload)
                    }
                }
            } catch (_: Exception) {
            }
        }.apply {
            name = "FortiQuick-Uplink"
            start()
        }

        // Periodic LCP Echo-Request DPD keepalive every 20s
        val keepalive = Thread {
            var echoId = 1
            try {
                while (running.get()) {
                    Thread.sleep(20_000L)
                    if (!running.get()) break
                    val echoReq = byteArrayOf(
                        0x09, (echoId++ and 0xFF).toByte(), 0x00, 0x08,
                        localMagic[0], localMagic[1], localMagic[2], localMagic[3]
                    )
                    synchronized(tlsOut) {
                        sendFortiPppFrame(tlsOut, 0xC021, echoReq)
                    }
                }
            } catch (_: Exception) {
            }
        }.apply {
            name = "FortiQuick-Keepalive"
            start()
        }

        try {
            while (running.get()) {
                val ppp = readFortiPppFrame(tlsIn, tlsOut, checkHttpOnFirst = false) ?: break
                if (ppp.size < 2) continue
                val proto = ((ppp[0].toInt() and 0xFF) shl 8) or (ppp[1].toInt() and 0xFF)
                val payload = ppp.copyOfRange(2, ppp.size)

                when (proto) {
                    0x0021 -> { // IPv4 packet
                        if (payload.isNotEmpty()) {
                            tunOut.write(payload)
                        }
                    }
                    0xC021 -> { // LCP Echo-Request / Terminate-Request
                        if (payload.size >= 4) {
                            when (payload[0].toInt() and 0xFF) {
                                0x09 -> { // Echo-Request -> Echo-Reply
                                    val reply = payload.copyOf()
                                    reply[0] = 0x0A
                                    if (reply.size >= 8) {
                                        System.arraycopy(localMagic, 0, reply, 4, 4)
                                    }
                                    synchronized(tlsOut) {
                                        sendFortiPppFrame(tlsOut, 0xC021, reply)
                                    }
                                }
                                0x05 -> { // Terminate-Request -> Terminate-Ack & exit
                                    val ack = payload.copyOf()
                                    ack[0] = 0x06
                                    synchronized(tlsOut) {
                                        sendFortiPppFrame(tlsOut, 0xC021, ack)
                                    }
                                    appendDiag("Sunucu LCP Terminate gönderdi.")
                                    break
                                }
                            }
                        }
                    }
                }
            }
        } finally {
            running.set(false)
            uplink.interrupt()
            keepalive.interrupt()
        }
    }

    // Exact OpenConnect PPP_ENCAP_FORTINET frame writer:
    // totalLen(2) + 0x50 0x50 + pppLen(2) + 0xFF 0x03 + proto(2) + payload
    // (NO 0x7E HDLC flags, NO 0x7D byte-stuffing, NO CRC-16 FCS)
    private fun sendFortiPppFrame(out: OutputStream, protocol: Int, payload: ByteArray) {
        val pppLen = 4 + payload.size
        val totalLen = 6 + pppLen
        val frame = ByteArray(totalLen)
        frame[0] = ((totalLen ushr 8) and 0xFF).toByte()
        frame[1] = (totalLen and 0xFF).toByte()
        frame[2] = 0x50
        frame[3] = 0x50
        frame[4] = ((pppLen ushr 8) and 0xFF).toByte()
        frame[5] = (pppLen and 0xFF).toByte()
        frame[6] = 0xFF.toByte()
        frame[7] = 0x03
        frame[8] = ((protocol ushr 8) and 0xFF).toByte()
        frame[9] = (protocol and 0xFF).toByte()
        System.arraycopy(payload, 0, frame, 10, payload.size)
        out.write(frame)
        out.flush()
    }

    /**
     * Exact OpenConnect PPP_ENCAP_FORTINET frame reader with:
     * 1. First-packet HTTP error response detection (e.g. "HTTP/1.1 403 ...")
     * 2. FortiOS GFtype\0heartbeat\0 pre-PPP keepalive echo so the session never drops
     * 3. Standard 6-byte 0x5050 PPP frame decoding
     */
    private fun readFortiPppFrame(
        input: InputStream,
        tlsOut: OutputStream,
        checkHttpOnFirst: Boolean
    ): ByteArray? {
        var checkHttp = checkHttpOnFirst
        while (running.get()) {
            val prefix = ByteArray(4)
            if (!readExact(input, prefix, 4)) return null

            // On first read, FortiGate normally sends 0x5050 directly (no HTTP response).
            // If an HTTP header arrives, consume up to \r\n\r\n: continue on 200 OK, fail on 4xx/3xx/5xx.
            if (checkHttp) {
                checkHttp = false
                if (prefix[0] == 'H'.code.toByte() &&
                    prefix[1] == 'T'.code.toByte() &&
                    prefix[2] == 'T'.code.toByte() &&
                    prefix[3] == 'P'.code.toByte()
                ) {
                    val restHeaders = readHttpHeadersFromStream(input)
                    val statusLine = ("HTTP$restHeaders").lineSequence().firstOrNull()?.trim() ?: "HTTP hata"
                    appendDiag("4. Tünel HTTP yanıtı: $statusLine")
                    if (!statusLine.contains("200")) {
                        throw IllegalStateException("SSL VPN tüneli reddedildi ($statusLine).")
                    }
                    continue
                }
            }

            val totalLen = ((prefix[0].toInt() and 0xFF) shl 8) or (prefix[1].toInt() and 0xFF)
            val magic = ((prefix[2].toInt() and 0xFF) shl 8) or (prefix[3].toInt() and 0xFF)

            if (magic == 0x5050) {
                val lenBytes = ByteArray(2)
                if (!readExact(input, lenBytes, 2)) return null
                val payloadLen = ((lenBytes[0].toInt() and 0xFF) shl 8) or (lenBytes[1].toInt() and 0xFF)
                if (payloadLen <= 0 || payloadLen > 8192) return null

                val raw = ByteArray(payloadLen)
                if (!readExact(input, raw, payloadLen)) return null

                // Strip standard PPP Address/Control (0xFF 0x03) if present
                return if (raw.size >= 4 && raw[0] == 0xFF.toByte() && raw[1] == 0x03.toByte()) {
                    raw.copyOfRange(2, raw.size)
                } else {
                    raw
                }
            } else {
                // Non-0x5050 control packet such as FortiGate GFtype\0heartbeat\0 (00 13 47 46 ...)
                if (totalLen < 4 || totalLen > 8192) {
                    appendDiag("Beklenmeyen çerçeve başlığı: len=$totalLen, magic=0x${magic.toString(16)}")
                    return null
                }
                val remLen = totalLen - 4
                val rem = ByteArray(remLen)
                if (remLen > 0 && !readExact(input, rem, remLen)) return null

                val fullControl = ByteArray(totalLen)
                System.arraycopy(prefix, 0, fullControl, 0, 4)
                if (remLen > 0) System.arraycopy(rem, 0, fullControl, 4, remLen)

                val ascii = String(fullControl, 2, totalLen - 2, Charsets.US_ASCII)
                if (ascii.contains("heartbeat", ignoreCase = true)) {
                    // Echo GFtype\0heartbeat\0 back verbatim to keep FortiGate session alive
                    synchronized(tlsOut) {
                        tlsOut.write(fullControl)
                        tlsOut.flush()
                    }
                }
                // Continue reading next PPP frame
            }
        }
        return null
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

    private fun readHttpHeadersRaw(input: BufferedInputStream): String {
        return readHttpHeadersFromStream(input)
    }

    private fun readHttpHeadersFromStream(input: InputStream): String {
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
            if (baos.size() > 16_384) break
        }
        return baos.toString("UTF-8")
    }

    private fun readHttpBody(input: BufferedInputStream, headers: String): String {
        val lowerHeaders = headers.lowercase()
        if (lowerHeaders.contains("transfer-encoding: chunked")) {
            val out = ByteArrayOutputStream()
            while (true) {
                val sizeLine = readCrLfLine(input) ?: break
                val hex = sizeLine.substringBefore(';').trim()
                val chunkSize = hex.toIntOrNull(16) ?: break
                if (chunkSize <= 0) break
                val chunk = ByteArray(chunkSize)
                if (!readExact(input, chunk, chunkSize)) break
                out.write(chunk)
                readCrLfLine(input) // trailing CRLF after chunk
            }
            return out.toString("UTF-8")
        }

        val clMatch = Regex("Content-Length:\\s*(\\d+)", RegexOption.IGNORE_CASE).find(headers)
        val contentLen = clMatch?.groupValues?.getOrNull(1)?.toIntOrNull()
        if (contentLen != null && contentLen > 0 && contentLen < 512_000) {
            val body = ByteArray(contentLen)
            readExact(input, body, contentLen)
            return String(body, Charsets.UTF_8)
        }

        val baos = ByteArrayOutputStream()
        val buf = ByteArray(4096)
        while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            baos.write(buf, 0, n)
            if (baos.size() > 512_000) break
        }
        return baos.toString("UTF-8")
    }

    private fun readCrLfLine(input: InputStream): String? {
        val baos = ByteArrayOutputStream()
        var prev = -1
        while (true) {
            val b = input.read()
            if (b < 0) return if (baos.size() == 0) null else baos.toString("UTF-8")
            if (prev == '\r'.code && b == '\n'.code) {
                val arr = baos.toByteArray()
                return String(arr, 0, (arr.size - 1).coerceAtLeast(0), Charsets.UTF_8)
            }
            baos.write(b)
            prev = b
        }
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
