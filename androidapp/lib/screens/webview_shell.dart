import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../services/mrt_nfc_service.dart';
import '../widgets/animated_splash.dart';
import '../widgets/offline_screen.dart';

/// Full-screen WebView host for the WalletPlanner PWA.
///
/// The page loads from [appUrl]. The native FeliCa bridge is injected only on
/// [allowedHost], so other pages never see `window.WalletPlannerNFC`.
class WebViewShell extends StatefulWidget {
  const WebViewShell({super.key});

  static const String appUrl = 'https://walletplanner.pages.dev/';
  static const String allowedHost = 'walletplanner.pages.dev';

  @override
  State<WebViewShell> createState() => _WebViewShellState();
}

class _WebViewShellState extends State<WebViewShell> {
  InAppWebViewController? _controller;
  StreamSubscription<List<ConnectivityResult>>? _connectivitySub;
  StreamSubscription<Map<String, dynamic>>? _passiveSub;

  bool _online = true;
  bool _showOffline = false;
  bool _showLoading = true;
  bool _mainFrameFailed = false;
  bool _pageLoaded = false;
  bool _splashDone = false;
  int _splashKey = 0;
  bool _offlineScanning = false;
  Map<String, dynamic>? _offlineScan;

  static const String _mobileChromeUserAgent =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

  @override
  void initState() {
    super.initState();
    _initConnectivity();
    _passiveSub = MrtNfcService.onPassiveCardScanned.listen(
      _dispatchPassiveCard,
    );
  }

  Future<void> _initConnectivity() async {
    try {
      final current = await Connectivity().checkConnectivity();
      if (mounted) _online = !current.contains(ConnectivityResult.none);
      _connectivitySub = Connectivity().onConnectivityChanged.listen((results) {
        if (!mounted) return;
        setState(() => _online = !results.contains(ConnectivityResult.none));
      });
    } catch (_) {
      _online = true;
    }
  }

  @override
  void dispose() {
    _connectivitySub?.cancel();
    _passiveSub?.cancel();
    super.dispose();
  }

  bool _isAllowedHost(WebUri? uri) {
    return uri != null && uri.host.toLowerCase() == WebViewShell.allowedHost;
  }

  bool _isInternalHost(String host) {
    final value = host.toLowerCase();
    return value == WebViewShell.allowedHost ||
        value == 'google.com' ||
        value.endsWith('.google.com') ||
        value.endsWith('.googleusercontent.com') ||
        value.endsWith('.gstatic.com');
  }

  /// Origin-locked JavaScript bridge. `allowedOriginRules` limits injection to
  /// the production host, and the JavaScript checks the host again as a guard.
  UserScript _bridgeScript() {
    final android = Platform.isAndroid;
    final source =
        '''
(function () {
  if (window.location.host !== '${WebViewShell.allowedHost}') return;
  // The Android app shows its own native splash, so skip the web splash.
  try { sessionStorage.setItem('wp_splash', '1'); } catch (e) {}
  try {
    if (document.documentElement) document.documentElement.setAttribute('data-native-app', 'true');
  } catch (e) {}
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
    // WebView calls onLoadStop after its own error page too. Keep the native
    // offline card on screen when the main document failed.
    if (_mainFrameFailed) return;
    setState(() {
      _showOffline = false;
      _pageLoaded = true;
    });
    _maybeHideSplash();
    if (Platform.isAndroid && _isAllowedHost(url)) {
      await MrtNfcService.setPassiveScan(true);
    }
  }

  void _onSplashFinished() {
    if (!mounted) return;
    _splashDone = true;
    _maybeHideSplash();
  }

  void _maybeHideSplash() {
    if (!mounted) return;
    if (_pageLoaded && _splashDone && _showLoading) {
      setState(() => _showLoading = false);
    }
  }

  void _onReceivedError(
    InAppWebViewController controller,
    WebResourceRequest request,
    WebResourceError error,
  ) {
    if (request.isForMainFrame != true) return;
    if (error.type == WebResourceErrorType.CANCELLED) return;
    if (!mounted) return;
    setState(() {
      _mainFrameFailed = true;
      _showOffline = true;
      _showLoading = false;
      _pageLoaded = false;
    });
  }

  Future<NavigationActionPolicy?> _onNavigationAction(
    NavigationAction action,
  ) async {
    final uri = action.request.url;
    if (uri == null) return NavigationActionPolicy.ALLOW;
    final scheme = uri.scheme.toLowerCase();
    if (scheme == 'http' || scheme == 'https') {
      if (_isInternalHost(uri.host)) return NavigationActionPolicy.ALLOW;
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

  Future<void> _openExternal(Uri uri) async {
    try {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      // No handler for this link on the device.
    }
  }

  Future<void> _handleDownload(DownloadStartRequest request) async {
    try {
      final uri = Uri.parse(request.url.toString());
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
      final builder = BytesBuilder(copy: false);
      await for (final chunk in response) {
        builder.add(chunk);
      }
      final bytes = builder.takeBytes();
      final directory = await getTemporaryDirectory();
      final fallbackName = uri.pathSegments.isNotEmpty
          ? uri.pathSegments.last
          : 'walletplanner-export';
      final rawName = (request.suggestedFilename ?? '').trim().isNotEmpty
          ? request.suggestedFilename!.trim()
          : fallbackName;
      final safeName = rawName.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
      final file = File(
        '${directory.path}/${safeName.isEmpty ? 'walletplanner-export' : safeName}',
      );
      await file.writeAsBytes(bytes, flush: true);
      if (!mounted) return;
      await Share.shareXFiles(<XFile>[
        XFile(file.path, mimeType: request.mimeType),
      ], subject: safeName);
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Could not download the file. Try again.'),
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
    final exit = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Close WalletPlanner?'),
        content: const Text('Your data stays saved on this device.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Stay'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Close'),
          ),
        ],
      ),
    );
    if (exit == true) {
      await SystemNavigator.pop();
    }
  }

  Future<void> _retryLoad() async {
    setState(() {
      _mainFrameFailed = false;
      _showOffline = false;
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
                },
                onLoadStart: (controller, url) {
                  if (mounted && _mainFrameFailed) {
                    setState(() => _mainFrameFailed = false);
                  }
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
                  if (_isInternalHost(uri.host)) {
                    await controller.loadUrl(urlRequest: action.request);
                  } else {
                    await _openExternal(Uri.parse(uri.toString()));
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
                  child: _showLoading && !_showOffline
                      ? AnimatedSplash(
                          key: ValueKey('splash-$_splashKey'),
                          onFinished: _onSplashFinished,
                        )
                      : const SizedBox.shrink(),
                ),
              ),
              if (_showOffline)
                Positioned.fill(
                  child: SafeArea(
                    child: OfflineScreen(
                      online: _online,
                      onRetry: _retryLoad,
                      onScanCard: _scanOffline,
                      scanning: _offlineScanning,
                      scanResult: _offlineScan,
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
