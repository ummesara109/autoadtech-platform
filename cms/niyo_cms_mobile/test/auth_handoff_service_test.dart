import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:niyo_cms_mobile/auth/auth_handoff_service.dart';
import 'package:niyo_cms_mobile/auth/cms_session.dart';
import 'package:niyo_cms_mobile/auth/tracking_api_client.dart';
import 'package:niyo_cms_mobile/auth/tracking_credential_store.dart';
import 'package:niyo_cms_mobile/screens/home_shell.dart';

class _MemoryStore extends TrackingCredentialStore {
  StoredTrackingCredential? _value;
  String deviceId = 'device-test-1';

  @override
  Future<StoredTrackingCredential?> read() async => _value;

  @override
  Future<void> write(StoredTrackingCredential credential) async {
    _value = credential;
  }

  @override
  Future<void> clearCredential() async {
    _value = null;
  }

  @override
  Future<String> ensureDeviceId() async => deviceId;

  @override
  Future<String> newTrackingSessionId() async => 'session-test-1';
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('enableVehicleTracking mints and stores trk token', () async {
    final store = _MemoryStore();
    final client = TrackingApiClient(
      apiBaseUrl: 'http://127.0.0.1:4100',
      httpClient: MockClient((request) async {
        expect(request.url.path, '/api/location/tracking-credential');
        expect(request.headers['Authorization'], 'Bearer otp.secret');
        return http.Response(
          jsonEncode({
            'trackingToken': 'trk.testtokenvalue',
            'expiresAt': '2099-01-01T00:00:00.000Z',
            'vehicleId': 'veh-1',
            'autoNumber': 'KA01AB1234',
            'deviceId': 'device-test-1',
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }),
    );

    final auth = AuthHandoffService(store: store, api: client);
    auth.cmsSession = CmsSession.tryParse('''
{
  "accessToken": "otp.secret",
  "operator": {
    "id": "op-1",
    "displayName": "Driver",
    "roleCode": "OPERATOR",
    "vehicleId": "veh-1",
    "autoNumber": "KA01AB1234"
  },
  "screen": { "id": "scr-1" },
  "screens": []
}
''');

    final ok = await auth.enableVehicleTracking();
    expect(ok, isTrue);
    expect(auth.hasTrackingCredential, isTrue);
    expect(auth.credential!.trackingToken, 'trk.testtokenvalue');
    expect(auth.credential!.autoNumber, 'KA01AB1234');
    expect(auth.phase, AuthHandoffPhase.credentialReady);

    // Simulate CMS logout — credential must remain.
    auth.cmsSession = null;
    expect(auth.hasTrackingCredential, isTrue);
  });

  test('stopVehicleTracking revokes and clears', () async {
    var revoked = false;
    final store = _MemoryStore();
    await store.write(
      const StoredTrackingCredential(
        trackingToken: 'trk.to-revoke',
        expiresAt: '2099-01-01T00:00:00.000Z',
        vehicleId: 'veh-1',
        autoNumber: 'KA01AB1234',
        deviceId: 'device-test-1',
        trackingSessionId: 'session-test-1',
        apiBaseUrl: 'http://127.0.0.1:4100',
      ),
    );

    final client = TrackingApiClient(
      apiBaseUrl: 'http://127.0.0.1:4100',
      httpClient: MockClient((request) async {
        expect(request.url.path, '/api/location/tracking-credential/revoke');
        revoked = true;
        return http.Response('{"revoked":true}', 200);
      }),
    );

    final auth = AuthHandoffService(store: store, api: client);
    auth.credential = await store.read();
    auth.phase = AuthHandoffPhase.credentialReady;

    final ok = await auth.stopVehicleTracking();
    expect(ok, isTrue);
    expect(revoked, isTrue);
    expect(auth.hasTrackingCredential, isFalse);
  });

  testWidgets('home shell shows enable tracking affordance', (tester) async {
    final auth = AuthHandoffService(store: _MemoryStore());
    addTearDown(auth.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: HomeShell(auth: auth),
      ),
    );
    await tester.pump();
    expect(find.textContaining('Start Tracking'), findsOneWidget);
    expect(find.text('Stop Vehicle Tracking'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
