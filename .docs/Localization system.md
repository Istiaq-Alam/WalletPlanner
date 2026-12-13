You are a Senior Frontend & Localization (i18n) Engineer working on the **WalletPlanner** Progressive Web App (`webapp/`).

Your task is to design and implement a complete, extensible **Bangla (`bn`) and English (`en`) Localization System** across the entire WalletPlanner web application, with a clean **Language Switcher inside Settings**—architected so additional languages can be added in the future simply by dropping in a new locale file.

Preserve 100% of WalletPlanner's zero-framework Vanilla HTML5, CSS3, and ES6+ JavaScript architecture (`type="module"`), integer minor-unit math (`amount_minor`), Mint-Emerald fintech theme (`./DESIGN.md` & `public/css/theme.css`), offline IndexedDB storage (`public/js/db-offline.js`), and Cloudflare Workers/D1/R2 sync (`src/worker.js`).

---

### STEP 1: Modular & Extensible i18n Core (`public/js/i18n.js` & `public/js/locales/`)
Create a clean, scalable localization architecture ready for future languages:
1. **Language Registry (`public/js/i18n.js`):**
   - Export `SUPPORTED_LANGUAGES`:
     ```js
     export const SUPPORTED_LANGUAGES = [
       { code: 'en', name: 'English', nativeName: 'English', dir: 'ltr', numberLocale: 'en-US' },
       { code: 'bn', name: 'Bengali', nativeName: 'বাংলা', dir: 'ltr', numberLocale: 'bn-BD' },
     ];
     ```
   - Read and persist the active language in `pl_settings.lang` (`getSettings().lang || 'en'`).
   - Implement `setLanguage(code)`:
     - Validates `code` against `SUPPORTED_LANGUAGES`, saves `{ lang: code }` via `saveSettings()`, updates `document.documentElement.lang = code` and `document.documentElement.dir = langMeta.dir`, translates static shell elements via `applyTranslations(document)`, dispatches `window.dispatchEvent(new CustomEvent('pl:lang-changed', { detail: { lang: code } }))`, and refreshes the active route (`refresh()`).
   - Implement `t(key, params = {})`:
     - Resolves dot-separated keys (e.g., `t('dashboard.yourBalance')`, `t('budgets.leftToSpend')`) from the active language dictionary (`en` or `bn`), automatically falling back to `en` if a key is missing, and interpolating `{variable}` placeholders (converting numbers to localized digits when `lang === 'bn'`).
   - Implement `localizeDigits(value)` & `normalizeDigits(input)`:
     - `localizeDigits(strOrNum)`: Converts ASCII digits `0-9` to Bengali digits `০-৯` when `lang === 'bn'` (keeping `en` unchanged).
     - `normalizeDigits(str)`: Converts Bengali digits `০-৯` back to ASCII `0-9` inside numeric parsers (`parseAmountToMinor`) so users typing Bangla numbers on a Bangla keyboard parse cleanly with zero errors.
   - Implement `translateCategoryName(category)` & `translateWalletName(wallet)`:
     - Maps built-in seeded category IDs (`cat_salary`, `cat_pocket`, `cat_allowance`, `cat_gift_in`, `cat_food`, `cat_groceries`, `cat_transport`, `cat_school`, `cat_fun`, `cat_health`, `cat_shopping`, `cat_savings`) and default wallet ID (`wal_cash` / `wal_*_cash`) to localized Bangla/English names while keeping user-created custom category/wallet names intact.

2. **Complete Translation Dictionaries (`public/js/locales/en.js` & `public/js/locales/bn.js`):**
   - Create complete, natural, everyday Bangla translations (not robotic word-for-word machine text) and matching English strings organized by namespace:
     - `common`: App name, Save (`সংরক্ষণ করুন`), Cancel (`বাতিল`), Delete (`মুছুন`), Edit (`সম্পাদনা`), Add (`যোগ করুন`), Close (`বন্ধ করুন`), Back (`পিছনে`), Search (`অনুসন্ধান`), Loading (`লোড হচ্ছে`), Confirm (`নিশ্চিত করুন`), Today (`আজ`), Yesterday (`গতকাল`), currency/amount labels.
     - `nav`: Home (`হোম`), Budget (`বাজেট`), Insights (`বিশ্লেষণ`), Activity (`লেনদেন`), Settings (`সেটিংস`), Add transaction (`লেনদেন যোগ করুন`).
     - `sync`: Synced (`সিঙ্ক হয়েছে`), Offline (`অফলাইন`), Syncing (`সিঙ্ক হচ্ছে...`), Pending (`{count}টি অপেক্ষমাণ`), Sync now (`এখনই সিঙ্ক করুন`), On device (`ডিভাইসে সংরক্ষিত`).
     - `onboarding`: All 3 welcome slides, step indicators, Skip (`এড়িয়ে যান`), Continue (`চালিয়ে যান`), Start tracking (`হিসাব শুরু করুন`).
     - `dashboard`: Your balance (`আপনার ব্যালেন্স`), Income (`আয়`), Expense (`ব্যয়`), Monthly Budget (`মাসিক বাজেট`), Spent (`খরচ`), Left (`বাকি`), Safe to spend (`নিরাপদে খরচযোগ্য`), My Goals (`আমার লক্ষ্যসমূহ`), Add your first goal (`আপনার প্রথম লক্ষ্য যোগ করুন`), Save for something meaningful (`গুরুত্বপূর্ণ কিছুর জন্য সঞ্চয় করুন`), Add Goal (`লক্ষ্য যোগ করুন`), Recent Transaction (`সাম্প্রতিক লেনদেন`), View All (`সব দেখুন`).
     - `transactions`: Activity / Ledger (`লেনদেনের তালিকা`), Search placeholder, All (`সব`), Income (`আয়`), Expense (`ব্যয়`), Filters (`ফিল্টার`), Wallet (`ওয়ালেট`), Category (`ক্যাটাগরি`), Date range (`তারিখের সীমা`), Empty states, Delete confirmation.
     - `entry`: Add Transaction (`নতুন লেনদেন`), Edit Transaction (`লেনদেন সম্পাদনা`), Amount (`পরিমাণ`), Note (`নোট / বিবরণ`), Date (`তারিখ`), Receipt photo (`রসিদের ছবি`), Upload receipt (`রসিদ আপলোড করুন`), Validation errors.
     - `budgets`: Budgets (`বাজেট`), Left to spend (`খরচের জন্য বাকি`), Spent (`খরচ হয়েছে`), Monthly (`মাসিক বাজেট`), Categories (`ক্যাটাগরিসমূহ`), Add New (`নতুন যোগ করুন`), Set Budget (`বাজেট নির্ধারণ`), Over budget (`বাজেট অতিক্রম করেছে`), Repeat every month (`প্রতি মাসে পুনরাবৃত্তি`).
     - `analytics`: Insights (`আর্থিক বিশ্লেষণ`), Total Income (`মোট আয়`), Total Expense (`মোট ব্যয়`), Period filters (`এই মাস`, `গত মাস`, `৩ মাস`, `এই বছর`), Category Breakdown (`ক্যাটাগরি ভিত্তিক খরচ`), Monthly Cashflow (`মাসিক আয়-ব্যয়`).
     - `settings`: Settings (`সেটিংস`), Language (`ভাষা`), Select Language (`ভাষা নির্বাচন করুন`), Money (`অর্থ ও মুদ্রা`), Monthly Income (`মাসিক আয়`), Currency (`মুদ্রা`), Appearance (`থিম ও রূপ`), Theme (`থিম` — `অটো`, `লাইট`, `ডার্ক`), Accent (`অ্যাকসেন্ট রঙ`), Wallets (`ওয়ালেটসমূহ`), Categories (`ক্যাটাগরিসমূহ`), Recurring (`পুনরাবৃত্ত লেনদেন`), Data & Backup (`ডেটা ও ব্যাকআপ`), Export JSON (`ব্যাকআপ এক্সপোর্ট`), Import JSON (`ব্যাকআপ ইম্পোর্ট`), Export CSV (`CSV এক্সপোর্ট`), Delete all data (`সব ডেটা মুছুন`), Cloud Sync (`ক্লাউড সিঙ্ক`), About (`সম্পর্কে`).
     - `auth` & `admin` (if those views exist in `public/js/views/`): Sign In (`লগইন`), Create Account (`অ্যাকাউন্ট তৈরি করুন`), Switch Account (`অ্যাকাউন্ট পরিবর্তন`), Admin Console (`অ্যাডমিন প্যানেল`), Sign Out (`লগআউট`).

---

### STEP 2: Localized Date, Number & Currency Formatting (`public/js/ui.js`)
Update `public/js/ui.js` so formatting respects the active language (`getSettings().lang`):
1. **`fmtMoney(minor, options)`**:
   - Uses `bn-BD` numbering when `lang === 'bn'` so currency amounts render with clean Bangla digits (e.g., `৳১৫,০০০.০০` or `$১,২৫০.০০`) while still respecting the user's chosen currency code (`BDT`, `USD`, `INR`, etc.).
2. **`fmtDate(ms, style)` & `fmtDayLabel(ms)` & Month Names**:
   - Format dates and month labels using `bn-BD` when `lang === 'bn'` (e.g., `ডিসেম্বর ২০২৬`, `১৩ ডিসে`, `আজ`, `গতকাল`) and `en-US` when `lang === 'en'`.
3. **`parseAmountToMinor(text)`**:
   - Call `normalizeDigits(text)` before stripping non-numeric characters so both `1500` and `১৫০০` convert accurately to integer minor units.

---

### STEP 3: Typography & Zero-Flash Boot (`public/index.html` & `public/css/theme.css`)
1. **Prevent Flash of Untranslated Text (`public/index.html`):**
   - In the inline `<head>` boot script that reads `localStorage.pl_settings`, immediately set `document.documentElement.lang = raw.lang || 'en';`.
   - Add `data-i18n`, `data-i18n-aria`, and `data-i18n-placeholder` attributes to static shell elements in `public/index.html` (topbar buttons, bottom navigation tab labels `Home`, `Budget`, `Insights`, `Activity`, FAB `aria-label`, skip link).
   - Call `applyTranslations(document)` on startup in `public/js/app.js` and whenever `pl:lang-changed` fires.
2. **Crisp Bangla Typography (`public/css/theme.css`):**
   - Include `'Hind Siliguri'` (via Google Fonts `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Hind+Siliguri:wght@400;500;600;700&display=swap">`) alongside `'Manrope'` and system Bengali fallbacks (`'Noto Sans Bengali', 'SolaimanLipi', 'Kalpurush', sans-serif`) in `--font-sans`.
   - Add `[lang='bn']` typographic adjustments (`--lh-body: 1.58; --lh-tight: 1.25;`) so Bengali matras and vowel signs never clip inside buttons, pills, or headings.

---

### STEP 4: Language Switcher in Settings (`public/js/views/settings.js`)
1. **Add Language Option at the Top of Settings:**
   - Inside `public/js/views/settings.js`, add a dedicated **Language / ভাষা** setting row (styled with a `40px × 40px` teal `#078A6E` globe/language rounded-square icon tile matching `./DESIGN.md`) showing:
     - Title: `t('settings.language')` (`Language` / `ভাষা`)
     - Subtitle: `English · বাংলা`
     - Current value badge: active language's `nativeName` (`English` or `বাংলা`) + right chevron.
2. **Interactive Language Selection Sheet (`openLanguageSheet`):**
   - Tapping the Language row opens a smooth slide-up bottom sheet (`openSheet`) rendering all entries from `SUPPORTED_LANGUAGES` (`English` and `বাংলা (Bengali)`).
   - Selecting a language immediately calls `setLanguage(code)`, closes the sheet, shows a localized toast (`Language changed to English` / `ভাষা বাংলায় পরিবর্তন করা হয়েছে`), and re-renders the entire UI and bottom navigation bar instantaneously without requiring a page reload.
3. **Optional Quick Language Pill on Onboarding (`public/js/views/onboarding.js`):**
   - Add a compact `EN | বাংলা` pill toggle in the top header of `onboarding.js` (next to Skip) so new users can also choose Bangla before completing onboarding.

---

### STEP 5: Translate All Views & Update Service Worker (`public/js/views/*.js` & `public/sw.js`)
1. Replace all hardcoded English UI strings across:
   - `public/js/views/dashboard.js`
   - `public/js/views/budgets.js`
   - `public/js/views/analytics.js` (including chart labels, `Income`/`Expense` toggle pills, and localized Y/X axis numbers)
   - `public/js/views/transactions.js`
   - `public/js/views/entry-sheet.js` (including localized keypad digits `০-৯` in `bn` mode while emitting ASCII digits to the amount buffer)
   - `public/js/views/settings.js`
   - `public/js/views/onboarding.js`
   - `public/js/views/not-found.js`
   - `public/js/views/auth.js` and `public/js/views/admin.js` (if present)
   - `public/js/app.js` (sync chip labels `"Synced"`, `"Offline"`, `"Syncing"`, `"N pending"`).
2. **Service Worker Offline Cache (`public/sw.js`):**
   - Bump `VERSION` (e.g., `'wallet-planner-v11'`) and add `/js/i18n.js`, `/js/locales/en.js`, and `/js/locales/bn.js` to the `SHELL` precache list so switching between English and Bangla works offline.

---

### VERIFICATION CHECKLIST
1. Verify zero syntax or ES module import errors across `public/js/**/*.js`.
2. Open Settings -> Language, switch from **English** to **বাংলা**, and confirm:
   - Topbar, bottom navigation tabs, dashboard cards, budgets, charts, activity list, modals, toasts, dates, and numbers switch immediately to Bangla.
   - Reloading the page preserves Bangla from the first paint with no flash of English.
   - Switching back to **English** restores every string and number cleanly.
   - Offline mode (via DevTools -> Offline) still switches between Bangla and English seamlessly.