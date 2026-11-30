import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:niyo_cms_mobile/tracking/gps_fix_point.dart';
import 'package:niyo_cms_mobile/tracking/gps_offline_queue.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Directory tempDir;
  late GpsOfflineQueue queue;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    tempDir = await Directory.systemTemp.createTemp('niyo_gps_queue_');
    queue = GpsOfflineQueue(maxPoints: 3, debugDirectory: tempDir);
  });

  tearDown(() async {
    if (await tempDir.exists()) {
      await tempDir.delete(recursive: true);
    }
  });

  GpsFixPoint fix(String at, double lat, double lng) => GpsFixPoint(
        lat: lat,
        lng: lng,
        recordedAt: at,
        locationSource: 'android_fgs',
      );

  test('enqueue dedupes and preserves original timestamps in FIFO order', () async {
    final a = fix('2026-01-01T10:00:00.000Z', 12.97, 77.59);
    final dup = fix('2026-01-01T10:00:00.000Z', 12.97, 77.59);
    final b = fix('2026-01-01T10:00:05.000Z', 12.98, 77.60);
    final c = fix('2026-01-01T10:00:10.000Z', 12.99, 77.61);

    await queue.enqueue(a);
    final dupResult = await queue.enqueue(dup);
    expect(dupResult.duplicate, isTrue);
    await queue.enqueue(b);
    await queue.enqueue(c);

    final snap = await queue.snapshot();
    expect(snap.map((p) => p.recordedAt).toList(), [
      '2026-01-01T10:00:00.000Z',
      '2026-01-01T10:00:05.000Z',
      '2026-01-01T10:00:10.000Z',
    ]);
  });

  test('cap drops oldest and reports droppedOldest', () async {
    await queue.enqueue(fix('2026-01-01T10:00:00.000Z', 1, 1));
    await queue.enqueue(fix('2026-01-01T10:00:01.000Z', 2, 2));
    await queue.enqueue(fix('2026-01-01T10:00:02.000Z', 3, 3));
    final overflow = await queue.enqueue(fix('2026-01-01T10:00:03.000Z', 4, 4));

    expect(overflow.droppedOldest, 1);
    expect(overflow.pending, 3);
    final snap = await queue.snapshot();
    expect(snap.first.recordedAt, '2026-01-01T10:00:01.000Z');
    expect(snap.last.recordedAt, '2026-01-01T10:00:03.000Z');
  });

  test('removeMatching keeps remaining sequence', () async {
    final a = fix('2026-01-01T10:00:00.000Z', 1, 2);
    final b = fix('2026-01-01T10:00:05.000Z', 3, 4);
    await queue.enqueue(a);
    await queue.enqueue(b);
    await queue.removeMatching(a);
    final snap = await queue.snapshot();
    expect(snap.length, 1);
    expect(snap.single.recordedAt, '2026-01-01T10:00:05.000Z');
  });

  test('rejects invalid coordinates', () {
    const bad =
        GpsFixPoint(lat: 999, lng: 0, recordedAt: '2026-01-01T00:00:00.000Z');
    expect(bad.isValid, isFalse);
  });
}
