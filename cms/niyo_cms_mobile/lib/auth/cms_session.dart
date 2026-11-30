import 'dart:convert';

/// Mirrors `cms/frontend` `SessionResponse` from `localStorage['cms.session.v1']`.
class CmsSession {
  const CmsSession({
    required this.accessToken,
    required this.operatorId,
    required this.displayName,
    required this.vehicleId,
    required this.autoNumber,
    this.screenId,
    this.sessionMode,
  });

  final String? accessToken;
  final String operatorId;
  final String displayName;
  final String vehicleId;
  final String autoNumber;
  final String? screenId;
  final String? sessionMode;

  bool get hasBearer => accessToken != null && accessToken!.trim().isNotEmpty;

  bool get hasVehicle =>
      vehicleId.trim().isNotEmpty && autoNumber.trim().isNotEmpty;

  /// OTP Bearer usable for minting a tracking credential.
  bool get canMintTracking => hasBearer && hasVehicle;

  factory CmsSession.fromJson(Map<String, dynamic> json) {
    final operator = (json['operator'] as Map?)?.cast<String, dynamic>() ?? {};
    final screen = (json['screen'] as Map?)?.cast<String, dynamic>();
    return CmsSession(
      accessToken: json['accessToken'] as String?,
      operatorId: '${operator['id'] ?? ''}',
      displayName: '${operator['displayName'] ?? ''}',
      vehicleId: '${operator['vehicleId'] ?? ''}',
      autoNumber: '${operator['autoNumber'] ?? ''}',
      screenId: screen == null ? null : '${screen['id'] ?? ''}',
      sessionMode: json['sessionMode'] as String?,
    );
  }

  static CmsSession? tryParse(String? raw) {
    if (raw == null) return null;
    final cleaned = _unwrapJsString(raw.trim());
    if (cleaned.isEmpty || cleaned == 'null') return null;
    try {
      final decoded = jsonDecode(cleaned);
      if (decoded is! Map) return null;
      return CmsSession.fromJson(Map<String, dynamic>.from(decoded));
    } catch (_) {
      return null;
    }
  }

  /// WebView JS bridges often return JSON-encoded strings with extra quotes.
  static String _unwrapJsString(String value) {
    var text = value;
    // Strip surrounding quotes repeatedly if the bridge double-encoded.
    while (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
      try {
        final decoded = jsonDecode(text);
        if (decoded is String) {
          text = decoded;
          continue;
        }
      } catch (_) {
        // Fall through to manual unescape.
      }
      text = text
          .substring(1, text.length - 1)
          .replaceAll(r'\"', '"')
          .replaceAll(r'\\', r'\');
      break;
    }
    return text;
  }
}
