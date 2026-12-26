package com.fortiquick.android

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView

    companion object {
        const val PREFS_NAME = "fortiquick_prefs"
        const val KEY_TILE_LABEL = "tile_label"
        const val KEY_BYPASS_SSIDS = "bypass_ssids"
        const val KEY_TRIGGER_APPS = "trigger_apps"
        private const val APP_URL =
            "https://ais-pre-tf7ro5uakopcxejc4rpofm-1048883005146.europe-west2.run.app"
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            addJavascriptInterface(NativeSyncBridge(applicationContext), "FortiQuickAndroid")
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    return handleExternalUri(uri)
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

    private fun handleExternalUri(uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme == "intent") {
            return try {
                val parsed = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
                parsed.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                startActivity(parsed)
                true
            } catch (_: Exception) {
                openFortiClientOrStore()
                true
            }
        }
        val host = uri.host?.lowercase() ?: ""
        if (scheme == "https" && !host.endsWith(".run.app") && !host.contains("google.com") && !host.contains("firebaseapp.com")) {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
            return true
        }
        return false
    }

    private fun openFortiClientOrStore() {
        val launch = packageManager.getLaunchIntentForPackage("com.fortinet.forticlient_fa")
        if (launch != null) {
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(launch)
        } else {
            val storeIntent = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://play.google.com/store/apps/details?id=com.fortinet.forticlient_fa")
            )
            startActivity(storeIntent)
        }
    }

    class NativeSyncBridge(private val ctx: Context) {
        @JavascriptInterface
        fun syncQuickTileConfig(label: String, bypassSsidsCsv: String, triggerAppsCsv: String) {
            val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .putString(KEY_TILE_LABEL, label.take(24))
                .putString(KEY_BYPASS_SSIDS, bypassSsidsCsv.take(640))
                .putString(KEY_TRIGGER_APPS, triggerAppsCsv.take(1200))
                .apply()
        }
    }
}
