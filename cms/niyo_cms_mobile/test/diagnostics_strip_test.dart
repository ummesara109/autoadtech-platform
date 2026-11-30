import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:niyo_cms_mobile/auth/auth_handoff_service.dart';
import 'package:niyo_cms_mobile/auth/tracking_credential_store.dart';
import 'package:niyo_cms_mobile/screens/home_shell.dart';
import 'package:niyo_cms_mobile/tracking/native_tracking_service.dart';

class _MemoryStore extends TrackingCredentialStore {
  @override
  Future<StoredTrackingCredential?> read() async => null;

  @override
  Future<void> write(StoredTrackingCredential credential) async {}

  @override
  Future<void> clearCredential() async {}

  @override
  Future<String> ensureDeviceId() async => 'diag-device';

  @override
  Future<String> newTrackingSessionId() async => 'diag-session';
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('CMS-first shell shows compact GPS chip', (tester) async {
    final auth = AuthHandoffService(store: _MemoryStore());
    final tracking = NativeTrackingService();
    addTearDown(auth.dispose);
    addTearDown(tracking.dispose);

    await tester.pumpWidget(
      MaterialApp(
        home: HomeShell(auth: auth, tracking: tracking),
      ),
    );
    await tester.pump();

    expect(
      find.textContaining('Tap for tracking'),
      findsOneWidget,
    );
    expect(find.text('Device test diagnostics'), findsNothing);

    await tester.tap(find.textContaining('Tap for tracking'));
    await tester.pump();
    expect(find.text('Enable Tracking'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
  });
}
