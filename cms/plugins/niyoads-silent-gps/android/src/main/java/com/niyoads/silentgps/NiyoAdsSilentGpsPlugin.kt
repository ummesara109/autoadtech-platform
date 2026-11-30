package com.niyoads.silentgps

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Capacitor bridge: mint opaque device tracking credential after OTP + consent,
 * store only in EncryptedSharedPreferences, start FGS. Tracking continues after
 * CMS logout. Explicit stop() revokes credential + stops FGS.
 * Tracking secret is never returned to the WebView.
 */
@CapacitorPlugin(
    name = "NiyoAdsSilentGps",
    permissions = [
        Permission(
            alias = "location",
            strings = [
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION
            ]
        ),
        Permission(
            alias = "background",
            strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]
        ),
        Permission(
            alias = "notifications",
            strings = [Manifest.permission.POST_NOTIFICATIONS]
        )
    ]
)
class NiyoAdsSilentGpsPlugin : Plugin() {

    companion object {
        private const val TAG = "NiyoAdsSilentGps"
    }

    private val io = Executors.newSingleThreadExecutor()

    private data class PendingStart(
        val otpToken: String,
        val apiBaseUrl: String,
        val intervalMs: Long,
        val deviceId: String,
        val sessionId: String
    )

    @Volatile
    private var pending: PendingStart? = null

    @PluginMethod
    fun start(call: PluginCall) {
        // OTP Bearer used once to mint tracking credential — not persisted.
        val otpToken = call.getString("accessToken")?.trim().orEmpty()
        val apiBaseUrl = call.getString("apiBaseUrl")?.trim().orEmpty()
        if (otpToken.isEmpty()) {
            call.reject("accessToken required")
            return
        }
        if (apiBaseUrl.isEmpty()) {
            call.reject("apiBaseUrl required (absolute Nest origin)")
            return
        }

        val intervalMs = (call.getInt("intervalMs") ?: 15_000).toLong().coerceAtLeast(5_000L)
        val deviceId = call.getString("deviceId").orEmpty().ifBlank {
            UUID.randomUUID().toString()
        }
        var sessionId = call.getString("trackingSessionId").orEmpty()
        if (sessionId.isBlank()) sessionId = UUID.randomUUID().toString()

        pending = PendingStart(otpToken, apiBaseUrl, intervalMs, deviceId, sessionId)

        if (!hasLocationPermission()) {
            requestPermissionForAlias("location", call, "onLocationPerm")
            return
        }
        maybeRequestBackgroundThenContinue(call)
    }

    @PermissionCallback
    private fun onLocationPerm(call: PluginCall) {
        if (!hasLocationPermission()) {
            pending = null
            SilentGpsPrefs.clear(context)
            call.reject("Location permission denied")
            return
        }
        maybeRequestBackgroundThenContinue(call)
    }

    @PermissionCallback
    private fun onBackgroundPerm(call: PluginCall) {
        maybeRequestNotificationsThenStart(call)
    }

    @PermissionCallback
    private fun onNotifPerm(call: PluginCall) {
        mintAndStart(call)
    }

    private fun maybeRequestBackgroundThenContinue(call: PluginCall) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_BACKGROUND_LOCATION
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissionForAlias("background", call, "onBackgroundPerm")
            return
        }
        maybeRequestNotificationsThenStart(call)
    }

    private fun maybeRequestNotificationsThenStart(call: PluginCall) {
        if (
            Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "onNotifPerm")
            return
        }
        mintAndStart(call)
    }

    private fun mintAndStart(call: PluginCall) {
        val p = pending
        if (p == null) {
            call.reject("Missing start context")
            return
        }
        io.execute {
            try {
                val minted = mintTrackingCredential(p.apiBaseUrl, p.otpToken, p.deviceId)
                if (minted == null) {
                    bridge.activity.runOnUiThread {
                        pending = null
                        call.reject("Failed to mint device tracking credential")
                    }
                    return@execute
                }
                SilentGpsPrefs.save(
                    context,
                    minted.token,
                    p.apiBaseUrl,
                    p.intervalMs,
                    p.deviceId,
                    p.sessionId,
                    minted.expiresAt
                )
                pending = null
                bridge.activity.runOnUiThread {
                    startServiceAndResolve(call)
                }
            } catch (e: Exception) {
                Log.w(TAG, "mint failed: ${e.message}")
                bridge.activity.runOnUiThread {
                    pending = null
                    call.reject("Tracking credential mint failed")
                }
            }
        }
    }

    private data class Minted(val token: String, val expiresAt: String?)

    private fun mintTrackingCredential(
        apiBase: String,
        otpToken: String,
        deviceId: String
    ): Minted? {
        var conn: HttpURLConnection? = null
        return try {
            val base = apiBase.trimEnd('/')
            conn = (URL("$base/api/location/tracking-credential").openConnection() as HttpURLConnection).apply {
                connectTimeout = 15_000
                readTimeout = 15_000
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $otpToken")
            }
            val body = JSONObject().put("deviceId", deviceId).toString().toByteArray(Charsets.UTF_8)
            conn.setFixedLengthStreamingMode(body.size)
            conn.outputStream.use { it.write(body) }
            val code = conn.responseCode
            if (code !in 200..299) {
                Log.w(TAG, "mint HTTP $code")
                return null
            }
            val text = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(text)
            val token = json.optString("trackingToken", "")
            if (token.isBlank() || !token.startsWith("trk.")) {
                Log.w(TAG, "mint response missing trackingToken")
                return null
            }
            val expires = if (json.has("expiresAt") && !json.isNull("expiresAt")) {
                json.optString("expiresAt")
            } else {
                null
            }
            Minted(token, expires)
        } catch (e: Exception) {
            Log.w(TAG, "mint error: ${e.message}")
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun startServiceAndResolve(call: PluginCall) {
        val svc = Intent(context, LocationForegroundService::class.java).apply {
            action = LocationForegroundService.ACTION_START
        }
        ContextCompat.startForegroundService(context, svc)
        val ret = JSObject()
        ret.put("started", true)
        ret.put("platform", "android")
        ret.put("trackingSessionId", SilentGpsPrefs.trackingSessionId(context))
        // Do not expose trackingToken to WebView.
        call.resolve(ret)
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        val token = SilentGpsPrefs.token(context)
        val apiBase = SilentGpsPrefs.apiBaseUrl(context)
        io.execute {
            if (token.isNotEmpty() && apiBase.isNotEmpty()) {
                revokeCredential(apiBase, token)
            }
            bridge.activity.runOnUiThread {
                SilentGpsPrefs.clear(context)
                val svc = Intent(context, LocationForegroundService::class.java).apply {
                    action = LocationForegroundService.ACTION_STOP
                }
                try {
                    context.startService(svc)
                } catch (_: Exception) {
                }
                try {
                    context.stopService(svc)
                } catch (_: Exception) {
                }
                val ret = JSObject()
                ret.put("stopped", true)
                ret.put("revoked", token.isNotEmpty())
                call.resolve(ret)
            }
        }
    }

    private fun revokeCredential(apiBase: String, trackingToken: String) {
        var conn: HttpURLConnection? = null
        try {
            val base = apiBase.trimEnd('/')
            conn = (URL("$base/api/location/tracking-credential/revoke").openConnection() as HttpURLConnection).apply {
                connectTimeout = 12_000
                readTimeout = 12_000
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $trackingToken")
            }
            val bytes = "{}".toByteArray(Charsets.UTF_8)
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.outputStream.use { it.write(bytes) }
            val code = conn.responseCode
            if (code !in 200..299) {
                Log.w(TAG, "revoke HTTP $code")
            }
        } catch (e: Exception) {
            Log.w(TAG, "revoke error: ${e.message}")
        } finally {
            conn?.disconnect()
        }
    }

    @PluginMethod
    fun isRunning(call: PluginCall) {
        val ret = JSObject()
        ret.put("running", SilentGpsPrefs.isActive(context))
        ret.put("trackingSessionId", SilentGpsPrefs.trackingSessionId(context))
        ret.put("offlineQueued", GpsOfflineQueue.size(context))
        call.resolve(ret)
    }

    private fun hasLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
    }
}
