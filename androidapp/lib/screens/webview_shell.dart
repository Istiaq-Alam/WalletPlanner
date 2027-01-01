import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../services/clipboard_service.dart';
import '../services/mrt_nfc_service.dart';
import '../services/pdf_printer_service.dart';
import '../services/push_service.dart';
import '../services/update_service.dart';
import '../theme/native_palette.dart';
import '../widgets/animated_splash.dart';
import '../widgets/app_dialog.dart';
import '../widgets/offline_loading_screen.dart';
import '../widgets/offline_screen.dart';

/// Full-screen WebView host for the WalletPlanner PWA.
///
/// The page loads from [appUrl]. The native FeliCa bridge is injected only on
/// [allowedHost], so other pages never see `window.WalletPlannerNFC`.
class WebViewShell extends StatefulWidget {
  const WebViewShell({super.key});

  static const String appUrl = 'https://walletplanner.pages.dev/';
  static const String allowedHost = 'walletplanner.pages.dev';
  static const String _authConfigUrl =
      'https://walletplanner.pages.dev/api/auth/config';
  static const String _fallbackGoogleClientId =
      '102769318501-bl21a9be9lk26cj2mjqdjls7lj337qf9.apps.googleusercontent.com';

  @override
  State<WebViewShell> createState() => _WebViewShellState();
}

class _WebViewShellState extends State<WebViewShell>
    with WidgetsBindingObserver {
  InAppWebViewController? _controller;
  StreamSubscription<List<ConnectivityResult>>? _connectivitySub;
  StreamSubscription<Map<String, dynamic>>? _passiveSub;

  bool _online = true;
  bool _showOffline = false;
  bool _showLoading = true;
  bool _showOfflineLoading = false;
  bool _mainFrameFailed = false;
  bool _pageLoaded = false;
  bool _splashDone = false;
  int _splashKey = 0;
  bool _offlineScanning = false;
  bool _wasBackgrounded = false;
  Map<String, dynamic>? _offlineScan;
  String? _capturedPdfHtml;
  DateTime? _capturedPdfHtmlAt;
  Timer? _offlineFallbackTimer;
  String? _googleClientIdCache;
  String? _pendingOpenPath;

  static const String _mobileChromeUserAgent =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    ClipboardService.init(onPasteSms: _dispatchIosPasteSms);
    _initConnectivity();
    _initPush();
    _passiveSub = MrtNfcService.onPassiveCardScanned.listen(
      _dispatchPassiveCard,
    );
  }

  Future<void> _initPush() async {
    await PushService.init(
      onTokenRefresh: _dispatchNativePushToken,
      onNotificationTap: _openNotificationRoute,
      onForeground: _showForegroundNotification,
    );
    if (!mounted || !_pageLoaded) return;
    final status = await PushService.status();
    final token = status['token'];
    if (token is String && token.isNotEmpty) {
      await _dispatchNativePushToken(token);
    }
  }

  Future<void> _dispatchNativePushToken(String token) async {
    if (token.isEmpty) return;
    final controller = _controller;
    if (controller == null || !_pageLoaded) return;
    final detail = jsonEncode(<String, String>{'token': token});
    try {
      await controller.evaluateJavascript(
        source:
            "window.dispatchEvent(new CustomEvent('wp:native-push-token', { detail: $detail }));",
      );
    } catch (_) {
      // Page is navigating; initNotifications() will ask again on next load.
    }
  }

  void _showForegroundNotification(String title, String body) {
    if (!mounted) return;
    final lines = <String>[
      title,
      body,
    ].where((line) => line.trim().isNotEmpty).toList();
    if (lines.isEmpty) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(lines.join('\n')),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }

  Future<void> _openNotificationRoute(String path) async {
    final target = path.startsWith('/') ? path : '/analytics';
    if (_controller == null || !_pageLoaded) {
      _pendingOpenPath = target;
      return;
    }
    await _evaluateOpenRoute(target);
  }

  Future<void> _evaluateOpenRoute(String path) async {
    final controller = _controller;
    if (controller == null) return;
    final arg = jsonEncode(path);
    try {
      await controller.evaluateJavascript(
        source:
            "if (window.wpOpenRoute) { window.wpOpenRoute($arg); } else { window.__wpPendingRoute = $arg; }",
      );
    } catch (_) {
      // Page is not ready; onLoadStop retries the pending path.
    }
  }

  Future<void> _flushPendingOpenPath() async {
    final path = _pendingOpenPath;
    if (path == null) return;
    _pendingOpenPath = null;
    await _evaluateOpenRoute(path);
  }

  Future<void> _initConnectivity() async {
    try {
      final current = await Connectivity().checkConnectivity();
      if (mounted) _online = !current.contains(ConnectivityResult.none);
      _connectivitySub = Connectivity().onConnectivityChanged.listen((results) {
        if (!mounted) return;
        final online = !results.contains(ConnectivityResult.none);
        final showOfflineLoader =
            !online && _splashDone && !_pageLoaded && !_showOffline;
        setState(() {
          _online = online;
          if (showOfflineLoader) {
            _showLoading = false;
            _showOfflineLoading = true;
          }
        });
        if (showOfflineLoader) _startOfflineFallback();
      });
    } catch (_) {
      _online = true;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _offlineFallbackTimer?.cancel();
    _connectivitySub?.cancel();
    _passiveSub?.cancel();
    super.dispose();
  }

  Future<void> _dispatchIosPasteSms(String text) async {
    final controller = _controller;
    if (controller == null || !_pageLoaded) return;
    final detail = jsonEncode(<String, String>{'text': text});
    try {
      await controller.evaluateJavascript(
        source:
            "window.dispatchEvent(new CustomEvent('wp:ios-paste-sms', { detail: $detail }));",
      );
    } catch (_) {
      // Page is navigating; the next open can check again.
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden ||
        state == AppLifecycleState.detached) {
      _wasBackgrounded = true;
      return;
    }
    if (state != AppLifecycleState.resumed) return;
    final controller = _controller;
    if (controller == null) return;
    if (_wasBackgrounded) {
      _wasBackgrounded = false;
      // Background -> foreground: let the page run its one fresh check.
      controller
          .evaluateJavascript(
            source:
                "window.dispatchEvent(new CustomEvent('wp:app-opened', { detail: { reason: 'resume' } }));",
          )
          .catchError((_) {});
    }
    // Tell the page the user came back from the payment site or another app.
    controller
        .evaluateJavascript(
          source: "window.dispatchEvent(new Event('wp:app-resumed'));",
        )
        .catchError((_) {});
  }

  bool _isOfflineError(WebResourceErrorType type) {
    return type == WebResourceErrorType.HOST_LOOKUP ||
        type == WebResourceErrorType.CANNOT_CONNECT_TO_HOST ||
        type == WebResourceErrorType.TIMEOUT ||
        type == WebResourceErrorType.IO ||
        type == WebResourceErrorType.NETWORK_CONNECTION_LOST ||
        type == WebResourceErrorType.NOT_CONNECTED_TO_INTERNET ||
        type == WebResourceErrorType.CANNOT_LOAD_FROM_NETWORK ||
        type == WebResourceErrorType.SERVER_UNREACHABLE ||
        type == WebResourceErrorType.CONNECTION_ABORTED ||
        type == WebResourceErrorType.RESET ||
        type == WebResourceErrorType.UNKNOWN;
  }

  bool _isAllowedHost(WebUri? uri) {
    return uri != null && uri.host.toLowerCase() == WebViewShell.allowedHost;
  }

  bool _isInternalHost(String host) {
    return host.toLowerCase() == WebViewShell.allowedHost;
  }

  /// Origin-locked JavaScript bridge. `allowedOriginRules` limits injection to
  /// the production host, and the JavaScript checks the host again as a guard.
  UserScript _bridgeScript() {
    final android = Platform.isAndroid;
    final nativeAuth = Platform.isAndroid || Platform.isIOS;
    final source =
        '''
(function () {
  if (window.location.host !== '${WebViewShell.allowedHost}') return;
  // The Android app shows its own native splash, so skip the web splash.
  try { sessionStorage.setItem('wp_splash', '1'); } catch (e) {}
  try {
    if (document.documentElement) document.documentElement.setAttribute('data-native-app', 'true');
  } catch (e) {}
  // Notification taps ask the page router to open a route. If the app is
  // still booting, the path stays in __wpPendingRoute for app.js to pick up.
  window.wpOpenRoute = function (path) {
    try { window.__wpPendingRoute = path; } catch (e) {}
    window.dispatchEvent(new CustomEvent('wp:open-route', { detail: { path: path } }));
  };
  // The app WebView cannot run Google's web sign-in popup. The native app
  // exposes a Google Sign-In bridge for Android and iOS, and the auth page
  // uses this button instead.
  if (${nativeAuth ? 'true' : 'false'}) {
    window.WalletPlannerAuth = {
      available: true,
      signIn: function () {
        return new Promise(function (resolve) {
          var tries = 0;
          (function attempt() {
            if (window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === 'function') {
              window.flutter_inappwebview.callHandler('walletPlannerAuth', 'signIn', {}).then(function (value) {
                if (typeof value === 'string') {
                  try { value = JSON.parse(value); } catch (e) { value = { error: 'failed' }; }
                }
                resolve(value || { error: 'failed' });
              }).catch(function () { resolve({ error: 'failed' }); });
              return;
            }
            if (tries++ > 150) return resolve({ error: 'failed' });
            setTimeout(attempt, 20);
          })();
        });
      }
    };
  }

  // Native Android/iOS push bridge. The page asks for permission and the FCM
  // token, then registers that token with the Cloudflare API itself.
  if (${(Platform.isAndroid || Platform.isIOS) ? 'true' : 'false'}) {
    var pushCall = function (method) {
      return new Promise(function (resolve) {
        var tries = 0;
        (function attempt() {
          if (window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === 'function') {
            window.flutter_inappwebview.callHandler('walletPlannerPush', method, {}).then(function (value) {
              if (typeof value === 'string') {
                try { value = JSON.parse(value); } catch (e) { value = null; }
              }
              resolve(value || { supported: false, permission: 'default', token: '' });
            }).catch(function () {
              resolve({ supported: false, permission: 'default', token: '' });
            });
            return;
          }
          if (tries++ > 150) {
            resolve({ supported: false, permission: 'default', token: '' });
            return;
          }
          setTimeout(attempt, 20);
        })();
      });
    };
    window.WalletPlannerPush = {
      available: true,
      getStatus: function () { return pushCall('getStatus'); },
      requestPermission: function () { return pushCall('requestPermission'); },
      getToken: function () { return pushCall('getToken'); }
    };
  }

  // Native Android/iOS update bridge. The page compares the installed app
  // version with the latest GitHub release and asks the shell to install it.
  if (${(Platform.isAndroid || Platform.isIOS) ? 'true' : 'false'}) {
    var updateCall = function (method, params) {
      return new Promise(function (resolve) {
        var tries = 0;
        (function attempt() {
          if (window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === 'function') {
            window.flutter_inappwebview.callHandler('walletPlannerUpdate', method, params || {}).then(function (value) {
              if (typeof value === 'string') {
                try { value = JSON.parse(value); } catch (e) { value = null; }
              }
              resolve(value || { error: 'failed' });
            }).catch(function () { resolve({ error: 'failed' }); });
            return;
          }
          if (tries++ > 150) { resolve({ error: 'failed' }); return; }
          setTimeout(attempt, 20);
        })();
      });
    };
    window.WalletPlannerUpdate = {
      available: true,
      platform: '${Platform.isAndroid ? 'android' : 'ios'}',
      getVersion: function () { return updateCall('getVersion', {}); },
      downloadAndInstall: function (url) { return updateCall('downloadAndInstall', { url: url }); },
      openUrl: function (url) { return updateCall('openUrl', { url: url }); }
    };
  }

  // Native Android/iOS download bridge. The page sends exports (PDF, CSV,
  // Excel, JSON, images) as base64; the shell writes the file and opens the
  // system share sheet. This works offline and does not rely on blob URLs.
  if (${(Platform.isAndroid || Platform.isIOS) ? 'true' : 'false'}) {
    window.WalletPlannerDownload = {
      available: true,
      save: function (filename, mime, base64) {
        return new Promise(function (resolve) {
          var tries = 0;
          (function attempt() {
            if (window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === 'function') {
              window.flutter_inappwebview.callHandler('walletPlannerDownload', {
                filename: filename,
                mime: mime,
                base64: base64
              }).then(function (value) {
                if (typeof value === 'string') {
                  try { value = JSON.parse(value); } catch (e) { value = null; }
                }
                resolve(value || { error: 'failed' });
              }).catch(function () { resolve({ error: 'failed' }); });
              return;
            }
            if (tries++ > 150) { resolve({ error: 'bridge_unavailable' }); return; }
            setTimeout(attempt, 20);
          })();
        });
      }
    };
  }

  // Native Android PDF bridge. Report HTML is printed with the system WebView
  // print engine, so the file keeps real text, A4 pages and page
  // headers/footers on every page.
  if (${Platform.isAndroid ? 'true' : 'false'}) {
    window.WalletPlannerPdf = {
      available: true,
      save: function (html, filename) {
        return new Promise(function (resolve) {
          var tries = 0;
          (function attempt() {
            if (window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === 'function') {
              window.flutter_inappwebview.callHandler('walletPlannerPdf', {
                html: String(html || ''),
                filename: String(filename || '')
              }).then(function (value) {
                if (typeof value === 'string') {
                  try { value = JSON.parse(value); } catch (e) { value = null; }
                }
                resolve(value || { error: 'failed' });
              }).catch(function () { resolve({ error: 'failed' }); });
              return;
            }
            if (tries++ > 150) { resolve({ error: 'bridge_unavailable' }); return; }
            setTimeout(attempt, 20);
          })();
        });
      }
    };
  }

  // Older pages draw the report on a canvas before export. Keep the report
  // HTML they put in the frame so the shell can print it to a real PDF.
  if (${(Platform.isAndroid || Platform.isIOS) ? 'true' : 'false'}) {
    try {
      var frameProto = window.HTMLIFrameElement && window.HTMLIFrameElement.prototype;
      var srcdocDesc = frameProto ? Object.getOwnPropertyDescriptor(frameProto, 'srcdoc') : null;
      if (srcdocDesc && srcdocDesc.set && !window.__wpSrcdocHooked) {
        window.__wpSrcdocHooked = true;
        Object.defineProperty(frameProto, 'srcdoc', {
          configurable: true,
          get: srcdocDesc.get,
          set: function (value) {
            try {
              if (typeof value === 'string' && value.length > 200 && value.indexOf('<html') >= 0) {
                window.flutter_inappwebview.callHandler('walletPlannerPdfHtml', { html: value })
                  .catch(function () {});
              }
            } catch (e) {}
            return srcdocDesc.set.call(this, value);
          }
        });
      }
    } catch (e) {}
  }

  // WebViews can lose the URL for programmatic target="_blank" links. Send
  // external links through the native bridge so payment and help pages always
  // open in the system browser.
  document.addEventListener('click', function (event) {
    var node = event.target;
    var link = node && node.closest ? node.closest('a[href]') : null;
    if (!link) return;
    var raw = link.href;
    if (!raw) return;
    var url;
    try { url = new URL(raw, window.location.href); } catch (e) { return; }
    var scheme = url.protocol.toLowerCase();
    if (scheme !== 'http:' && scheme !== 'https:' && scheme !== 'mailto:' && scheme !== 'tel:' && scheme !== 'sms:') return;
    if (url.hostname === window.location.hostname) return;
    var target = (link.getAttribute('target') || '').toLowerCase();
    if (!target || target === '_self' || target === '_top' || target === '_parent') return;
    if (!(window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === 'function')) return;
    event.preventDefault();
    event.stopPropagation();
    window.flutter_inappwebview.callHandler('walletPlannerOpen', raw).catch(function () {});
  }, true);

  // Origin-locked clipboard bridge for transaction SMS detection. Native
  // metadata is checked first; raw text is read at most once per open.
  function clipCall(method, params) {
    return new Promise(function (resolve) {
      var tries = 0;
      (function attempt() {
        if (window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === 'function') {
          window.flutter_inappwebview.callHandler('walletPlannerClipboard', method, params || {}).then(function (value) {
            if (typeof value === 'string') {
              try { value = JSON.parse(value); } catch (e) { value = null; }
            }
            resolve(value);
          }).catch(function () { resolve(null); });
          return;
        }
        if (tries++ > 150) { resolve(null); return; }
        setTimeout(attempt, 20);
      })();
    });
  }
  if (!window.WalletPlannerClipboard) {
    window.WalletPlannerClipboard = {
      available: true,
      platform: '${Platform.isAndroid ? 'android' : 'ios'}',
      checkClipMeta: function () { return clipCall('checkClipMeta', {}); },
      readClipText: function () { return clipCall('readClipText', {}); },
      clearClipboard: function () { return clipCall('clearClipboard', {}); },
      showPastePill: function (options) { return clipCall('showPastePill', { label: (options && options.label) || '' }); },
      hidePastePill: function () { return clipCall('hidePastePill', {}); }
    };
  }

  if (window.WalletPlannerNFC) return;

  var NATIVE = ${android ? 'true' : 'false'};
  var status = { supported: NATIVE, enabled: NATIVE, platform: '${android ? 'android_felica' : 'manual'}' };
  var pendingResult = null;

  function ready() {
    return new Promise(function (resolve, reject) {
      var tries = 0;
      (function attempt() {
        if (window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === 'function') {
          return resolve();
        }
        if (tries++ > 150) return reject(new Error('bridge_unavailable'));
        setTimeout(attempt, 20);
      })();
    });
  }

  function call(method, params) {
    return ready().then(function () {
      return window.flutter_inappwebview.callHandler('walletPlannerNfc', method, params || {});
    }).then(function (value) {
      if (typeof value === 'string') {
        try { return JSON.parse(value); } catch (e) { return value; }
      }
      return value;
    });
  }

  function refreshStatus() {
    if (!NATIVE) return;
    call('getStatus').then(function (s) {
      if (s && typeof s === 'object') {
        status.supported = s.supported === true;
        status.enabled = s.enabled === true;
        if (s.platform) status.platform = s.platform;
      }
    }).catch(function () {});
  }

  function consumeError(res) {
    if (res && res.error === 'disabled') status.enabled = false;
    if (res && res.error === 'unsupported') status.supported = false;
    return res;
  }

  refreshStatus();
  window.addEventListener('flutterInAppWebViewPlatformReady', refreshStatus);

  window.WalletPlannerNFC = {
    getStatus: function () {
      return {
        supported: !!status.supported,
        enabled: !!status.enabled,
        platform: status.platform
      };
    },
    isEnabled: function () { return !!status.enabled; },
    scanCard: function (options) {
      if (!NATIVE) return Promise.resolve({ error: 'unsupported' });
      var timeoutMs = (options && options.timeoutMs) || 15000;
      return call('scanCard', { timeoutMs: timeoutMs }).then(function (res) {
        res = consumeError(res || { error: 'read_failed' });
        if (!res.error) status.enabled = true;
        return res;
      }).catch(function () { return { error: 'read_failed' }; });
    },
    scanCardAsync: function (options) {
      if (!NATIVE) { pendingResult = JSON.stringify({ error: 'unsupported' }); return; }
      var timeoutMs = (options && options.timeoutMs) || 15000;
      call('scanCard', { timeoutMs: timeoutMs }).then(function (res) {
        res = consumeError(res || { error: 'read_failed' });
        if (res && !res.error) status.enabled = true;
        pendingResult = JSON.stringify(res);
      }).catch(function () {
        pendingResult = JSON.stringify({ error: 'read_failed' });
      });
    },
    takeScanResult: function () {
      var value = pendingResult;
      pendingResult = null;
      return value;
    },
    cancelScan: function () {
      pendingResult = JSON.stringify({ error: 'cancelled' });
      if (NATIVE) call('cancelScan').catch(function () {});
    },
    openNfcSettings: function () {
      if (NATIVE) call('openNfcSettings').catch(function () {});
    },
    setPassiveScan: function (enabled) {
      if (NATIVE) call('setPassiveScan', { enabled: !!enabled }).catch(function () {});
    }
  };
})();
''';
    return UserScript(
      source: source,
      injectionTime: UserScriptInjectionTime.AT_DOCUMENT_START,
      forMainFrameOnly: true,
      allowedOriginRules: <String>{'https://${WebViewShell.allowedHost}'},
    );
  }

  void _registerNfcHandler(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerNfc',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) {
          return <String, dynamic>{'error': 'forbidden'};
        }
        final method = args.isNotEmpty ? args[0]?.toString() ?? '' : '';
        Map<String, dynamic> params = <String, dynamic>{};
        if (args.length > 1 && args[1] is Map) {
          params = Map<String, dynamic>.from(args[1] as Map);
        }
        switch (method) {
          case 'getStatus':
            return MrtNfcService.getStatus();
          case 'scanCard':
            final timeout = (params['timeoutMs'] as num?)?.toInt() ?? 15000;
            return MrtNfcService.scanCard(timeoutMs: timeout);
          case 'cancelScan':
            await MrtNfcService.cancelScan();
            return true;
          case 'openNfcSettings':
            await MrtNfcService.openNfcSettings();
            return true;
          case 'setPassiveScan':
            await MrtNfcService.setPassiveScan(params['enabled'] == true);
            return true;
          default:
            return <String, dynamic>{'error': 'unsupported'};
        }
      },
    );
  }

  void _registerClipboardHandler(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerClipboard',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) {
          return <String, dynamic>{'error': 'forbidden'};
        }
        final method = args.isNotEmpty ? args[0]?.toString() ?? '' : '';
        Map<String, dynamic> params = <String, dynamic>{};
        if (args.length > 1 && args[1] is Map) {
          params = Map<String, dynamic>.from(args[1] as Map);
        }
        switch (method) {
          case 'checkClipMeta':
            return ClipboardService.checkClipMeta();
          case 'readClipText':
            return ClipboardService.readClipText();
          case 'clearClipboard':
            return ClipboardService.clearClipboard();
          case 'showPastePill':
            return ClipboardService.showPastePill(
              label: (params['label'] ?? '').toString(),
            );
          case 'hidePastePill':
            return ClipboardService.hidePastePill();
          default:
            return <String, dynamic>{'error': 'unsupported'};
        }
      },
    );
  }

  void _registerAuthHandler(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerAuth',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) {
          return <String, dynamic>{'error': 'forbidden'};
        }
        final method = args.isNotEmpty ? args[0]?.toString() ?? '' : '';
        if (method == 'signIn') return _signInWithGoogle();
        return <String, dynamic>{'error': 'unsupported'};
      },
    );
  }

  void _registerPushHandler(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerPush',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) {
          return <String, dynamic>{
            'supported': false,
            'permission': 'denied',
            'token': '',
          };
        }
        final method = args.isNotEmpty ? args[0]?.toString() ?? '' : '';
        switch (method) {
          case 'getStatus':
            return PushService.status();
          case 'requestPermission':
            return PushService.requestPermission();
          case 'getToken':
            return PushService.getToken();
          default:
            return <String, dynamic>{'error': 'unsupported'};
        }
      },
    );
  }

  void _registerOpenHandler(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerOpen',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) return false;
        final raw = args.isNotEmpty ? args[0]?.toString().trim() ?? '' : '';
        final uri = Uri.tryParse(raw);
        if (uri == null) return false;
        final scheme = uri.scheme.toLowerCase();
        if (scheme != 'http' &&
            scheme != 'https' &&
            scheme != 'mailto' &&
            scheme != 'tel' &&
            scheme != 'sms') {
          return false;
        }
        await _openExternal(uri);
        return true;
      },
    );
  }

  void _registerDownloadHandler(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerDownload',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) {
          return <String, dynamic>{'error': 'forbidden'};
        }
        Map<String, dynamic> params = <String, dynamic>{};
        if (args.isNotEmpty && args[0] is Map) {
          params = Map<String, dynamic>.from(args[0] as Map);
        }
        final rawName = (params['filename'] ?? '').toString().trim();
        final safeName = _safeFileName(rawName);
        if (safeName.isEmpty) return <String, dynamic>{'error': 'empty_file'};
        final mime = _safeMimeType(params['mime']?.toString() ?? '', safeName);
        // Android prints report HTML with the system WebView print engine when
        // the page used its canvas fallback. This keeps real text, A4 pages
        // and page headers/footers on every page.
        Uint8List? nativePdf;
        if (Platform.isAndroid && mime == 'application/pdf') {
          final html = _takeCapturedPdfHtml();
          if (html != null) nativePdf = await PdfPrinterService.render(html);
        }
        final rawBase64 = (params['base64'] ?? '').toString();
        if (nativePdf == null && rawBase64.isEmpty) {
          return <String, dynamic>{'error': 'empty_file'};
        }
        // Keep the bridge payload bounded (about 45 MB of file data).
        if (rawBase64.length > 60 * 1024 * 1024) {
          return <String, dynamic>{'error': 'file_too_large'};
        }
        Uint8List bytes;
        if (nativePdf != null && nativePdf.isNotEmpty) {
          bytes = nativePdf;
        } else {
          try {
            bytes = base64Decode(rawBase64);
          } catch (_) {
            return <String, dynamic>{'error': 'bad_payload'};
          }
        }
        if (bytes.isEmpty) return <String, dynamic>{'error': 'empty_file'};
        try {
          final file = await _writeExportFile(safeName, bytes);
          await _shareSavedFile(file, mime, safeName);
          return <String, dynamic>{'ok': true, 'name': safeName};
        } catch (_) {
          return <String, dynamic>{'error': 'save_failed'};
        }
      },
    );
  }

  String? _takeCapturedPdfHtml() {
    final html = _capturedPdfHtml;
    final at = _capturedPdfHtmlAt;
    _capturedPdfHtml = null;
    _capturedPdfHtmlAt = null;
    if (html == null || at == null) return null;
    if (DateTime.now().difference(at) > const Duration(minutes: 3)) {
      return null;
    }
    return html;
  }

  void _registerPdfHandler(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerPdf',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) {
          return <String, dynamic>{'error': 'forbidden'};
        }
        Map<String, dynamic> params = <String, dynamic>{};
        if (args.isNotEmpty && args[0] is Map) {
          params = Map<String, dynamic>.from(args[0] as Map);
        }
        final html = (params['html'] ?? '').toString();
        final rawName = (params['filename'] ?? '').toString().trim();
        var safeName = _safeFileName(rawName);
        if (safeName.isEmpty) safeName = 'walletplanner-report.pdf';
        if (!safeName.toLowerCase().endsWith('.pdf')) safeName = '$safeName.pdf';
        if (html.trim().isEmpty) {
          return <String, dynamic>{'error': 'empty_report'};
        }
        final bytes = await PdfPrinterService.render(html);
        if (bytes == null || bytes.isEmpty) {
          return <String, dynamic>{'error': 'render_failed'};
        }
        try {
          final file = await _writeExportFile(safeName, bytes);
          await _shareSavedFile(file, 'application/pdf', safeName);
          return <String, dynamic>{'ok': true, 'name': safeName};
        } catch (_) {
          return <String, dynamic>{'error': 'save_failed'};
        }
      },
    );
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerPdfHtml',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) return false;
        Map<String, dynamic> params = <String, dynamic>{};
        if (args.isNotEmpty && args[0] is Map) {
          params = Map<String, dynamic>.from(args[0] as Map);
        }
        final html = (params['html'] ?? '').toString();
        if (html.trim().isEmpty) return false;
        _capturedPdfHtml = html;
        _capturedPdfHtmlAt = DateTime.now();
        return true;
      },
    );
  }

  void _registerUpdateHandler(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'walletPlannerUpdate',
      callback: (args) async {
        final pageUrl = await controller.getUrl();
        if (!_isAllowedHost(pageUrl)) {
          return <String, dynamic>{'error': 'forbidden'};
        }
        final method = args.isNotEmpty ? args[0]?.toString() ?? '' : '';
        Map<String, dynamic> params = <String, dynamic>{};
        if (args.length > 1 && args[1] is Map) {
          params = Map<String, dynamic>.from(args[1] as Map);
        }
        if (method == 'getVersion') {
          return <String, dynamic>{'version': await UpdateService.getVersion()};
        }
        final raw = (params['url'] ?? '').toString().trim();
        final uri = Uri.tryParse(raw);
        final validUrl =
            uri != null &&
            uri.scheme.toLowerCase() == 'https' &&
            uri.host.toLowerCase() == 'github.com';
        if (method == 'openUrl') {
          if (!validUrl) return <String, dynamic>{'error': 'invalid_url'};
          await _openExternal(uri);
          return <String, dynamic>{'ok': true};
        }
        if (method == 'downloadAndInstall') {
          if (!Platform.isAndroid) {
            return <String, dynamic>{'error': 'unsupported'};
          }
          if (!validUrl) return <String, dynamic>{'error': 'invalid_url'};
          return UpdateService.downloadAndInstall(raw);
        }
        return <String, dynamic>{'error': 'unsupported'};
      },
    );
  }

  Future<String> _googleClientId() async {
    final cached = _googleClientIdCache;
    if (cached != null && cached.isNotEmpty) return cached;
    try {
      final client = HttpClient()
        ..connectionTimeout = const Duration(seconds: 8);
      final request = await client.getUrl(
        Uri.parse(WebViewShell._authConfigUrl),
      );
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      client.close();
      if (response.statusCode == 200) {
        final decoded = jsonDecode(body);
        final data = decoded is Map ? decoded['data'] : null;
        final id = data is Map ? data['google_client_id'] : null;
        if (id is String && id.isNotEmpty) {
          _googleClientIdCache = id;
          return id;
        }
      }
    } catch (_) {
      // Use the known web client id when the config request fails.
    }
    return WebViewShell._fallbackGoogleClientId;
  }

  Future<Map<String, dynamic>> _signInWithGoogle() async {
    if (!Platform.isAndroid && !Platform.isIOS) {
      return <String, dynamic>{'error': 'unsupported'};
    }
    try {
      final googleSignIn = Platform.isIOS
          ? GoogleSignIn(scopes: const <String>['email', 'profile'])
          : GoogleSignIn(
              scopes: const <String>['email', 'profile'],
              serverClientId: await _googleClientId(),
            );
      final account = await googleSignIn.signIn();
      if (account == null) return <String, dynamic>{'error': 'cancelled'};
      final auth = await account.authentication;
      final token = auth.idToken;
      if (token == null || token.isEmpty) {
        return <String, dynamic>{'error': 'no_token'};
      }
      return <String, dynamic>{
        'credential': token,
        'email': account.email,
        'name': account.displayName ?? '',
        'avatar_url': account.photoUrl ?? '',
      };
    } on PlatformException catch (error) {
      if (error.code == GoogleSignIn.kSignInCanceledError ||
          error.code == 'sign_in_canceled' ||
          error.code == 'canceled') {
        return <String, dynamic>{'error': 'cancelled'};
      }
      if (error.code == GoogleSignIn.kNetworkError ||
          error.code == 'network_error') {
        return <String, dynamic>{'error': 'network'};
      }
      final message = error.message ?? '';
      if (RegExp(r'ApiException:\s*(10|12500)\b|DEVELOPER_ERROR|Developer console|28444').hasMatch(message)) {
        return <String, dynamic>{'error': 'not_configured', 'message': message};
      }
      return <String, dynamic>{'error': 'failed', 'message': message};
    } catch (error) {
      return <String, dynamic>{'error': 'failed', 'message': error.toString()};
    }
  }

  Future<void> _dispatchPassiveCard(Map<String, dynamic> payload) async {
    final controller = _controller;
    if (controller == null) return;
    final pageUrl = await controller.getUrl();
    if (!_isAllowedHost(pageUrl)) return;
    if (payload['idm'] == null) return;
    final detail = jsonEncode(payload);
    try {
      await controller.evaluateJavascript(
        source:
            "window.dispatchEvent(new CustomEvent('wp:nfc-card-scanned', { detail: $detail }));",
      );
    } catch (_) {
      // Page is navigating; the next tap will work.
    }
  }

  Future<void> _onLoadStop(
    InAppWebViewController controller,
    WebUri? url,
  ) async {
    if (!mounted) return;
    // WebView calls onLoadStop after its own error page too. When the main
    // document failed, accept the load only if the app shell is present. This
    // is the cached offline page served by the service worker.
    if (_mainFrameFailed) {
      var hasApp = false;
      try {
        final result = await controller.evaluateJavascript(
          source: "Boolean(document.getElementById('app'))",
        );
        hasApp = result == true || result.toString() == 'true';
      } catch (_) {
        // Treat an unreadable page as an error page.
      }
      if (!hasApp) return;
    }
    _cancelOfflineFallback();
    setState(() {
      _mainFrameFailed = false;
      _showOffline = false;
      _showOfflineLoading = false;
      _pageLoaded = true;
      if (_splashDone) _showLoading = false;
    });
    if (Platform.isAndroid && _isAllowedHost(url)) {
      await MrtNfcService.setPassiveScan(true);
    }
    await _flushPendingOpenPath();
  }

  void _onSplashFinished() {
    if (!mounted) return;
    _splashDone = true;
    if (_pageLoaded) {
      setState(() {
        _showLoading = false;
        _showOfflineLoading = false;
      });
      return;
    }
    if (_showOffline) {
      setState(() => _showLoading = false);
      return;
    }
    if (!_online) {
      setState(() {
        _showLoading = false;
        _showOfflineLoading = true;
      });
      _startOfflineFallback();
      return;
    }
    // Online and still loading: keep the splash until the page loads.
  }

  void _startOfflineFallback() {
    _offlineFallbackTimer?.cancel();
    _offlineFallbackTimer = Timer(const Duration(seconds: 6), () {
      if (!mounted || _pageLoaded || _showOffline) return;
      setState(() {
        _showLoading = false;
        _showOfflineLoading = false;
        _showOffline = true;
      });
    });
  }

  void _cancelOfflineFallback() {
    _offlineFallbackTimer?.cancel();
    _offlineFallbackTimer = null;
  }

  void _onReceivedError(
    InAppWebViewController controller,
    WebResourceRequest request,
    WebResourceError error,
  ) {
    if (request.isForMainFrame != true) return;
    if (error.type == WebResourceErrorType.CANCELLED) return;
    if (!mounted) return;
    final offline = !_online || _isOfflineError(error.type);
    setState(() {
      _mainFrameFailed = true;
      _pageLoaded = false;
      if (offline) {
        _online = false;
        _showOffline = false;
        if (_splashDone) {
          _showLoading = false;
          _showOfflineLoading = true;
        }
      } else {
        _showOffline = true;
        _showOfflineLoading = false;
        if (_splashDone) _showLoading = false;
      }
    });
    if (offline) _startOfflineFallback();
  }

  Future<NavigationActionPolicy?> _onNavigationAction(
    NavigationAction action,
  ) async {
    final uri = action.request.url;
    if (uri == null) return NavigationActionPolicy.ALLOW;
    final scheme = uri.scheme.toLowerCase();
    if (scheme == 'http' || scheme == 'https') {
      if (_isInternalHost(uri.host)) {
        // Android WebView cannot show PDF files. Open them in the phone's
        // browser so the user manual is readable instead of shared as a file.
        if (_isPdfUri(uri)) {
          await _openExternal(Uri.parse(uri.toString()));
          return NavigationActionPolicy.CANCEL;
        }
        return NavigationActionPolicy.ALLOW;
      }
      await _openExternal(Uri.parse(uri.toString()));
      return NavigationActionPolicy.CANCEL;
    }
    if (scheme == 'mailto' || scheme == 'tel' || scheme == 'sms') {
      await _openExternal(Uri.parse(uri.toString()));
      return NavigationActionPolicy.CANCEL;
    }
    if (scheme == 'about' || scheme == 'blob' || scheme == 'data') {
      return NavigationActionPolicy.ALLOW;
    }
    await _openExternal(Uri.parse(uri.toString()));
    return NavigationActionPolicy.CANCEL;
  }

  bool _isPdfUri(Uri uri) {
    return uri.path.toLowerCase().endsWith('.pdf');
  }

  Future<void> _openExternal(Uri uri) async {
    try {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      // No handler for this link on the device.
    }
  }

  Future<NativePalette> _readNativePalette() async {
    final fallbackBrightness = Theme.of(context).brightness;
    final controller = _controller;
    if (controller == null) return NativePalette.fallback(fallbackBrightness);
    try {
      const script = r'''
(function () {
  try {
    var root = document.documentElement;
    var style = getComputedStyle(root);
    function read(name) { return style.getPropertyValue(name).trim(); }
    return JSON.stringify({
      dark: root.dataset.theme === 'dark',
      skin: root.dataset.skin || 'classic',
      surface: read('--surface-elevated') || read('--surface-card'),
      text: read('--text-primary'),
      textSecondary: read('--text-secondary'),
      border: read('--border-subtle'),
      accent: read('--accent-primary'),
      accentStrong: read('--accent-strong'),
      accentBright: read('--accent-bright'),
      accentWeak: read('--accent-weak'),
      accentContrast: read('--accent-contrast'),
      overlay: read('--overlay')
    });
  } catch (e) {
    return '';
  }
})()
''';
      final raw = await controller.evaluateJavascript(source: script);
      if (raw is String && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map<String, dynamic>) {
          return NativePalette.fromWeb(decoded, fallbackBrightness);
        }
      }
    } catch (_) {
      // Fall back to the Flutter theme when the page is not ready.
    }
    return NativePalette.fallback(fallbackBrightness);
  }

  String _safeFileName(String rawName) {
    var name = rawName.replaceAll('\\', '/');
    final slash = name.lastIndexOf('/');
    if (slash >= 0) name = name.substring(slash + 1);
    name = name.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
    name = name.replaceAll(RegExp(r'^\.+'), '');
    if (name.length > 120) name = name.substring(name.length - 120);
    return name;
  }

  String _safeMimeType(String rawMime, String fileName) {
    final lower = fileName.toLowerCase();
    const byExtension = <String, String>{
      '.pdf': 'application/pdf',
      '.csv': 'text/csv',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.xls': 'application/vnd.ms-excel',
      '.json': 'application/json',
      '.txt': 'text/plain',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
    };
    for (final entry in byExtension.entries) {
      if (lower.endsWith(entry.key)) return entry.value;
    }
    final mime = rawMime.split(';').first.trim().toLowerCase();
    if (byExtension.values.contains(mime)) return mime;
    return 'application/octet-stream';
  }

  Future<File> _writeExportFile(String safeName, List<int> bytes) async {
    final directory = await getTemporaryDirectory();
    final file = File('${directory.path}/$safeName');
    await file.writeAsBytes(bytes, flush: true);
    return file;
  }

  Future<void> _shareSavedFile(File file, String mime, String safeName) async {
    if (!mounted) return;
    Rect? shareOrigin;
    if (Platform.isIOS) {
      final renderObject = context.findRenderObject();
      if (renderObject is RenderBox && renderObject.hasSize) {
        shareOrigin =
            renderObject.localToGlobal(Offset.zero) & renderObject.size;
      }
    }
    await Share.shareXFiles(
      <XFile>[XFile(file.path, mimeType: mime)],
      subject: safeName,
      sharePositionOrigin: shareOrigin,
    );
  }

  Future<void> _handleDownload(DownloadStartRequest request) async {
    try {
      final uri = Uri.parse(request.url.toString());
      final mimeType = (request.mimeType ?? '').toLowerCase();
      if (mimeType == 'application/pdf' || _isPdfUri(uri)) {
        // Open PDFs in the default browser/Chrome instead of sharing a file.
        await _openExternal(uri);
        return;
      }
      final client = HttpClient();
      final httpRequest = await client.getUrl(uri);
      try {
        final cookies = await CookieManager.instance().getCookies(
          url: request.url,
        );
        if (cookies.isNotEmpty) {
          httpRequest.headers.set(
            HttpHeaders.cookieHeader,
            cookies
                .map((cookie) => '${cookie.name}=${cookie.value}')
                .join('; '),
          );
        }
      } catch (_) {
        // Cookie lookup can fail on some platforms; the export still tries.
      }
      final response = await httpRequest.close();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw HttpException('Download failed: ${response.statusCode}');
      }
      final builder = BytesBuilder(copy: false);
      await for (final chunk in response) {
        builder.add(chunk);
      }
      client.close();
      final bytes = builder.takeBytes();
      if (bytes.isEmpty) throw const HttpException('Empty download');
      final fallbackName = uri.pathSegments.isNotEmpty
          ? uri.pathSegments.last
          : 'walletplanner-export';
      final rawName = (request.suggestedFilename ?? '').trim().isNotEmpty
          ? request.suggestedFilename!.trim()
          : fallbackName;
      final safeName = _safeFileName(rawName).isEmpty
          ? 'walletplanner-export'
          : _safeFileName(rawName);
      final declared = (request.mimeType ?? '').trim();
      final contentType = (response.headers.contentType?.mimeType ?? '').trim();
      final mime = _safeMimeType(
        declared.isNotEmpty && declared != 'application/octet-stream'
            ? declared
            : contentType,
        safeName,
      );
      final file = await _writeExportFile(safeName, bytes);
      await _shareSavedFile(file, mime, safeName);
    } catch (_) {
      if (!mounted) return;
      final palette = await _readNativePalette();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Could not download the file. Try again.',
            style: TextStyle(color: palette.text, fontWeight: FontWeight.w600),
          ),
          backgroundColor: palette.surface,
          elevation: 0,
          behavior: SnackBarBehavior.floating,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
            side: BorderSide(color: palette.border),
          ),
        ),
      );
    }
  }

  Future<void> _handleBack() async {
    final controller = _controller;
    if (controller != null && await controller.canGoBack()) {
      await controller.goBack();
      return;
    }
    if (!mounted) return;
    final palette = await _readNativePalette();
    if (!mounted) return;
    final exit = await showAppConfirmDialog(
      context,
      palette: palette,
      icon: Icons.power_settings_new_rounded,
      title: 'Close WalletPlanner?',
      message: 'Your data stays saved on this device.',
      cancelLabel: 'Stay',
      confirmLabel: 'Close',
    );
    if (exit == true && Platform.isAndroid) {
      await SystemNavigator.pop();
    }
  }

  Future<void> _retryLoad() async {
    _cancelOfflineFallback();
    setState(() {
      _mainFrameFailed = false;
      _showOffline = false;
      _showOfflineLoading = false;
      _showLoading = true;
      _pageLoaded = false;
      _splashDone = false;
      _splashKey++;
    });
    final controller = _controller;
    if (controller != null) {
      await controller.reload();
    }
  }

  Future<void> _scanOffline() async {
    setState(() {
      _offlineScanning = true;
      _offlineScan = null;
    });
    final result = await MrtNfcService.scanCard();
    if (!mounted) return;
    setState(() {
      _offlineScanning = false;
      _offlineScan = result;
    });
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final background = isDark
        ? const Color(0xFF0F1412)
        : const Color(0xFFF6F8F7);

    final overlayStyle = SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: isDark ? Brightness.light : Brightness.dark,
      statusBarBrightness: isDark ? Brightness.dark : Brightness.light,
      systemNavigationBarColor: background,
      systemNavigationBarIconBrightness: isDark
          ? Brightness.light
          : Brightness.dark,
    );

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: overlayStyle,
      child: PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (didPop) return;
          _handleBack();
        },
        child: Scaffold(
          backgroundColor: background,
          body: Stack(
            children: [
              InAppWebView(
                initialUrlRequest: URLRequest(url: WebUri(WebViewShell.appUrl)),
                initialUserScripts: UnmodifiableListView<UserScript>(
                  <UserScript>[_bridgeScript()],
                ),
                initialSettings: InAppWebViewSettings(
                  javaScriptEnabled: true,
                  domStorageEnabled: true,
                  databaseEnabled: true,
                  cacheEnabled: true,
                  cacheMode: CacheMode.LOAD_DEFAULT,
                  useShouldOverrideUrlLoading: true,
                  useOnDownloadStart: true,
                  supportMultipleWindows: true,
                  javaScriptCanOpenWindowsAutomatically: true,
                  allowsBackForwardNavigationGestures: true,
                  allowsLinkPreview: false,
                  mediaPlaybackRequiresUserGesture: true,
                  safeBrowsingEnabled: true,
                  verticalScrollBarEnabled: false,
                  useWideViewPort: true,
                  loadWithOverviewMode: true,
                  supportZoom: false,
                  builtInZoomControls: false,
                  displayZoomControls: false,
                  allowFileAccess: false,
                  allowContentAccess: true,
                  userAgent: Platform.isAndroid ? _mobileChromeUserAgent : null,
                ),
                onWebViewCreated: (controller) {
                  _controller = controller;
                  _registerNfcHandler(controller);
                  _registerClipboardHandler(controller);
                  _registerAuthHandler(controller);
                  _registerPushHandler(controller);
                  _registerOpenHandler(controller);
                  _registerDownloadHandler(controller);
                  _registerPdfHandler(controller);
                  _registerUpdateHandler(controller);
                },
                onLoadStop: _onLoadStop,
                onReceivedError: _onReceivedError,
                shouldOverrideUrlLoading: (controller, action) =>
                    _onNavigationAction(action),
                onDownloadStartRequest: (controller, request) {
                  _handleDownload(request);
                },
                onCreateWindow: (controller, action) async {
                  final uri = action.request.url;
                  if (uri == null) return false;
                  final raw = uri.toString().trim();
                  if (raw.isEmpty || raw == 'about:blank') return false;
                  final parsed = Uri.tryParse(raw);
                  if (parsed == null) return false;
                  if (_isInternalHost(parsed.host) && !_isPdfUri(parsed)) {
                    await controller.loadUrl(urlRequest: action.request);
                  } else {
                    await _openExternal(parsed);
                  }
                  return false;
                },
                onPermissionRequest: (controller, request) async {
                  if (request.origin.host.toLowerCase() ==
                          WebViewShell.allowedHost &&
                      request.resources.contains(
                        PermissionResourceType.CAMERA,
                      )) {
                    return PermissionResponse(
                      resources: request.resources,
                      action: PermissionResponseAction.GRANT,
                    );
                  }
                  return PermissionResponse(
                    resources: request.resources,
                    action: PermissionResponseAction.DENY,
                  );
                },
              ),
              Positioned.fill(
                child: AnimatedSwitcher(
                  duration: const Duration(milliseconds: 450),
                  switchInCurve: Curves.easeOut,
                  switchOutCurve: Curves.easeIn,
                  child: _showLoading
                      ? AnimatedSplash(
                          key: ValueKey('splash-$_splashKey'),
                          onFinished: _onSplashFinished,
                        )
                      : const SizedBox.shrink(),
                ),
              ),
              Positioned.fill(
                child: AnimatedSwitcher(
                  duration: const Duration(milliseconds: 300),
                  switchInCurve: Curves.easeOut,
                  switchOutCurve: Curves.easeIn,
                  child: _showOfflineLoading
                      ? const OfflineLoadingScreen(
                          key: ValueKey('offline-loading'),
                        )
                      : const SizedBox.shrink(),
                ),
              ),
              if (_showOffline && !_showLoading)
                Positioned.fill(
                  child: SafeArea(
                    child: OfflineScreen(
                      online: _online,
                      onRetry: _retryLoad,
                      onScanCard: _scanOffline,
                      scanning: _offlineScanning,
                      scanResult: _offlineScan,
                      scanSupported: Platform.isAndroid,
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
