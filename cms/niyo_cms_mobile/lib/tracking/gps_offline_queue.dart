import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'gps_fix_point.dart';

class GpsEnqueueResult {
  const GpsEnqueueResult({
    required this.enqueued,
    required this.duplicate,
    required this.droppedOldest,
    required this.pending,
  });

  final bool enqueued;
  final bool duplicate;
  final int droppedOldest;
  final int pending;
}

/// Durable on-device GPS buffer (app-private file).
///
/// - Continues accepting fixes while offline
/// - Preserves original `recordedAt`
/// - FIFO order
/// - Dedupe by recordedAt+lat+lng
/// - Never invents coordinates
/// - When over [maxPoints], drops oldest and reports how many were dropped
class GpsOfflineQueue {
  GpsOfflineQueue({
    this.maxPoints = 2000,
    this.debugDirectory,
  });

  static const prefsKey = 'niyoads.gps.offline.v1';
  static const fileName = 'niyoads_gps_offline_v1.jsonl';

  final int maxPoints;

  /// Test-only directory override (avoids path_provider in unit tests).
  final Directory? debugDirectory;
  var _migrated = false;

  Future<File> _file() async {
    final dir = debugDirectory ?? await getApplicationSupportDirectory();
    return File('${dir.path}/$fileName');
  }

  Future<void> _migrateFromPrefsIfNeeded() async {
    if (_migrated) return;
    _migrated = true;
    final file = await _file();
    if (await file.exists() && (await file.length()) > 0) return;

    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getStringList(prefsKey);
    if (raw == null || raw.isEmpty) return;

    final sink = file.openWrite(mode: FileMode.writeOnly);
    try {
      for (final row in raw) {
        final point = GpsFixPoint.tryDecode(row);
        if (point != null) {
          sink.writeln(jsonEncode(point.toJson()));
        }
      }
    } finally {
      await sink.close();
    }
    await prefs.remove(prefsKey);
  }

  Future<List<GpsFixPoint>> snapshot() async {
    await _migrateFromPrefsIfNeeded();
    final file = await _file();
    if (!await file.exists()) return const [];

    final lines = await file.readAsLines();
    final out = <GpsFixPoint>[];
    for (final line in lines) {
      final trimmed = line.trim();
      if (trimmed.isEmpty) continue;
      final point = GpsFixPoint.tryDecode(trimmed);
      if (point != null) out.add(point);
    }
    return out;
  }

  Future<int> pendingCount() async => (await snapshot()).length;

  Future<GpsEnqueueResult> enqueue(GpsFixPoint point) async {
    if (!point.isValid) {
      return const GpsEnqueueResult(
        enqueued: false,
        duplicate: false,
        droppedOldest: 0,
        pending: 0,
      );
    }

    final current = await snapshot();
    if (current.any((p) => p.dedupeKey == point.dedupeKey)) {
      return GpsEnqueueResult(
        enqueued: false,
        duplicate: true,
        droppedOldest: 0,
        pending: current.length,
      );
    }

    final next = List<GpsFixPoint>.from(current)..add(point);
    var dropped = 0;
    while (next.length > maxPoints) {
      next.removeAt(0);
      dropped++;
    }
    await _rewrite(next);
    return GpsEnqueueResult(
      enqueued: true,
      duplicate: false,
      droppedOldest: dropped,
      pending: next.length,
    );
  }

  Future<void> removeMatching(GpsFixPoint point) async {
    final current = await snapshot();
    final next =
        current.where((p) => p.dedupeKey != point.dedupeKey).toList(growable: false);
    await _rewrite(next);
  }

  /// Remove a prefix of successfully uploaded points (same identity order).
  Future<void> removeUploadedPrefix(List<GpsFixPoint> uploaded) async {
    if (uploaded.isEmpty) return;
    final keys = uploaded.map((p) => p.dedupeKey).toSet();
    final current = await snapshot();
    final next = current.where((p) => !keys.contains(p.dedupeKey)).toList();
    await _rewrite(next);
  }

  Future<void> clear() async {
    final file = await _file();
    if (await file.exists()) {
      await file.delete();
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(prefsKey);
  }

  Future<void> replaceAll(List<GpsFixPoint> points) async {
    await _rewrite(points.where((p) => p.isValid).toList());
  }

  Future<void> _rewrite(List<GpsFixPoint> points) async {
    final file = await _file();
    await file.parent.create(recursive: true);
    if (points.isEmpty) {
      if (await file.exists()) await file.delete();
      return;
    }
    final tmp = File('${file.path}.tmp');
    final sink = tmp.openWrite(mode: FileMode.writeOnly);
    try {
      for (final point in points) {
        sink.writeln(jsonEncode(point.toJson()));
      }
    } finally {
      await sink.close();
    }
    if (await file.exists()) {
      await file.delete();
    }
    await tmp.rename(file.path);
  }
}
