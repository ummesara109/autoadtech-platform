package com.niyoads.silentgps

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.util.UUID

/**
 * Persists independent device tracking credential for FGS after CMS logout.
 * Tracking token only — never OTP Bearer, never Supabase service-role.
 * EncryptedSharedPreferences; never URLs / WebView / application logs.
 */
internal object SilentGpsPrefs {
    private const val NAME = "niyoads_silent_gps_secure"
    private const val KEY_ACTIVE = "tracking_active"
    private const val KEY_TOKEN = "tracking_token"
    private const val KEY_API = "api_base_url"
    private const val KEY_INTERVAL = "interval_ms"
    private const val KEY_DEVICE = "device_id"
    private const val KEY_SESSION = "tracking_session_id"
    private const val KEY_EXPIRES = "tracking_expires_at"

    private fun prefs(ctx: Context): SharedPreferences {
        return try {
            val masterKey = MasterKey.Builder(ctx.applicationContext)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                ctx.applicationContext,
                NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (_: Exception) {
            ctx.applicationContext.getSharedPreferences(NAME + "_fallback", Context.MODE_PRIVATE)
        }
    }

    fun save(
        ctx: Context,
        trackingToken: String,
        apiBaseUrl: String,
        intervalMs: Long,
        deviceId: String?,
        trackingSessionId: String?,
        expiresAt: String? = null
    ) {
        val session = trackingSessionId?.trim().orEmpty().ifEmpty { UUID.randomUUID().toString() }
        prefs(ctx).edit()
            .putBoolean(KEY_ACTIVE, true)
            .putString(KEY_TOKEN, trackingToken)
            .putString(KEY_API, apiBaseUrl)
            .putLong(KEY_INTERVAL, intervalMs)
            .putString(KEY_DEVICE, deviceId.orEmpty())
            .putString(KEY_SESSION, session)
            .putString(KEY_EXPIRES, expiresAt.orEmpty())
            .apply()
    }

    fun clear(ctx: Context) {
        prefs(ctx).edit().clear().apply()
    }

    fun isActive(ctx: Context): Boolean = prefs(ctx).getBoolean(KEY_ACTIVE, false)

    fun token(ctx: Context): String = prefs(ctx).getString(KEY_TOKEN, "") ?: ""

    fun apiBaseUrl(ctx: Context): String = prefs(ctx).getString(KEY_API, "") ?: ""

    fun intervalMs(ctx: Context): Long = prefs(ctx).getLong(KEY_INTERVAL, 15_000L)

    fun deviceId(ctx: Context): String = prefs(ctx).getString(KEY_DEVICE, "") ?: ""

    fun trackingSessionId(ctx: Context): String = prefs(ctx).getString(KEY_SESSION, "") ?: ""

    fun expiresAt(ctx: Context): String = prefs(ctx).getString(KEY_EXPIRES, "") ?: ""
}
