package com.fortiquick.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Bundle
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
                    if (uri.scheme == "https" && !host.endsWith(".run.app") && !host.contains("google.com") && !host.contains("firebaseapp.com")) {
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

    private fun findOpenConnectPackage(): String? {
        val candidates = listOf("net.openconnect_vpn.android", "app.openconnect")
        for (pkg in candidates) {
            if (packageManager.getLaunchIntentForPackage(pkg) != null) {
                return pkg
            }
        }
        return null
    }

    inner class NativeVpnBridge {
        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun isOpenConnectInstalled(): Boolean = findOpenConnectPackage() != null

        @JavascriptInterface
        fun setEngineMode(mode: String) {
            val safeMode = if (mode == FortiQuickTileService.ENGINE_OPENCONNECT) {
                FortiQuickTileService.ENGINE_OPENCONNECT
            } else {
                FortiQuickTileService.ENGINE_BUILTIN
            }
            getSharedPreferences("fortiquick_standalone_prefs", Context.MODE_PRIVATE)
                .edit()
                .putString(FortiQuickTileService.PREF_ENGINE, safeMode)
                .apply()
            FortiQuickTileService.requestTileSync(applicationContext)
        }

        @JavascriptInterface
        fun launchOpenConnect() {
            runOnUiThread {
                val pkg = findOpenConnectPackage()
                val intent = if (pkg != null) {
                    packageManager.getLaunchIntentForPackage(pkg)
                } else {
                    Intent(
                        Intent.ACTION_VIEW,
                        Uri.parse("https://f-droid.org/packages/net.openconnect_vpn.android/")
                    )
                }
                if (intent != null) {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                }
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
                put("openConnectInstalled", findOpenConnectPackage() != null)
                put("logs", JSONArray(SslVpnTunnelService.diagnosticLogs.toList()))
            }.toString()
        }
    }
}
