import 'package:flutter_test/flutter_test.dart';
import 'package:niyo_cms_mobile/app.dart';
import 'package:niyo_cms_mobile/tracking/tracking_status.dart';

void main() {
  testWidgets('NiyoAds shell loads with tracking strip', (tester) async {
    await tester.pumpWidget(const NiyoAdsApp());
    await tester.pump();

    expect(find.text('NiyoAds'), findsOneWidget);
    expect(find.textContaining('Start Tracking'), findsOneWidget);
  });

  test('tracking status labels', () {
    expect(TrackingStatus.active.label, 'Tracking Active');
    expect(TrackingStatus.networkUnavailable.label, 'Network Unavailable');
  });
}
