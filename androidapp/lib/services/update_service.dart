import 'dart:io';

import 'package:flutter/services.dart';
import 'package:package_info_plus/package_info_plus.dart';

/// Native app version and Android APK install bridge.
class UpdateService {
  static const MethodChannel _channel = MethodChannel(
    'dev.pages.walletplanner/update',
  );

  /// Installed app version, for example `1.1.0`.
  static Future<String> getVersion() async {
    try {
      final info = await PackageInfo.fromPlatform();
      return info.version.trim();
    } catch (_) {
      return '';
    }
  }

  /// Ask Android to download the APK and open the system install prompt.
  static Future<Map<String, dynamic>> downloadAndInstall(String url) async {
    if (!Platform.isAndroid) {
      return <String, dynamic>{'error': 'unsupported'};
    }
    try {
      final result = await _channel.invokeMethod<dynamic>(
        'downloadAndInstall',
        <String, dynamic>{'url': url},
      );
      if (result is Map) return Map<String, dynamic>.from(result);
      return <String, dynamic>{'error': 'failed'};
    } on PlatformException catch (error) {
      return <String, dynamic>{
        'error': 'failed',
        'message': error.message ?? '',
      };
    } catch (error) {
      return <String, dynamic>{'error': 'failed', 'message': '$error'};
    }
  }
}
