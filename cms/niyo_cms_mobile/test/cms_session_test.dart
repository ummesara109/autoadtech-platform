import 'package:flutter_test/flutter_test.dart';
import 'package:niyo_cms_mobile/auth/cms_session.dart';

void main() {
  test('parses CMS session JSON from localStorage', () {
    const raw = '''
{
  "accessToken": "otp.token.example",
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
''';
    final session = CmsSession.tryParse(raw);
    expect(session, isNotNull);
    expect(session!.canMintTracking, isTrue);
    expect(session.autoNumber, 'KA01AB1234');
    expect(session.vehicleId, 'veh-1');
    expect(session.accessToken, 'otp.token.example');
  });

  test('unwraps JS double-encoded string', () {
    const inner =
        '{"accessToken":"abc","operator":{"id":"1","displayName":"D","roleCode":"O","vehicleId":"v","autoNumber":"KA01AB0001"},"screen":{"id":"s"},"screens":[]}';
    final encoded = '"${inner.replaceAll(r'\', r'\\').replaceAll('"', r'\"')}"';
    final session = CmsSession.tryParse(encoded);
    expect(session?.accessToken, 'abc');
    expect(session?.autoNumber, 'KA01AB0001');
  });

  test('rejects empty / null session', () {
    expect(CmsSession.tryParse(null), isNull);
    expect(CmsSession.tryParse('null'), isNull);
    expect(CmsSession.tryParse(''), isNull);
  });

  test('cannot mint without bearer', () {
    final session = CmsSession.tryParse('''
{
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
    expect(session?.canMintTracking, isFalse);
  });
}
