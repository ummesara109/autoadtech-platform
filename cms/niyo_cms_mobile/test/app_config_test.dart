import 'package:flutter_test/flutter_test.dart';
import 'package:niyo_cms_mobile/config/app_config.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await AppConfig.setRuntimePwaUrl(null);
    await AppConfig.loadRuntime();
  });

  test('defaults to deployed production CMS URLs', () {
    expect(AppConfig.cmsPwaUrl, AppConfig.productionCmsUrl);
    expect(AppConfig.cmsApiBaseUrl, AppConfig.productionCmsUrl);
    expect(AppConfig.effectivePwaUrl, AppConfig.productionCmsUrl);
    expect(AppConfig.effectiveApiUrl, AppConfig.productionCmsUrl);
  });

  test('persists PWA server changes without changing GPS API URL', () async {
    final apiUrl = AppConfig.resolvedApiBaseUrl;
    await AppConfig.setRuntimePwaUrl('cms.example.org/');

    expect(AppConfig.effectivePwaUrl, 'https://cms.example.org');
    expect(AppConfig.resolvedApiBaseUrl, apiUrl);

    await AppConfig.loadRuntime();
    expect(AppConfig.effectivePwaUrl, 'https://cms.example.org');
    expect(AppConfig.resolvedApiBaseUrl, apiUrl);
  });

  test('discards a legacy temporary tunnel override', () async {
    SharedPreferences.setMockInitialValues({
      'cms_base_url_override':
          'https://mood-flying-schema-sur.trycloudflare.com',
    });

    await AppConfig.loadRuntime();

    expect(AppConfig.effectivePwaUrl, AppConfig.productionCmsUrl);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.containsKey('cms_base_url_override'), isFalse);
  });
}
