package com.niyoads.silentgps

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Independent foreground location service.
 * Continues after CMS WebView is minimised/closed and while the screen is locked
 * (subject to OEM battery restrictions). Posts real GPS only to Nest /api/location.
 */
class LocationForegroundService : Service() {
    companion object {
        const val ACTION_START = "com.niyoads.silentgps.START"
        const val ACTION_STOP = "com.niyoads.silentgps.STOP"
        private const val TAG = "NiyoAdsSilentGps"
        private const val CHANNEL_ID = "niyoads_silent_gps"
        private const val NOTIFICATION_ID = 41041
    }

    private lateinit var fused: FusedLocationProviderClient
    private var callback: LocationCallback? = null
    private var worker: HandlerThread? = null
    private var workerHandler: Handler? = null
    private var lastAcceptAt = 0L
    private var running = false
    private var flushing = false
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        worker = HandlerThread("niyoads-gps-post").also { it.start() }
        workerHandler = Handler(worker!!.looper)
        ensureChannel()
        registerNetworkFlush()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            // Notification "Stop tracking" — revoke credential then tear down.
            val token = SilentGpsPrefs.token(this)
            val apiBase = SilentGpsPrefs.apiBaseUrl(this)
            workerHandler?.post {
                if (token.isNotEmpty() && apiBase.isNotEmpty()) {
                    revokeTrackingCredential(apiBase, token)
                }
                Handler(Looper.getMainLooper()).post {
                    teardown(clearPrefs = true)
                    stopSelf()
                }
            } ?: run {
                teardown(clearPrefs = true)
                stopSelf()
            }
            return START_NOT_STICKY
        }
        if (!SilentGpsPrefs.isActive(this)) {
            stopSelf()
            return START_NOT_STICKY
        }

        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= 34) {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        startUpdates()
        workerHandler?.post { flushQueue() }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        unregisterNetworkFlush()
        teardown(clearPrefs = false)
        worker?.quitSafely()
        worker = null
        super.onDestroy()
    }

    private fun startUpdates() {
        if (running) return
        running = true
        val interval = SilentGpsPrefs.intervalMs(this).coerceAtLeast(5_000L)
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, interval)
            .setMinUpdateIntervalMillis(minOf(interval, 5_000L))
            .setMinUpdateDistanceMeters(0f)
            .build()

        callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                if (!SilentGpsPrefs.isActive(this@LocationForegroundService)) {
                    teardown(clearPrefs = false)
                    stopSelf()
                    return
                }
                val loc = result.lastLocation ?: return
                maybeAccept(loc)
            }
        }

        try {
            fused.requestLocationUpdates(request, callback!!, Looper.getMainLooper())
        } catch (se: SecurityException) {
            Log.w(TAG, "Location permission missing — stopping FGS", se)
            teardown(clearPrefs = true)
            stopSelf()
        }
    }

    private fun maybeAccept(loc: Location) {
        if (!isValidFix(loc)) return
        val now = System.currentTimeMillis()
        val interval = SilentGpsPrefs.intervalMs(this).coerceAtLeast(5_000L)
        if (now - lastAcceptAt < interval) return
        lastAcceptAt = now

        val token = SilentGpsPrefs.token(this)
        val apiBase = SilentGpsPrefs.apiBaseUrl(this)
        val deviceId = SilentGpsPrefs.deviceId(this)
        val sessionId = SilentGpsPrefs.trackingSessionId(this)
        if (token.isEmpty() || apiBase.isEmpty()) {
            teardown(clearPrefs = true)
            stopSelf()
            return
        }

        val body = buildBody(deviceId, sessionId, loc)
        workerHandler?.post {
            val ok = postJson(apiBase, token, body)
            if (ok) flushQueue()
            else {
                GpsOfflineQueue.enqueue(this, body)
                updateNotificationPending()
            }
        }
    }

    private fun isValidFix(loc: Location): Boolean {
        val lat = loc.latitude
        val lng = loc.longitude
        if (!lat.isFinite() || !lng.isFinite()) return false
        if (lat !in -90.0..90.0 || lng !in -180.0..180.0) return false
        if (loc.hasAccuracy() && loc.accuracy < 0f) return false
        return true
    }

    private fun buildBody(deviceId: String, sessionId: String, loc: Location): JSONObject {
        val body = JSONObject()
        body.put("lat", loc.latitude)
        body.put("lng", loc.longitude)
        if (loc.hasAccuracy()) body.put("accuracy", loc.accuracy.toDouble())
        if (loc.hasSpeed() && loc.speed >= 0f) {
            body.put("speedKmh", Math.round(loc.speed * 3.6f * 10f) / 10.0)
        }
        if (loc.hasBearing() && loc.bearing >= 0f) {
            body.put("headingDeg", Math.round(loc.bearing * 10f) / 10.0)
        }
        val iso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val t = if (loc.time > 0) loc.time else System.currentTimeMillis()
        body.put("recordedAt", iso.format(Date(t)))
        if (deviceId.isNotEmpty()) body.put("deviceId", deviceId)
        if (sessionId.isNotEmpty()) body.put("trackingSessionId", sessionId)
        body.put("locationSource", "android_fgs")
        return body
    }

    private fun flushQueue() {
        if (flushing) return
        flushing = true
        try {
            val token = SilentGpsPrefs.token(this)
            val apiBase = SilentGpsPrefs.apiBaseUrl(this)
            if (token.isEmpty() || apiBase.isEmpty()) return
            for (body in GpsOfflineQueue.snapshot(this)) {
                if (!SilentGpsPrefs.isActive(this)) break
                if (!postJson(apiBase, token, body)) break
                GpsOfflineQueue.removeMatching(this, body)
            }
            updateNotificationPending()
        } finally {
            flushing = false
        }
    }

    private fun revokeTrackingCredential(apiBase: String, trackingToken: String) {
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
                Log.w(TAG, "revoke from notification HTTP $code")
            }
        } catch (e: Exception) {
            Log.w(TAG, "revoke from notification: ${e.message}")
        } finally {
            conn?.disconnect()
        }
    }

    private fun postJson(apiBase: String, token: String, body: JSONObject): Boolean {
        var conn: HttpURLConnection? = null
        return try {
            val base = apiBase.trimEnd('/')
            conn = (URL("$base/api/location").openConnection() as HttpURLConnection).apply {
                connectTimeout = 12_000
                readTimeout = 12_000
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $token")
            }
            val bytes = body.toString().toByteArray(Charsets.UTF_8)
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.outputStream.use { it.write(bytes) }
            val code = conn.responseCode
            when {
                code == 401 || code == 403 -> {
                    Log.w(TAG, "Session rejected ($code) — stopping GPS")
                    Handler(Looper.getMainLooper()).post {
                        teardown(clearPrefs = true)
                        stopSelf()
                    }
                    false
                }
                code !in 200..299 -> {
                    Log.w(TAG, "Location POST failed HTTP $code")
                    false
                }
                else -> true
            }
        } catch (e: Exception) {
            Log.w(TAG, "Location POST error: ${e.message}")
            false
        } finally {
            conn?.disconnect()
        }
    }

    private fun teardown(clearPrefs: Boolean) {
        running = false
        callback?.let {
            try {
                fused.removeLocationUpdates(it)
            } catch (_: Exception) {
            }
            callback = null
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        if (clearPrefs) {
            SilentGpsPrefs.clear(this)
            GpsOfflineQueue.clear(this)
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Vehicle location",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Shares this vehicle's location with Admin until you stop tracking"
            setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }

    private fun updateNotificationPending() {
        try {
            getSystemService(NotificationManager::class.java)
                ?.notify(NOTIFICATION_ID, buildNotification())
        } catch (_: Exception) {
        }
    }

    private fun buildNotification(): Notification {
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val contentPi = launch?.let {
            PendingIntent.getActivity(
                this,
                0,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
        val stopIntent = Intent(this, LocationForegroundService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPi = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val pending = GpsOfflineQueue.size(this)
        val text = if (pending > 0) {
            "Your vehicle's location is being shared with the Admin system · $pending buffered offline"
        } else {
            "Your vehicle's location is being shared with the Admin system."
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Auto Advertising – Location Tracking")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(contentPi)
            .addAction(0, "Stop tracking", stopPi)
            .build()
    }

    private fun registerNetworkFlush() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        networkCallback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                workerHandler?.post { flushQueue() }
            }
        }
        try {
            cm.registerNetworkCallback(request, networkCallback!!)
        } catch (e: Exception) {
            Log.w(TAG, "network callback register failed: ${e.message}")
        }
    }

    private fun unregisterNetworkFlush() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        networkCallback?.let {
            try {
                cm.unregisterNetworkCallback(it)
            } catch (_: Exception) {
            }
        }
        networkCallback = null
    }
}
