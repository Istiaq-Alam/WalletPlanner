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
}
