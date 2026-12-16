import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

/// Dart side of the native Sony FeliCa reader.
///
/// Android talks to [MrtFelicaReader] over [channel]. Other platforms return
/// `{ supported: false, enabled: false }` so the web app uses manual setup.
class MrtNfcService {
  MrtNfcService._();

  static const MethodChannel _channel = MethodChannel(
    'dev.pages.walletplanner/nfc',
  );

  static final StreamController<Map<String, dynamic>> _passiveCards =
      StreamController<Map<String, dynamic>>.broadcast();

  static bool _handlerReady = false;

  static void _ensureHandler() {
    if (_handlerReady) return;
    _handlerReady = true;
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'cardScanned') {
        final payload = _decode(call.arguments);
        if (payload != null && payload['idm'] != null) {
          _passiveCards.add(payload);
        }
      }
      return null;
    });
  }

  /// Reports a card tapped while the foreground passive listener is active.
  static Stream<Map<String, dynamic>> get onPassiveCardScanned {
    _ensureHandler();
    return _passiveCards.stream;
  }

  static String get platformName =>
      Platform.isAndroid ? 'android_felica' : Platform.operatingSystem;

  static Map<String, dynamic> _unsupported() => <String, dynamic>{
    'supported': false,
    'enabled': false,
    'platform': platformName,
  };

  static Map<String, dynamic>? _decode(dynamic value) {
    if (value == null) return null;
    if (value is Map) return Map<String, dynamic>.from(value);
    if (value is String && value.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(value);
        if (decoded is Map) return Map<String, dynamic>.from(decoded);
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  static Future<Map<String, dynamic>> getStatus() async {
    _ensureHandler();
    if (!Platform.isAndroid) return _unsupported();
    try {
      final data = _decode(await _channel.invokeMethod<dynamic>('getStatus'));
      if (data == null) return _unsupported();
      return <String, dynamic>{
        'supported': data['supported'] == true,
        'enabled': data['enabled'] == true,
        'platform': 'android_felica',
      };
    } on PlatformException {
      return _unsupported();
    } on MissingPluginException {
      return _unsupported();
    }
  }

  /// Starts one card read. Resolves to the card payload or `{ error: code }`.
  static Future<Map<String, dynamic>> scanCard({int timeoutMs = 15000}) async {
    _ensureHandler();
    if (!Platform.isAndroid) return <String, dynamic>{'error': 'unsupported'};
    try {
      final data = _decode(
        await _channel.invokeMethod<dynamic>('scanCard', <String, dynamic>{
          'timeoutMs': timeoutMs,
        }),
      );
      return data ?? <String, dynamic>{'error': 'read_failed'};
    } on PlatformException catch (error) {
      return <String, dynamic>{
        'error': error.code.isEmpty ? 'read_failed' : error.code,
      };
    } on MissingPluginException {
      return <String, dynamic>{'error': 'unsupported'};
    }
  }

  static Future<void> cancelScan() async {
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod<void>('cancelScan');
    } on PlatformException {
      // Reader is already idle.
    } on MissingPluginException {
      // No native reader on this platform.
    }
  }

  static Future<void> openNfcSettings() async {
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod<void>('openNfcSettings');
    } on PlatformException {
      // Settings screen is not available.
    } on MissingPluginException {
      // No native reader on this platform.
    }
  }

  static Future<void> setPassiveScan(bool enabled) async {
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod<void>('setPassiveScan', <String, dynamic>{
        'enabled': enabled,
      });
    } on PlatformException {
      // Reader mode is not available right now.
    } on MissingPluginException {
      // No native reader on this platform.
    }
  }
}
