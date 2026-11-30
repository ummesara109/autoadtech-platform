package com.niyoads.silentgps

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

/**
 * After reboot / package replace, restart FGS only if a prior authenticated
 * tracking session was persisted (logout clears prefs).
 */
class SilentGpsBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (
            action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) return
        if (!SilentGpsPrefs.isActive(context)) return
        if (SilentGpsPrefs.token(context).isEmpty() || SilentGpsPrefs.apiBaseUrl(context).isEmpty()) {
            SilentGpsPrefs.clear(context)
            return
        }
        val svc = Intent(context, LocationForegroundService::class.java).apply {
            this.action = LocationForegroundService.ACTION_START
        }
        ContextCompat.startForegroundService(context, svc)
    }
}
