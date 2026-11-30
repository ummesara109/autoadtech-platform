package com.niyoads.silentgps

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Durable on-device GPS buffer. Never invents coordinates. */
internal object GpsOfflineQueue {
    private const val TAG = "NiyoAdsSilentGps"
    private const val FILE = "niyoads_gps_offline_queue.json"
    private const val MAX_POINTS = 2_000

    @Synchronized
    fun enqueue(ctx: Context, fix: JSONObject) {
        try {
            var arr = read(ctx)
            val key = dedupeKey(fix)
            for (i in 0 until arr.length()) {
                if (key == dedupeKey(arr.getJSONObject(i))) return
            }
            arr.put(fix)
            while (arr.length() > MAX_POINTS) {
                val next = JSONArray()
                for (i in 1 until arr.length()) next.put(arr.get(i))
                arr = next
            }
            write(ctx, arr)
        } catch (e: Exception) {
            Log.w(TAG, "offline enqueue failed: ${e.message}")
        }
    }

    @Synchronized
    fun snapshot(ctx: Context): List<JSONObject> {
        val out = ArrayList<JSONObject>()
        try {
            val arr = read(ctx)
            for (i in 0 until arr.length()) out.add(arr.getJSONObject(i))
        } catch (e: Exception) {
            Log.w(TAG, "offline snapshot failed: ${e.message}")
        }
        return out
    }

    @Synchronized
    fun removeMatching(ctx: Context, sent: JSONObject) {
        try {
            val key = dedupeKey(sent)
            val arr = read(ctx)
            val next = JSONArray()
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                if (key != dedupeKey(o)) next.put(o)
            }
            write(ctx, next)
        } catch (e: Exception) {
            Log.w(TAG, "offline remove failed: ${e.message}")
        }
    }

    @Synchronized
    fun size(ctx: Context): Int = try {
        read(ctx).length()
    } catch (_: Exception) {
        0
    }

    @Synchronized
    fun clear(ctx: Context) = write(ctx, JSONArray())

    private fun dedupeKey(o: JSONObject): String =
        "${o.optString("recordedAt")}|${o.optDouble("lat")}|${o.optDouble("lng")}"

    private fun file(ctx: Context) = File(ctx.applicationContext.filesDir, FILE)

    private fun read(ctx: Context): JSONArray {
        val f = file(ctx)
        if (!f.exists() || f.length() == 0L) return JSONArray()
        val raw = f.readText(Charsets.UTF_8).trim()
        if (raw.isEmpty()) return JSONArray()
        return JSONArray(raw)
    }

    private fun write(ctx: Context, arr: JSONArray) {
        try {
            file(ctx).writeText(arr.toString(), Charsets.UTF_8)
        } catch (e: Exception) {
            Log.w(TAG, "offline write failed: ${e.message}")
        }
    }
}
