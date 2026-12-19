import 'dart:async';
import 'dart:io' show Platform;

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

const MethodChannel _notifyChannel = MethodChannel(
  'dev.pages.walletplanner/notify',
);

/// Runs when a data message arrives while the app is in the background.
/// The server sends a notification payload, so Android shows it in the tray.
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  // Nothing to do. The system notification is shown by Android.
}

/// Native Android push bridge.
///
/// The web page calls window.WalletPlannerPush to ask for permission and to
/// get the FCM token. The page then sends that token to the Cloudflare API,
/// so the same scheduled insight reaches browser and app users.
class PushService {
  static FirebaseMessaging? _messaging;
  static bool _available = false;
  static String _permission = 'default';

  static String get _platformName => Platform.isIOS ? 'ios' : 'android';

  static void Function(String token)? _onTokenRefresh;
  static void Function(String path)? _onNotificationTap;
  static void Function(String title, String body)? _onForeground;

  static bool get available => _available;

  static Future<void> init({
    void Function(String token)? onTokenRefresh,
    void Function(String path)? onNotificationTap,
    void Function(String title, String body)? onForeground,
  }) async {
    _onTokenRefresh = onTokenRefresh;
    _onNotificationTap = onNotificationTap;
    _onForeground = onForeground;
    if (!Platform.isAndroid && !Platform.isIOS) return;

    _notifyChannel.setMethodCallHandler((call) async {
      if (call.method == 'onNotificationTap') {
        final path = (call.arguments as String?) ?? '';
        if (path.isNotEmpty) {
          _onNotificationTap?.call(path.startsWith('/') ? path : '/analytics');
        }
      }
      return null;
    });

    try {
      await Firebase.initializeApp();
      final messaging = FirebaseMessaging.instance;
      _messaging = messaging;
      _available = true;

      final initialSettings = await messaging.getNotificationSettings();
      _permission = _statusName(initialSettings.authorizationStatus);

      // The HTTP v1 sender uses the classic FCM registration token.
      // ignore: deprecated_member_use
      messaging.onTokenRefresh.listen((token) {
        _onTokenRefresh?.call(token);
      });

      FirebaseMessaging.onMessageOpenedApp.listen(_handleTap);
      final initialMessage = await messaging.getInitialMessage();
      if (initialMessage != null) _handleTap(initialMessage);

      FirebaseMessaging.onMessage.listen((message) async {
        final notification = message.notification;
        if (notification == null) return;
        final title = notification.title ?? '';
        final body = notification.body ?? '';
        if (title.isNotEmpty || body.isNotEmpty) {
          // FCM does not show a tray notification while the app is open.
          // Show a real system notification here too.
          await _showSystemNotification(
            title,
            body,
            (message.data['url'] ?? '').toString(),
          );
          _onForeground?.call(title, body);
        }
      });
    } catch (error) {
      // No Firebase config yet, or the build is not configured for FCM.
      // The web app still works; notifications stay off.
      _available = false;
      debugPrint('Push setup skipped: $error');
    }
  }

  static Future<void> _showSystemNotification(
    String title,
    String body,
    String url,
  ) async {
    try {
      await _notifyChannel.invokeMethod('show', <String, dynamic>{
        'title': title,
        'body': body,
        'url': url,
      });
    } catch (error) {
      debugPrint('System notification failed: $error');
    }
  }

  static String _statusName(AuthorizationStatus status) {
    return switch (status) {
      AuthorizationStatus.authorized => 'granted',
      AuthorizationStatus.provisional => 'granted',
      AuthorizationStatus.denied => 'denied',
      AuthorizationStatus.deniedPermanently => 'denied',
      AuthorizationStatus.notDetermined => 'default',
    };
  }

  static void _handleTap(RemoteMessage message) {
    final raw = (message.data['url'] ?? '').toString().trim();
    final path = raw.startsWith('/') ? raw : '/analytics';
    _onNotificationTap?.call(path);
  }

  static Future<String> _readToken() async {
    final messaging = _messaging;
    if (!_available || messaging == null) return '';
    try {
      // ignore: deprecated_member_use
      return await messaging.getToken() ?? '';
    } catch (_) {
      return '';
    }
  }

  static Future<Map<String, dynamic>> status() async {
    if (!_available || _messaging == null) {
      return <String, dynamic>{
        'supported': false,
        'platform': _platformName,
        'permission': 'default',
        'token': '',
      };
    }
    final messaging = _messaging!;
    String permission = _permission;
    try {
      final settings = await messaging.getNotificationSettings();
      permission = _statusName(settings.authorizationStatus);
      _permission = permission;
    } catch (_) {
      // Keep the last known permission.
    }
    final token = await _readToken();
    return <String, dynamic>{
      'supported': true,
      'platform': _platformName,
      'permission': permission,
      'token': token,
    };
  }

  static Future<Map<String, dynamic>> requestPermission() async {
    if (!_available || _messaging == null) {
      return <String, dynamic>{
        'supported': false,
        'platform': _platformName,
        'permission': 'denied',
        'token': '',
        'error': 'unsupported',
      };
    }
    final messaging = _messaging!;
    try {
      final settings = await messaging.requestPermission(
        alert: true,
        badge: true,
        sound: true,
      );
      _permission = _statusName(settings.authorizationStatus);
      final token = await _readToken();
      return <String, dynamic>{
        'supported': true,
        'platform': _platformName,
        'permission': _permission,
        'token': token,
      };
    } catch (error) {
      return <String, dynamic>{
        'supported': true,
        'platform': _platformName,
        'permission': _permission,
        'token': await _readToken(),
        'error': error.toString(),
      };
    }
  }

  static Future<Map<String, dynamic>> getToken() async {
    final token = await _readToken();
    return <String, dynamic>{
      'supported': _available,
      'platform': _platformName,
      'token': token,
    };
  }
}
