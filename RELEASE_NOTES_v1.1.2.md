# WalletPlanner v1.1.2

Release date: 19 December 2026

This update brings WalletTrip groups, real chat notifications, the new WalletPremium member page, and cleaner trip insights.

## What's new

### WalletTrip groups
- Shared trip wallet with ledger, budget, insights, members, settlement and category budgets.
- Create trips, invite members with a code or email, add guests, and set payment status.
- New trip onboarding tour for first-time members.
- Group chat with live messages, photos, replies, online status and message delete for the sender.
- Chat input now keeps focus after sending, so the keyboard stays open on mobile and desktop.
- Trip reports can be downloaded as PDF or Excel.

### Trip insights
- Cash pool and Card / Digital pool charts are now hourly line charts with In and Out lines.
- Points use transaction timestamps from the trip start date to the trip end date.
- Steep expense points make it easy to see when spending increased.

### Notifications
- The Settings switch is now a general **Notifications** switch. It turns all app notifications on or off.
- Added **Generate notification** to send a test notification to this device.
- New app releases send a push notification to enabled users. Tap it on mobile to open the update prompt.
- Group chat now sends real Android and iOS push notifications.
- Mobile devices register automatically for chat alerts after notification permission is allowed.
- Chat notifications no longer depend on the Insights notifications switch.
- When the app is open, chat messages show a real system notification instead of only an in-app message.
- Tapping a notification opens the related trip.
- iOS push support is added for devices with Firebase and APNs configured.

### WalletPremium
- Paid users and users with admin Free Premium access now see a separate WalletPremium member page.
- The member page shows a compact welcome card with the WalletPlanner app icon in gold, active plan, included features, membership status and validity.
- Added the bottom Close button back to the member page.
- Fixed the plan label so WalletPremium Bundle shows correctly.
- Admin Free Premium switch turns on premium access for all users.

### Downloads and exports
- Android and iOS app downloads and exports now use a shared file download path.
- PDF export creates a real PDF file.
- Backup, CSV, Excel and PDF success messages now appear only after the download starts.
- Android APK update download uses the native installer when available.

### Email and account
- OTP and trip invite emails now include a subject and plain-text body to reduce spam filtering.
- Admin can resend verification mail and manually verify an account.
- Added admin controls for global notification times and notification test.
- Added admin toggle for free premium access.

### Fixes and polish
- Budget and Members tabs no longer show the trip hero balance card.
- Budget ring and cash/card pool charts use clearer colors.
- Trip chat has a back button that returns to the trip page.
- Trip head can edit the trip from the trip list.
- Trip list amounts show as whole numbers.
- Only the sender can delete their own chat message.
- Only the trip creator can delete a trip transaction.
- Chat notification badge and unread states update correctly.
- Compact trip tour card and button text no longer overflows.

## Android build
- Version: 1.1.2 (build 15)
- File: `WalletPlanner.Release.v1.1.2.apk` (arm64 only)
- AAB: `WalletPlanner.Release.v1.1.2.aab`

## Notes
- Old 32-bit Android phones and x86 emulators cannot install the arm64 APK.
- After installing, allow notification permission to receive chat alerts.
- iPhone push notifications need Firebase `GoogleService-Info.plist`, an APNs key, and Push Notifications capability in Xcode.
