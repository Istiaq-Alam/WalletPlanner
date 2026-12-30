import Flutter
import UIKit
import UserNotifications
import FirebaseCore

private var notificationDelegate: WalletPlannerNotificationDelegate?

private final class WalletPlannerNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
  var onTap: ((String) -> Void)?

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    if #available(iOS 14.0, *) {
      completionHandler([.banner, .sound, .badge])
    } else {
      completionHandler([.alert, .sound, .badge])
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    if let url = response.notification.request.content.userInfo["url"] as? String,
       !url.isEmpty {
      onTap?(url)
    }
    completionHandler()
  }
}

@main
@objc class AppDelegate: FlutterAppDelegate {
  private var clipboardChannel: FlutterMethodChannel?
  private var pastePill: UIButton?
  private var pasteHideWork: DispatchWorkItem?
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    GeneratedPluginRegistrant.register(with: self)
    if Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil,
       FirebaseApp.app() == nil {
      FirebaseApp.configure()
    }

    let delegate = WalletPlannerNotificationDelegate()
    notificationDelegate = delegate
    UNUserNotificationCenter.current().delegate = delegate

    if let controller = window?.rootViewController as? FlutterViewController {
      let channel = FlutterMethodChannel(
        name: "dev.pages.walletplanner/notify",
        binaryMessenger: controller.binaryMessenger
      )
      delegate.onTap = { url in
        channel.invokeMethod("onNotificationTap", arguments: url)
      }
      let clipChannel = FlutterMethodChannel(
        name: "dev.pages.walletplanner/clipboard",
        binaryMessenger: controller.binaryMessenger
      )
      self.clipboardChannel = clipChannel
      clipChannel.setMethodCallHandler { [weak self] call, result in
        self?.handleClipboardCall(call, result: result)
      }
      channel.setMethodCallHandler { call, result in
        if call.method == "show" {
          let args = call.arguments as? [String: Any]
          let title = args?["title"] as? String ?? ""
          let body = args?["body"] as? String ?? ""
          let url = args?["url"] as? String ?? ""
          let content = UNMutableNotificationContent()
          content.title = title
          content.body = body
          content.sound = .default
          content.userInfo = ["url": url]
          let request = UNNotificationRequest(
            identifier: UUID().uuidString,
            content: content,
            trigger: nil
          )
          UNUserNotificationCenter.current().add(request) { error in
            if let error = error {
              result(FlutterError(code: "notify_failed", message: error.localizedDescription, details: nil))
            } else {
              result(true)
            }
          }
        } else {
          result(FlutterMethodNotImplemented)
        }
      }
    }

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  /// Privacy-first clipboard bridge. Reads metadata first; raw text is only
  /// read when JS asks once per foreground open or the user taps the pill.
  private func handleClipboardCall(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    let pasteboard = UIPasteboard.general
    switch call.method {
    case "checkClipMeta":
      result([
        "supported": true,
        "platform": "ios",
        "hasPlainText": pasteboard.hasStrings,
        "isSensitive": false,
        "changeCount": pasteboard.changeCount,
        "clipToken": "\(pasteboard.changeCount)",
        "requiresPasteControl": true,
      ])
    case "readClipText":
      if pasteboard.hasStrings {
        let text = String((pasteboard.string ?? "").prefix(1200))
        result(["ok": !text.isEmpty, "text": text])
      } else {
        result(["ok": false, "text": ""])
      }
    case "clearClipboard":
      pasteboard.items = []
      result(true)
    case "showPastePill":
      let args = call.arguments as? [String: Any]
      let label = args?["label"] as? String ?? "Copied text found — Tap to scan"
      DispatchQueue.main.async { [weak self] in
        self?.showPastePill(label: label)
      }
      result(true)
    case "hidePastePill":
      DispatchQueue.main.async { [weak self] in
        self?.hidePastePill()
      }
      result(true)
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func showPastePill(label: String) {
    hidePastePill()
    guard let window = self.window else { return }
    let bottomInset = window.safeAreaInsets.bottom
    let height: CGFloat = 44
    let width = min(window.bounds.width - 32, 320)
    let pill = UIButton(type: .system)
    pill.setTitle(label, for: .normal)
    pill.setTitleColor(.white, for: .normal)
    pill.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
    pill.backgroundColor = UIColor(red: 0.027, green: 0.541, blue: 0.431, alpha: 1)
    pill.layer.cornerRadius = height / 2
    pill.frame = CGRect(
      x: (window.bounds.width - width) / 2,
      y: window.bounds.height - bottomInset - 96 - height,
      width: width,
      height: height
    )
    pill.autoresizingMask = [.flexibleTopMargin, .flexibleLeftMargin, .flexibleRightMargin]
    pill.addTarget(self, action: #selector(pastePillTapped), for: .touchUpInside)
    window.addSubview(pill)
    pastePill = pill
    let work = DispatchWorkItem { [weak self] in self?.hidePastePill() }
    pasteHideWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: work)
  }

  @objc private func pastePillTapped() {
    let text = String((UIPasteboard.general.string ?? "").prefix(1200))
    hidePastePill()
    if !text.isEmpty {
      clipboardChannel?.invokeMethod("onPasteSms", arguments: ["text": text])
    }
  }

  private func hidePastePill() {
    pasteHideWork?.cancel()
    pasteHideWork = nil
    pastePill?.removeFromSuperview()
    pastePill = nil
  }
}
