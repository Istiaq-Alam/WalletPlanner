# WalletPlanner Guide for Walletner

This guide is curated from the WalletPlanner user manual PDFs and the live app screens. Walletner uses it to answer app-usage questions without sending the whole manual on every turn.

## App overview and home

<!-- id: app-overview -->
Keywords EN: overview, home, dashboard, bottom navigation, tabs, add button, fab, tour, install, swipe
Keywords BN: ওভারভিউ, হোম, ড্যাশবোর্ড, নেভিগেশন, ট্যাব, যোগ করুন, ট্যুর, ইনস্টল, সোয়াইপ

WalletPlanner is an offline-first money diary for pocket money, allowances and small monthly budgets. The bottom bar has Home, Budget, Insights, Activity and a centre `+` button for adding an entry. Home shows the balance hero card, this month's income and expense, the monthly budget strip, goals, family or trip shortcuts when available, and recent activity. You can hide or show the balance with the eye button. Tap the arrows on the month pill to review another month. Swipe left or right between the four tabs, pull down at the top to sync, or press and hold a row for quick actions. The guided tour can be replayed from Settings. WalletPlanner can be installed on a phone home screen as a standalone app; the landing page `/info` explains Android and iPhone install steps.

## Getting started and safe to spend

<!-- id: getting-started -->
Keywords EN: start, getting started, safe to spend, balance, month, income, expense, first entry, hide balance, total
Keywords BN: শুরু, নিরাপদ খরচ, ব্যালেন্স, মাস, আয়, খরচ, প্রথম এন্ট্রি, ব্যালেন্স লুকান, মোট

Home shows your total balance across main cash, bank, mobile wallet and other non-card wallets. Metro/MRT cards and card wallets stay separate from the main balance. Safe to spend takes your available balance (or the month cap when it is lower), spreads it across the days left in the month, and updates after every entry. If the wallet balance is zero, it can use your monthly income setting or this month's recorded income as the plan. The eye icon hides amounts for privacy. The month arrows let you look back at earlier months. To start, add income and expenses with the `+` button, set a month budget in Budget, and optionally set a monthly savings target in Settings. New entries save on this device first, so the app keeps working with no connection.

## Transactions, receipts and activity

<!-- id: transactions-receipts -->
Keywords EN: transaction, entry, add expense, add income, transfer, receipt, photo, keypad, note, edit, delete, search, filter, activity
Keywords BN: লেনদেন, এন্ট্রি, খরচ যোগ, আয় যোগ, ট্রান্সফার, রসিদ, ছবি, ক্যালকুলেটর, নোট, এডিট, মুছুন, খুঁজুন, ফিল্টার, কার্যকলাপ

Tap the centre `+` button to open Add transaction. Choose Personal or a family option, then choose Expense, Income or Transfer. Use the built-in keypad (it supports simple `+` and `-` calculations), pick a category and wallet, set the date, and add an optional title and receipt photo. Save writes the entry locally and syncs it later. WalletPlanner blocks an expense that would take a wallet below zero. Activity lists income, expenses and transfers with search by title or note, type filters and ledger filters (Personal, Family, Transfers). Tap an entry to edit it, change its receipt, or delete it. Swipe or long-press rows for quick actions where available. MRT card rides and top-ups appear in Activity, and card wallets stay in the separate card ledger. Labels use the current language and Bengali digits when বাংলা is selected.

## Wallets, balances and transfers

<!-- id: wallets-transfers -->
Keywords EN: wallet, cash, bkash, nagad, bank, card, balance, default wallet, transfer, fee, currency, multi currency, opening balance
Keywords BN: ওয়ালেট, ক্যাশ, বিকাশ, নগদ, ব্যাংক, কার্ড, ব্যালেন্স, ডিফল্ট ওয়ালেট, ট্রান্সফার, ফি, মুদ্রা, ওপেনিং ব্যালেন্স

Manage wallets in Settings → Wallets. WalletPlanner supports cash, bKash, Nagad, bank and card accounts, each with its own balance, colour, optional account details and currency. A wallet can hold a different currency, but totals only add entries in the base currency. Set one wallet as the default for new entries. A wallet balance equals its opening balance plus income minus expenses, adjusted for transfers and linked goal contributions. Wallet-to-wallet transfers move money between two wallets of the same currency, with an optional fee; they are not counted as new income or expense. Add wallet opening balances carefully so totals match reality. Deleting a wallet keeps its past transactions in the ledger, so historical activity is not lost. Cash, bKash and bank wallets count in your main balance; card and Metro wallets are kept separate.

## Budgets and budget alerts

<!-- id: budgets-alerts -->
Keywords EN: budget, month budget, category cap, limit, alert, over budget, near limit, 80, 85, repeat every month, safe to spend
Keywords BN: বাজেট, মাসের বাজেট, ক্যাটাগরি সীমা, সীমা, সতর্কতা, বাজেট ছাড়িয়ে, সীমার কাছে, ৮০, ৮৫, প্রতি মাসে, নিরাপদ খরচ

Open Budget from the bottom bar or the Home budget strip. Set an overall month budget and optional per-category caps for expense categories. Turn on Repeat every month to apply the overall budget to new months automatically; category caps apply to their selected month. Progress bars show how much of each cap is used, and a warning appears as a cap nears its limit (about 85% and above) or goes over. The Budget Alerts area on Insights shows local warnings for an over-budget month, categories near or over their caps, or a healthy status when everything is on track. This area is now the Walletner Budget Alert AI card, which still shows local alerts instantly offline. Safe to spend uses the lower of your real balance or the remaining month cap, divided by days left. If you remove a month budget, future calculations fall back to your wallet balance.

## Goals and recurring entries

<!-- id: goals-recurring -->
Keywords EN: goal, savings target, contribute, withdraw, auto save, recurring, repeat, bill, salary, pause, monthly, weekly, yearly, daily
Keywords BN: লক্ষ্য, সঞ্চয়ের লক্ষ্য, জমা, উত্তোলন, অটো সেভ, পুনরাবৃত্ত, রিপিট, বিল, বেতন, বিরতি, মাসিক, সাপ্তাহিক, বার্ষিক, দৈনিক

Goals are saving targets with a name, target amount, target date and optional wallet link. Add money with Contribute or take money back with Withdraw; goal entries update the goal progress and, when linked to a wallet, adjust that wallet balance. A goal can be marked complete or edited from Home. Link a goal to a wallet in the base currency and set Monthly auto-save to move a fixed amount from that wallet on the first day of each month until the target is reached. Recurring entries in Settings cover rent, bills, subscriptions, allowances and salary. Choose Every month, Every week, Every year or Every day, set a start date and optional end conditions, and WalletPlanner posts due occurrences automatically, including after being offline. Pause a recurring template to skip posting; resuming starts again from today. Recurring entries appear in Activity like normal transactions.

## Insights, charts and what stands out

<!-- id: insights-standout -->
Keywords EN: insights, analytics, chart, trend, spline, donut, category breakdown, what stands out, total standout, previous month, report, savings target, card trend
Keywords BN: বিশ্লেষণ, চার্ট, প্রবণতা, গ্রাফ, ডোনাট, ক্যাটাগরি, যা চোখে পড়ে, মোট সারসংক্ষেপ, আগের মাস, রিপোর্ট, সঞ্চয় লক্ষ্য, কার্ডের প্রবণতা

Insights has period chips for This month, Last month, 3 months and This year. The compact hero shows your balance; stat cards show total income and expense; the interactive spline chart switches between income and expense and can be dragged or inspected with arrow keys. Card trend is a separate chart for card wallets and stays apart from the main trend. Category breakdown shows a donut and top categories. Budget Alerts was replaced by the Walletner Budget Alert AI card, which opens the Walletner chat page. The Monthly savings target card tracks saved amount against your target and gives advice. What stands out lists plain-language observations for the current period. When you select Last month (a completed month), the separate observations are replaced by one Total standout card with the month's totals and the full summary list. The section resets for the new month automatically; an Ask Walletner chip opens the assistant.

## Metro / MRT card and NFC

<!-- id: mrt-metro-card -->
Keywords EN: mrt, metro, rapid pass, rapidpass, nfc, card, scan, flip, double tap, top up, recharge, fare, trip, balance, card number
Keywords BN: এমআরটি, মেট্রো, র‍্যাপিড পাস, এনএফসি, কার্ড, স্ক্যান, ফ্লিপ, ডাবল ট্যাপ, টপ আপ, রিচার্জ, ভাড়া, ট্রিপ, ব্যালেন্স, কার্ড নম্বর

WalletPlanner supports Dhaka MRT Card and Rapid Pass Card. On Home, double-tap the Balance card to flip it and reveal the Metro card; double-tap again or use the controls to flip back. Add a card with NFC scan on supported phones, or use manual setup to enter the card name, pass type, opening balance and optional card number. The last four digits of the card number show on the card and in the wallet details after a scan saves them. The Metro card balance is kept apart from your main total balance. Tapping a card on the back of the phone in NFC mode imports new ride fares; card fare logs sync without duplicating rides. Top-ups appear as Card income on the card and Card Insights graph, while the source wallet (Cash, bKash, etc.) keeps its expense. Top-ups and rides appear in Activity; the fare calculator logs a ride between stations. Use the wallet reconnect/reconcile action if the card balance needs a manual correction.

## WalletFamily

<!-- id: wallet-family -->
Keywords EN: family, walletfamily, household, shared wallet, invite code, members, roles, owner, admin, mirror, family budget, family insights, family export
Keywords BN: পরিবার, ওয়ালেটফ্যামিলি, সংসার, শেয়ার্ড ওয়ালেট, আমন্ত্রণ কোড, সদস্য, ভূমিকা, মালিক, অ্যাডমিন, ফ্যামিলি বাজেট, ফ্যামিলি বিশ্লেষণ, এক্সপোর্ট

WalletFamily is a WalletPremium Bundle feature for sharing household money. Open Family from Settings or Home. Create a family with a name, base currency and optional monthly budget, or join with a six-character invite code from the owner. Members have roles and permissions; the owner and admins manage invites, members and family settings. Family entries support shared expenses, income and member-to-member transfers, with each member keeping their own wallet ledger in sync without double counting. The family feed lists shared entries; Insights shows monthly totals and category breakdown; Members shows invite codes, roles and statuses. When a family plan expires, past entries and insights stay visible but new entries are locked until renewal. Owners can export family data as CSV, Excel or PDF and can delete the family; deletion removes its shared records for every member and cannot be undone. WalletFamily is included in WalletPremium Bundle.

## WalletTrip

<!-- id: wallet-trip -->
Keywords EN: trip, wallettrip, group trip, tour, members, trip budget, chat, expiry, archive, pdf report, email, delete trip, join code, moderator
Keywords BN: ট্রিপ, ওয়ালেটট্রিপ, গ্রুপ ট্রিপ, ভ্রমণ, ট্যুর, সদস্য, ট্রিপ বাজেট, চ্যাট, মেয়াদ, আর্কাইভ, পিডিএফ রিপোর্ট, ইমেইল, ট্রিপ মুছুন, জয়েন কোড, মডারেটর

WalletTrip is a WalletPremium Bundle feature for planning a group trip. Create a trip with dates, currency and budget, or join with a code or link. The trip has its own home, budget, ledger, members, chat and reports. Members can add shared expenses and income with receipts; the budget page shows the trip budget, cash and card pools, category progress and charts, and members see balances and per-head payment status. Chat is real-time with online status and push alerts; the trip head/moderator manages entries and members. When the valid-until date passes, the trip becomes read-only, a PDF report is emailed to every member, and the trip is archived 24 hours later. Archived trips stay readable in the trip list and ledger; only a moderator can delete them early, otherwise they are removed automatically 30 days after archiving. Export the tour sheet as PDF or Excel. Paid plans include a monthly trip quota.

## Sync, offline mode and devices

<!-- id: sync-offline -->
Keywords EN: sync, offline, online, outbox, queue, backup, cloud, device, conflict, reconnect, pull to sync, last sync, account
Keywords BN: সিঙ্ক, অফলাইন, অনলাইন, আউটবক্স, সারি, ব্যাকআপ, ক্লাউড, ডিভাইস, দ্বন্দ্ব, পুনঃসংযোগ, সিঙ্ক টানুন, শেষ সিঙ্ক, অ্যাকাউন্ট

WalletPlanner is offline-first: every account has its own IndexedDB database on the device, and every change is written there first and added to an outbox. When you are online, the app pushes queued changes and pulls newer rows from your account. Sync runs on start, on reconnect, when the tab regains focus, every 60 seconds, when you tap the sync icon in the top bar, and when you pull down at the top of a page. The top bar shows the sync state; the app shows a message when changes are waiting or offline. Failed uploads stay queued safely and retry later. Two accounts on the same device keep separate databases, so signing into another account never shows the first account's ledger. Your data is also stored on the device for offline use, and you can export a backup at any time. Sync needs an internet connection and a valid signed-in session.

## Backup, export and import

<!-- id: backup-export -->
Keywords EN: backup, export, import, json, csv, excel, pdf, report, download, data, restore, merge
Keywords BN: ব্যাকআপ, এক্সপোর্ট, আমদানি, জেসন, সিএসভি, এক্সেল, পিডিএফ, রিপোর্ট, ডাউনলোড, ডাটা, পুনরুদ্ধার, মার্জ

Open Settings → Data to manage your records. Export backup downloads all local records as a JSON file; Import backup reads a WalletPlanner JSON backup and merges rows by id. Export opens the report choices: a CSV file with separate wallet and card tables, an Excel file with separate wallet and card sheets, and a PDF report with charts, insights and tables. The PDF report opens a print/save-as-PDF view or downloads a PDF depending on the browser. Export reports use the transactions saved on this device; some exports need an internet connection. Family data can be exported separately from the family export sheet (CSV, Excel, PDF), and WalletTrip has its own PDF/Excel tour sheet. Export a backup before clearing local data. Delete all data removes local records and settings from this device; it does not delete an account on the server.

## Themes, skins and accessibility

<!-- id: themes-skins -->
Keywords EN: theme, dark mode, light mode, auto, skin, classic, glass, liquid glass, vertex, accent colour, background, performance mode, contrast
Keywords BN: থিম, ডার্ক মোড, লাইট মোড, অটো, স্কিন, ক্লাসিক, গ্লাস, লিকুইড গ্লাস, ভার্টেক্স, অ্যাকসেন্ট রঙ, ব্যাকগ্রাউন্ড, পারফরম্যান্স মোড, কনট্রাস্ট

Settings → Appearance controls the look. Theme can be Auto (follows your device), Light or Dark. Theme style offers Classic (mint cards), Glass (frosted translucent panels over a blue-purple field) and Vertex (blueprint grid with monospace figures). Glass supports a custom background photo, stored on this device, and uses denser translucent fills on phones to keep navigation smooth. Every theme style lets you pick an accent colour from a palette or a custom hex code for buttons, links and highlights; the accent is stored on this device only. Performance mode in Settings can be Auto, Full or Low; Low reduces blur, motion and background effects on slower devices. All screens use accessible touch targets, bold readable numbers and reduced-motion support. Theme colours also update the browser bar. If text is hard to read in a theme, switch between Light and Dark or choose a higher-contrast theme style.

## Language and digits

<!-- id: language -->
Keywords EN: language, english, bangla, bengali, translate, digits, বাংলা, locale, font, switch language
Keywords BN: ভাষা, ইংরেজি, বাংলা, অনুবাদ, অঙ্ক, ডিজিট, লোকেল, ফন্ট, ভাষা বদলান

WalletPlanner supports English and বাংলা. Change the language in Settings → Language, or during sign-in. The app updates labels, categories, wallet type names and messages immediately without reloading the page, and the choice is remembered on this device. When বাংলা is active, numbers and dates use Bengali digits and the Bangla font loads automatically. You can type amounts with Bengali digits (০-৯) or English digits; both are normalized before saving. Amounts use the currency of their wallet and the current language's number format. The landing page and legal pages have their own English/বাংলা switch. Walletner answers in the language selected in the app; ask in English or Bengali and it replies in the same language used for the conversation.

## Account, sign-in and deletion

<!-- id: account-auth -->
Keywords EN: account, sign in, sign up, login, password, forgot password, reset password, otp, code, google, session, sign out, delete account, email, security, admin
Keywords BN: অ্যাকাউন্ট, সাইন ইন, সাইন আপ, লগইন, পাসওয়ার্ড, পাসওয়ার্ড ভুলে, রিসেট, ওটিপি, কোড, গুগল, সেশন, সাইন আউট, অ্যাকাউন্ট মুছুন, ইমেইল, নিরাপত্তা, অ্যাডমিন

Create an account with email and password (at least 8 characters); WalletPlanner emails a six-digit code that is valid for 10 minutes to verify the address. If Google sign-in is configured for the build, continue with Google from the sign-in screen. Sign in on another device with the same email and password; sessions expire and show a friendly prompt when you need to sign in again. Forgot password sends a reset code; resetting signs out other sessions. Your local device keeps a password check so saved accounts can be unlocked offline. Sign out keeps this account's entries on the device and lets you switch accounts; each account has its own ledger. Delete my account in Settings sends a six-digit email code, then permanently removes your account, wallets, entries, budgets, goals and receipts after you confirm. Administrators can review users, orders, mail status and cleanup from the separate /admin console.

## Installation, notifications and support

<!-- id: notifications-install -->
Keywords EN: install, pwa, home screen, android, iphone, ios, notification, reminder, push, update, tour, help, support, offline install
Keywords BN: ইনস্টল, পিডব্লিউএ, হোম স্ক্রিন, অ্যান্ড্রয়েড, আইফোন, নোটিফিকেশন, রিমাইন্ডার, পুশ, আপডেট, ট্যুর, সাহায্য, সাপোর্ট

WalletPlanner is a PWA: install it from your browser's menu on Android/desktop, or use Share → Add to Home Screen on iPhone Safari. The `/info` page has device-specific install steps and a QR code. The app runs standalone, keeps working offline and shows an update prompt when a new version is ready. Enable notifications in Settings to get budget insight reminders and trip chat alerts; notification times can be set in Settings, and the admin may set global times. On first login a guided tour introduces the balance card, goals, settings, Metro card, NFC, adding entries and the other tabs; replay it from Settings. The top bar sync button retries sync; pull down at the top of a page also syncs. The account menu opens your profile, switch account, install/about links and sign out.

## Walletner AI assistant

<!-- id: walletner-ai -->
Keywords EN: walletner, ai, assistant, chat, premium, budget plan, can i afford, what stands out, quota, limit, offline alerts, natural language, add transaction from chat
Keywords BN: ওয়ালেটনার, এআই, সহকারী, চ্যাট, প্রিমিয়াম, বাজেট প্ল্যান, আমি কি সামর্থ্য রাখি, যা চোখে পড়ে, কোটা, সীমা, অফলাইন সতর্কতা, স্বাভাবিক ভাষা, চ্যাট থেকে লেনদেন

Walletner is your personal budget AI assistant, included in WalletPremium Bundle. Open it from the Walletner Budget Alert AI card on Insights or the Ask Walletner chip. You can type in English or বাংলা: ask for a monthly budget plan, a 50/30/20 split, ways to cut spending, whether you can afford a purchase, or an explanation of a budget alert. Walletner can also propose income/expense entries and budget caps from natural language, including several entries in one message; proposals appear as confirmation cards where you can edit the amount, wallet, category, date and note before confirming. Nothing is saved until you confirm, and confirmed entries use the normal local ledger with balance checks and sync. Walletner answers app-usage questions from this manual and stays on budgeting, expenses, income, wallets, goals, financial planning and WalletPlanner help; it politely refuses unrelated topics. To protect the free daily AI allowance, every account has 15 AI calls per day (resets 00:00 UTC / 6:00 AM Bangladesh time), a short burst cooldown, and a global daily circuit breaker. When offline or capped, the card still shows local budget alerts and the chat keeps old messages readable with a manual Add Entry shortcut.
