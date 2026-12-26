package com.fortiquick.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var pendingEphemeralPassword: String = ""

    companion object {
        private const val APP_URL =
            "https://ais-pre-tf7ro5uakopcxejc4rpofm-1048883005146.europe-west2.run.app"
    }

    private val vpnConsentLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode == RESULT_OK) {
                launchTunnelService(pendingEphemeralPassword)
            }
            pendingEphemeralPassword = ""
        }

    private val runtimePermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
            FortiQuickTileService.requestTileSync(this)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        requestHelpfulPermissions()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            addJavascriptInterface(NativeVpnBridge(), "FortiQuickAndroid")
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    val host = uri.host?.lowercase() ?: ""
                    if (uri.scheme == "https" && !host.endsWith(".run.app")) {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                        return true
                    }
                    return false
                }
            }
        }

        setContentView(webView)
        webView.loadUrl(APP_URL)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    finish()
                }
            }
        })
    }

    private fun requestHelpfulPermissions() {
        val needed = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.ACCESS_FINE_LOCATION)
        }
        if (needed.isNotEmpty()) {
            runtimePermissionLauncher.launch(needed.toTypedArray())
        }
    }

    private fun requestConnectWithConsent(ephemeralPassword: String) {
        val prepareIntent = VpnService.prepare(this)
        if (prepareIntent != null) {
            pendingEphemeralPassword = ephemeralPassword
            vpnConsentLauncher.launch(prepareIntent)
        } else {
            launchTunnelService(ephemeralPassword)
        }
    }

    private fun launchTunnelService(ephemeralPassword: String) {
        val intent = Intent(this, SslVpnTunnelService::class.java).apply {
            action = SslVpnTunnelService.ACTION_CONNECT
            if (ephemeralPassword.isNotEmpty()) {
                putExtra(SslVpnTunnelService.EXTRA_EPHEMERAL_PASSWORD, ephemeralPassword)
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
    }

    private fun listInstalledLauncherApps(): List<Pair<String, String>> {
        val pm = packageManager
        val mainIntent = Intent(Intent.ACTION_MAIN, null).apply {
            addCategory(Intent.CATEGORY_LAUNCHER)
        }
        val resolved = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.queryIntentActivities(mainIntent, PackageManager.ResolveInfoFlags.of(0L))
        } else {
            @Suppress("DEPRECATION")
            pm.queryIntentActivities(mainIntent, 0)
        }

        val map = LinkedHashMap<String, String>()
        for (ri in resolved) {
            val pkg = ri.activityInfo?.packageName ?: continue
            if (pkg == packageName) continue
            if (map.containsKey(pkg)) continue
            val label = ri.loadLabel(pm)?.toString()?.trim().orEmpty().ifBlank { pkg }
            map[pkg] = label
        }

        return map.entries
            .map { it.value to it.key }
            .sortedBy { it.first.lowercase() }
    }

    inner class NativeVpnBridge {
        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getInstalledAppsJson(): String {
            return try {
                val arr = JSONArray()
                for ((label, pkg) in listInstalledLauncherApps()) {
                    arr.put(
                        JSONObject().apply {
                            put("label", label)
                            put("packageName", pkg)
                        }
                    )
                }
                arr.toString()
            } catch (_: Exception) {
                "[]"
            }
        }

        @JavascriptInterface
        fun saveExportFile(filename: String, content: String, mimeType: String): String {
            val safeName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "fortiquick.txt" }
            val cleanMime = mimeType.substringBefore(';').trim().ifBlank { "text/plain" }
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, cleanMime)
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return JSONObject().put("ok", false).put("error", "İndirilenler klasörü açılamadı.").toString()

                    contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(content.toByteArray(Charsets.UTF_8))
                        out.flush()
                    }
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    contentResolver.update(uri, values, null, null)

                    JSONObject()
                        .put("ok", true)
                        .put("location", "İndirilenler/$safeName")
                        .toString()
                } else {
                    val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
                    val file = File(dir, safeName)
                    file.writeText(content, Charsets.UTF_8)
                    JSONObject()
                        .put("ok", true)
                        .put("location", file.absolutePath)
                        .toString()
                }
            } catch (e: Exception) {
                JSONObject()
                    .put("ok", false)
                    .put("error", e.message ?: "Dosya kaydedilemedi.")
                    .toString()
            }
        }

        @JavascriptInterface
        fun syncActiveProfile(profileJson: String) {
            try {
                val obj = JSONObject(profileJson)
                val apps = mutableListOf<String>()
                val appsArr = obj.optJSONArray("autoTriggerApps")
                if (appsArr != null) {
                    for (i in 0 until appsArr.length()) {
                        val v = appsArr.optString(i).trim()
                        if (v.isNotEmpty()) apps.add(v)
                    }
                }
                val ssids = mutableListOf<String>()
                val ssidArr = obj.optJSONArray("bypassNetworks")
                if (ssidArr != null) {
                    for (i in 0 until ssidArr.length()) {
                        val v = ssidArr.optString(i).trim()
                        if (v.isNotEmpty()) ssids.add(v)
                    }
                }

                VpnConfigStore.saveActiveProfile(
                    applicationContext,
                    LocalVpnProfile(
                        id = obj.optString("id"),
                        name = obj.optString("name", "SSL VPN"),
                        host = obj.optString("host"),
                        port = obj.optInt("port", 443),
                        realm = obj.optString("realm"),
                        username = obj.optString("username"),
                        trustedCert = obj.optString("trustedCert"),
                        splitTunnel = obj.optBoolean("splitTunnel", true),
                        ignoreInvalidCert = obj.optBoolean("ignoreInvalidCert", true),
                        quickTileLabel = obj.optString("quickTileLabel", "SSL VPN"),
                        perAppMode = obj.optString("perAppMode", "off"),
                        autoTriggerApps = apps,
                        bypassNetworks = ssids
                    )
                )
                FortiQuickTileService.requestTileSync(applicationContext)
            } catch (_: Exception) {
            }
        }

        @JavascriptInterface
        fun saveEncryptedPassword(profileId: String, password: String) {
            VpnConfigStore.savePassword(applicationContext, profileId, password)
        }

        @JavascriptInterface
        fun hasEncryptedPassword(profileId: String): Boolean {
            return VpnConfigStore.hasSavedPassword(applicationContext, profileId)
        }

        @JavascriptInterface
        fun connectVpn(ephemeralPassword: String) {
            runOnUiThread {
                requestConnectWithConsent(ephemeralPassword)
            }
        }

        @JavascriptInterface
        fun disconnectVpn() {
            runOnUiThread {
                val intent = Intent(this@MainActivity, SslVpnTunnelService::class.java)
                    .setAction(SslVpnTunnelService.ACTION_DISCONNECT)
                startService(intent)
            }
        }

        @JavascriptInterface
        fun getTunnelStatusJson(): String {
            return JSONObject().apply {
                put("state", SslVpnTunnelService.currentState)
                put("detail", SslVpnTunnelService.statusDetail)
                put("ip", SslVpnTunnelService.assignedTunnelIp)
                put("profileId", SslVpnTunnelService.activeProfileId)
                put("logs", JSONArray(SslVpnTunnelService.diagnosticLogs.toList()))
            }.toString()
        }
    }
}
