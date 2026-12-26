package com.fortiquick.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class LocalVpnProfile(
    val id: String,
    val name: String,
    val host: String,
    val port: Int,
    val realm: String,
    val username: String,
    val trustedCert: String,
    val splitTunnel: Boolean,
    val ignoreInvalidCert: Boolean,
    val quickTileLabel: String,
    val perAppMode: String,
    val autoTriggerApps: List<String>,
    val bypassNetworks: List<String>
)

/**
 * On-device encrypted credential & active profile storage backed by Android Keystore (AES-256-GCM).
 * Passwords never leave the user's phone or tablet.
 */
object VpnConfigStore {
    private const val PREFS_NAME = "fortiquick_standalone_prefs"
    private const val KEY_ACTIVE_PROFILE = "active_profile_json"
    private const val KEY_PASS_PREFIX = "enc_pass_"
    private const val KEYSTORE_ALIAS = "fortiquick_aes_gcm_key"

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = keyStore.getKey(KEYSTORE_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    fun savePassword(ctx: Context, profileId: String, password: String) {
        if (profileId.isBlank()) return
        val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (password.isEmpty()) {
            prefs.edit().remove("$KEY_PASS_PREFIX$profileId").apply()
            return
        }
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
            val iv = cipher.iv
            val encrypted = cipher.doFinal(password.toByteArray(Charsets.UTF_8))
            val combined = ByteArray(1 + iv.size + encrypted.size)
            combined[0] = iv.size.toByte()
            System.arraycopy(iv, 0, combined, 1, iv.size)
            System.arraycopy(encrypted, 0, combined, 1 + iv.size, encrypted.size)
            val encoded = Base64.encodeToString(combined, Base64.NO_WRAP)
            prefs.edit().putString("$KEY_PASS_PREFIX$profileId", encoded).apply()
        } catch (_: Exception) {
            // Keystore unavailable on unsupported device
        }
    }

    fun loadPassword(ctx: Context, profileId: String): String {
        if (profileId.isBlank()) return ""
        val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val encoded = prefs.getString("$KEY_PASS_PREFIX$profileId", null) ?: return ""
        return try {
            val combined = Base64.decode(encoded, Base64.NO_WRAP)
            val ivLen = combined[0].toInt() and 0xFF
            val iv = combined.copyOfRange(1, 1 + ivLen)
            val ciphertext = combined.copyOfRange(1 + ivLen, combined.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(ciphertext), Charsets.UTF_8)
        } catch (_: Exception) {
            ""
        }
    }

    fun hasSavedPassword(ctx: Context, profileId: String): Boolean {
        val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return !prefs.getString("$KEY_PASS_PREFIX$profileId", null).isNullOrEmpty()
    }

    fun saveActiveProfile(ctx: Context, profile: LocalVpnProfile) {
        val json = JSONObject().apply {
            put("id", profile.id)
            put("name", profile.name.take(80))
            put("host", profile.host.take(253))
            put("port", profile.port.coerceIn(1, 65535))
            put("realm", profile.realm.take(100))
            put("username", profile.username.take(120))
            put("trustedCert", profile.trustedCert.take(128))
            put("splitTunnel", profile.splitTunnel)
            put("ignoreInvalidCert", profile.ignoreInvalidCert)
            put("quickTileLabel", profile.quickTileLabel.take(24))
            put("perAppMode", profile.perAppMode)
            put("autoTriggerApps", JSONArray(profile.autoTriggerApps.take(10)))
            put("bypassNetworks", JSONArray(profile.bypassNetworks.take(10)))
        }
        ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_ACTIVE_PROFILE, json.toString())
            .apply()
    }

    fun loadActiveProfile(ctx: Context): LocalVpnProfile? {
        val raw = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_ACTIVE_PROFILE, null) ?: return null
        return try {
            val obj = JSONObject(raw)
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
            LocalVpnProfile(
                id = obj.optString("id"),
                name = obj.optString("name", "SSL VPN"),
                host = obj.optString("host"),
                port = obj.optInt("port", 443),
                realm = obj.optString("realm"),
                username = obj.optString("username"),
                trustedCert = obj.optString("trustedCert"),
                splitTunnel = obj.optBoolean("splitTunnel", true),
                ignoreInvalidCert = obj.optBoolean("ignoreInvalidCert", false),
                quickTileLabel = obj.optString("quickTileLabel", "SSL VPN"),
                perAppMode = obj.optString("perAppMode", "off"),
                autoTriggerApps = apps,
                bypassNetworks = ssids
            )
        } catch (_: Exception) {
            null
        }
    }
}
