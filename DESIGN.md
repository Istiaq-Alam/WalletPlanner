# WalletPlanner — Design System & UI Architecture (`DESIGN.md`)

> **Visual Direction:** Mint-Emerald Fintech & Personal Ledger  
> **Reference Aesthetic:** Clean, airy off-white canvas paired with vibrant emerald-to-deep-teal gradient hero surfaces, soft hairline-bordered white cards, vivid rounded-square category/setting icon tiles, and tactile micro-interactions.  
> **Architecture Constraint:** Zero-framework Vanilla HTML5, CSS3 (Custom Properties, Grid, Flexbox), and ES6+ JavaScript modules (`type="module"`), offline-first IndexedDB + Cloudflare Workers/D1/R2.

---  

## 1. Color System & Tokens (`public/css/theme.css`)

### 1.1 Light Mode Palette (Default — Extracted from Reference UI)

| Token | Value | Usage |
| :--- | :--- | :--- |
| `--bg-primary` | `#F6F8F7` | Main viewport canvas background (cool mint-tinted alabaster) |
| `--bg-sunken` | `#EDF1EF` | Topbar icon pills, segmented control tracks, subtle wells |
| `--surface-card` | `#FFFFFF` | Primary cards, transaction rows, bottom navigation bar |
| `--surface-elevated` | `#FFFFFF` | Modals, slide-up bottom sheets, floating tooltips |
| `--surface-muted` | `#F1F5F3` | Hover states, secondary button backgrounds, inactive chart tracks |
| `--accent-primary` | `#078A6E` | Active nav icons, primary interactive teal, ring strokes, links |
| `--accent-strong` | `#056B55` | Pressed button states, dark teal chart tooltips |
| `--accent-bright` | `#00C698` | Gradient start stop on hero cards, active tabs, FAB, and progress rings |
| `--accent-gradient` | `linear-gradient(135deg, #00C698 0%, #059B7B 55%, #06735B 100%)` | Hero balance cards, active segmented pill, center FAB, donut ring |
| `--accent-weak` | `#E7F6F2` | Soft mint fill for `+ Add Goal`, `Add New`, `Set Budget`, and edit pills |
| `--accent-contrast` | `#FFFFFF` | Text and icons placed on `--accent-primary` or `--accent-gradient` |
| `--income-color` | `#16A34A` | Positive transaction amounts (`+Tk15,000`), income trend indicators |
| `--income-bright` | `#6EE7B7` | Income downward arrow badge inside dark teal hero card |
| `--income-weak` | `#E8F8EE` | Soft green tint for income icon containers |
| `--expense-color` | `#E53935` | Spent amounts (`Spent: Tk0`), expense chart line/tooltip, overspent alerts |
| `--expense-weak` | `#FDECEC` | Soft coral-red tint for expense icon containers |
| `--warning-color` | `#F59E0B` | Near-limit budget warnings (`>85%`) and offline/pending sync dots |
| `--warning-weak` | `#FEF5E6` | Warning banner surface |
| `--danger-color` | `#DC2626` | Destructive delete buttons and hard budget overruns |
| `--text-primary` | `#1E2422` | Primary headings, card titles, hero numeric figures |
| `--text-secondary` | `#64706B` | Subtitles, metadata labels, helper copy |
| `--text-tertiary` | `#949E9A` | Inactive bottom tabs, axis labels, placeholder text |
| `--border-subtle` | `#E8ECEA` | `1px` card outlines, hairline list dividers |
| `--border-strong` | `#D3DDD8` | Dashed empty-state borders, active input borders |
| `--overlay` | `rgba(17, 24, 21, 0.45)` | Backdrop behind bottom sheets and modals |

### 1.2 Dark Mode Palette (`[data-theme='dark']` Parity)

| Token | Value | Usage |
| :--- | :--- | :--- |
| `--bg-primary` | `#0F1412` | Deep forest-slate canvas |
| `--bg-sunken` | `#161D1A` | Topbar pills, segmented control tracks |
| `--surface-card` | `#19211E` | Elevated dark cards and tab bar |
| `--surface-elevated` | `#202A26` | Slide-up sheets and floating tooltips |
| `--surface-muted` | `#232E2A` | Secondary buttons and hover fills |
| `--accent-primary` | `#14B892` | High-contrast emerald-teal interactive accent |
| `--accent-gradient` | `linear-gradient(135deg, #0BB58C 0%, #067D63 58%, #045443 100%)` | Hero card and active pill gradient |
| `--accent-weak` | `#16362E` | Soft dark-mint pill background |
| `--text-primary` | `#F1F5F3` | Primary crisp off-white text |
| `--text-secondary` | `#9EABA5` | Secondary metadata text |
| `--text-tertiary` | `#6E7B75` | Muted labels and inactive icons |
| `--border-subtle` | `#26312D` | Subtle dark card borders |
| `--border-strong` | `#34423D` | Strong borders |

### 1.3 Category & Settings Tile Palette (Vivid Rounded-Square Icons)
Used for `40px–46px` rounded-square (`border-radius: 11px`) icon tiles with `#FFFFFF` inner SVG icons:
- **Teal (`#078A6E`)**: Language, General, Savings
- **Vivid Blue (`#1971C2`)**: Currency, Salary, Transport
- **Warm Orange (`#F76707`)**: Bills, Food & Dining, Rate/Backup
- **Coral Red (`#FA5252`)**: Education, Health, Security
- **Amber Gold (`#F59E0B`)**: Crown/Pro Badge, Fun & Games, Feedback
- **Slate Navy (`#2B3445`)**: Version, System, Archive

---

## 2. Typography & Numeric Hierarchy

- **Primary Font Family**: `'Manrope', 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif`
- **Tabular Numerals**: Mandatory `font-variant-numeric: tabular-nums;` on all monetary values, chart axes, budget counters, and keypad displays so animated counters never jitter horizontally.

| Role | Token | Size | Weight | Line Height | Tracking |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **App Bar Title** | `--fs-app-title` | `22px` | `800` | `1.2` | `-0.02em` |
| **Hero Balance Figure** | `--fs-hero` | `36px` | `800` | `1.1` | `-0.025em` |
| **Hero Decimal Suffix** | `.hero-decimals` | `24px` | `700` | `1.1` | `-0.01em` |
| **Ring Center Figure** | `--fs-ring` | `28px` | `800` | `1.15` | `-0.02em` |
| **Section Heading** | `--fs-section` | `18px` | `700` | `1.25` | `-0.01em` |
| **Card Title / Amount** | `--fs-md` | `16px` | `700` | `1.35` | `0` |
| **Body / Button Label** | `--fs-sm` | `14px` | `600` | `1.45` | `0` |
| **Metadata / Subtitle** | `--fs-xs` | `13px` | `500` | `1.4` | `0` |
| **Bottom Tab / Axis** | `--fs-2xs` | `11px` | `600` | `1.2` | `0.01em` |

---

## 3. Elevation, Radii & Spacing Scale

- **Spacing Scale**: `4px` (`--space-1`), `8px` (`--space-2`), `12px` (`--space-3`), `16px` (`--space-4`), `20px` (`--space-5`), `24px` (`--space-6`), `32px` (`--space-7`).
- **Border Radii**:
  - `--radius-xs`: `8px` (Chart tooltip pills, small badges)
  - `--radius-sm`: `11px` (Category & Settings icon tiles, secondary pill buttons)
  - `--radius-md`: `16px` (Standard cards, transaction rows, summary stat tiles)
  - `--radius-lg`: `20px` (Hero balance cards, budget ring card, chart card, settings group card)
  - `--radius-sheet`: `24px 24px 0 0` (Slide-up bottom sheets)
  - `--radius-pill`: `999px` (Month selector pills, segmented controls, circular icon buttons)
- **Shadows**:
  - `--shadow-card`: `0 2px 10px rgba(17, 24, 21, 0.03)`
  - `--shadow-hero`: `0 12px 28px rgba(6, 115, 91, 0.24)`
  - `--shadow-fab`: `0 8px 22px rgba(7, 138, 110, 0.36)`
  - `--shadow-tabbar`: `0 -4px 20px rgba(17, 24, 21, 0.04)`
  - `--shadow-sheet`: `0 -12px 40px rgba(17, 24, 21, 0.16)`

---

## 4. Screen-by-Screen Component Blueprint

### 4.1 Global Shell (`index.html`)
1. **Top App Bar (`height: 60px` + `env(safe-area-inset-top)`)**:
   - **Left**: Bold title `"WalletPlanner"` (or dynamic view header; shows `← Settings` back button on `/settings`).
   - **Right**: Four `36px × 36px` circular icon action pills (`gap: 8px`):
     1. **Wallets / Accounts Badge**: Warm amber-gold circle (`#FFF4E5`, icon `#F59E0B`) — opens Wallet switcher/manager.
     2. **Sync Status Pill**: Soft neutral circle (`#EDF1EF`) with status badge dot (live sync/offline status).
     3. **Quick Currency / Recurring Shortcut**: Teal-tinted circle (`#E7F6F2`, icon `#078A6E`).
     4. **Settings Gear**: Soft neutral circle (`#EDF1EF`, icon `#7A8580`) — navigates to `/settings`.
2. **Bottom Navigation Bar (`height: 68px` + `env(safe-area-inset-bottom)`)**:
   - Fixed bottom bar (`#FFFFFF`, `border-top: 1px solid #EDF1EF`, `--shadow-tabbar`), centered max-width `560px` on tablet/desktop.
   - **5-Slot Grid (`1fr 1fr 72px 1fr 1fr`)**:
     - **Home** (`/`): House icon (`#078A6E` filled when active, `#A6AFAC` outline when inactive).
     - **Budget** (`/budgets`): Pie-dollar chart icon.
     - **Center FAB (`58px × 58px`)**: Elevated `-18px` above the bar, `--accent-gradient` background, `3px solid var(--surface-card)` halo ring, white `+` icon (`26px`). Opens `entry-sheet.js`.
     - **Insights** (`/analytics`): 3-bar analytics icon.
     - **Activity** (`/transactions`): Ledger/list icon.

### 4.2 Home Dashboard (`views/dashboard.js`)
1. **Hero Balance Card**:
   - Background `--accent-gradient`, `border-radius: 20px`, `padding: 20px`, `--shadow-hero`.
   - **Top Row**:
     - Left: Outlined translucent month pill (`December`, `rgba(255,255,255,0.14)`, `border: 1px solid rgba(255,255,255,0.45)`, `border-radius: 999px`) — tapping opens month picker or cycles months.
     - Right: Circular glass button (`34px`, `rgba(255,255,255,0.2)`) with Eye / Eye-Off icon to mask/unmask balance (`Tk 15,000.00` ↔ `Tk******`).
   - **Center Hero Display**:
     - Label `"Your balance"` (`14px`, `rgba(255,255,255,0.88)`).
     - Animated count-up balance `"Tk 15,000.00"` (`36px` bold white, decimal part `.00` at `24px`).
   - **Bottom Split Row** (`border-top: 1px solid rgba(255,255,255,0.2)`, `padding-top: 14px`, `margin-top: 16px`, 2 columns with `1px solid rgba(255,255,255,0.25)` vertical center divider):
     - **Left (Income)**: `32px` glass circle with `#6EE7B7` downward arrow, label `"Income"`, value `"Tk15,000"`.
     - **Right (Expense)**: `32px` glass circle with `#FCA5A5` upward arrow, label `"Expense"`, value `"Tk0"`.
2. **Monthly Budget Strip Card**:
   - White card (`border-radius: 16px`, `1px solid #E8ECEA`, `padding: 14px 16px`), clickable to `/budgets`.
   - Left: `44px` dark teal circle (`#078A6E`) containing crisp white pie-dollar icon.
   - Middle: `"Monthly Budget"` (`16px` bold `#1E2422`) + `"Spent: "` (`#64706B`) + `"Tk0"` (`#E53935` bold) + `"/Tk6,000"` (`#64706B`).
   - Right: `"Tk6,000"` (`16px` bold `#1E2422`) + `" left"` (`13px` `#64706B`).
3. **My Goals Section (Surfacing `goals` & `goal_details` IndexedDB/D1 tables)**:
   - Section title: `"My Goals"` (`18px` bold).
   - **Empty State Card**: White card (`border-radius: 18px`, `padding: 28px 20px`, centered), `42px` teal bullseye-arrow SVG icon, `"Add your first goal"` (`17px` bold), `"Save for something meaningful"` (`14px` muted), and full-width soft mint button (`background: #E7F6F2`, `color: #078A6E`, `height: 46px`, `border-radius: 12px`, `"+ Add Goal"`).
   - **Populated State**: Horizontal/stacked goal cards showing goal icon, title, saved vs. target (`Tk4,500 / Tk15,000`), animated mint-emerald progress bar, and quick `"+ Contribute"` button.
4. **Recent Transaction Section**:
   - Header: `"Recent Transaction"` (`18px` bold) + `"View All >"` (`14px` `#3C4642`, routes to `/transactions`).
   - Transaction cards: White rounded cards (`border-radius: 16px`, `padding: 14px 16px`, `margin-bottom: 10px`), `44px` rounded-square category icon container (`border-radius: 12px`), title (`16px` bold), formatted date (`13px` `#949E9A`), and right-aligned colored amount (`+Tk15,000` in `#16A34A` or `-Tk250` in `#E53935`).

### 4.3 Budget Screen (`views/budgets.js`)
1. **Circular Budget Ring Card**:
   - White card (`border-radius: 20px`, `1px solid #E8ECEA`, `padding: 20px`).
   - Top-left: Outlined teal pill button (`border: 1.5px solid #078A6E`, `border-radius: 999px`, calendar icon + `"Dec ▾"`).
   - Top-right: Circular mint edit icon button (`36px`, `#E7F6F2`, pencil icon `#078A6E`) — opens Set Monthly Budget sheet.
   - Center: `210px × 210px` SVG circular ring (`stroke-width: 22`, track `#EDF1EF`, active stroke `url(#emeraldGrad)` with `stroke-linecap: round`). Inside ring: `#078A6E` wallet icon, `"Tk6,000"` (`28px` bold), `"Left to spend"` (`13px` `#949E9A`).
   - Bottom 2-column footer: Left `"Spent"` (`#949E9A`) / `"Tk0"` (`18px` bold `#E53935`); Right `"Monthly"` (`#949E9A`) / `"Tk6,000"` (`18px` bold `#1E2422`).
2. **Categories Header & Split Pill Button**:
   - Left: `"Categories"` (`18px` bold).
   - Right: Signature split pill button — `34px` solid `#078A6E` circle with white `+` overlapping a `#E7F6F2` pill `"Add New"` (`color: #078A6E`, `font-weight: 700`).
3. **Category Budget Cards**:
   - Individual white cards (`border-radius: 16px`, `padding: 16px`, `margin-bottom: 12px`).
   - Left `46px × 46px` vivid solid rounded-square icon (`border-radius: 12px`), category title (`16px` bold), budget cap (`Tk0` or `Tk2,000`), right-aligned `"Set Budget"` mint pill button (`#E7F6F2`, `#078A6E`), and bottom `"Spent: Tk0"` + slim animated progress bar when a cap is set.

### 4.4 Insights Screen (`views/analytics.js`)
1. **Compact Gradient Hero Balance Card**:
   - `--accent-gradient` rounded card (`border-radius: 20px`, `padding: 20px`).
   - Top row: `"Your balance"` on left; translucent outlined pill `"December 2026"` with calendar icon on right.
   - Center: `"Tk15,000.00"` (`34px` bold white).
2. **Dual Summary Stat Cards**:
   - 2-column grid (`gap: 12px`):
     - **Total Income Card**: White card (`border-radius: 16px`), green downward arrow (`#16A34A`), `"Total Income"` (`12px` muted), `"Tk15,000"` (`18px` bold).
     - **Total Expense Card**: White card (`border-radius: 16px`), red upward arrow (`#E53935`), `"Total Expense"` (`12px` muted), `"Tk0"` (`18px` bold).
3. **Interactive Spline Area Chart Card**:
   - White card (`border-radius: 20px`, `padding: 16px`).
   - **Segmented Control (`Income` | `Expense`)**: Full-width `#F1F5F3` pill container (`border-radius: 12px`, `padding: 4px`). Active tab fills with `--accent-gradient` (for Income) or coral-red gradient (for Expense) with white bold text.
   - **Interactive SVG Spline Chart**:
     - Smooth cubic-bezier SVG `<path>` with vertical linear-gradient area fill underneath.
     - Horizontal dashed gridlines (`#EDF1EF`) and Y-axis ticks (`0`, `3k`, `6k`, `9k`, `13k`, `16k`, `19k`).
     - Interactive pointer/touch scrubbing across X-axis day ticks: highlights the selected day with a soft vertical gradient column, active ring marker dot, and floating dark-teal (`#078A6E`) or crimson (`#E53935`) value pill (`Tk15,000`) above the point.
   - Below the spline chart card: Category Breakdown Donut card (preserving WalletPlanner's category insights in the new visual theme).

### 4.5 Settings Screen (`views/settings.js`)
- Top bar with `←` back arrow + `"Settings"` (`22px` bold).
- Grouped white card (`border-radius: 20px`, `1px solid #E8ECEA`) with `1px solid #F1F4F3` row dividers.
- Each setting row features a `40px × 40px` solid vivid rounded-square icon (`border-radius: 10px`, white SVG icon), bold title (`15px`), current value or subtitle, and right chevron `>`.
- Preserves all WalletPlanner settings (Currency, Monthly Income, Theme Auto/Light/Dark, Wallets, Categories, Recurring Entries, Goals, JSON/CSV Export & Import, Cloudflare Sync) organized cleanly into grouped white icon-tile cards.

---

## 5. Motion & Micro-Interaction Choreography

All animations MUST use GPU-composited properties (`transform`, `opacity`, `stroke-dashoffset`) and respect `@media (prefers-reduced-motion: reduce)`.

1. **View Transitions**: Incoming views enter with `opacity: 0 → 1` and `translateY(10px) → 0` over `320ms cubic-bezier(0.22, 1, 0.36, 1)`.
2. **Staggered List & Card Cascade**: Cards and `.tx-row` items stagger with `animation-delay: calc(var(--i, 0) * 35ms)` (`max 280ms`).
3. **Animated Numeric Counters (`animateCountUp`)**: Hero balances, ring remaining figures, and summary totals count smoothly from `0` (or previous value) to target over `550ms` using `requestAnimationFrame` with ease-out quartic easing.
4. **Privacy Mask Toggle**: Tapping the hero eye icon smoothly blurs/scales (`filter: blur(4px); opacity: 0.4` → crisp `Tk******`) over `180ms`.
5. **SVG Donut & Progress Bar Draw**: Budget ring `stroke-dashoffset` animates from full circumference (`2 * π * r`) to target offset over `750ms cubic-bezier(0.22, 1, 0.36, 1)`. Horizontal progress bars animate `transform: scaleX(0) → scaleX(var(--p))` with `transform-origin: left`.
6. **Chart Tab Morph & Scrubbing**: Switching between `Income` and `Expense` smoothly slides the segmented pill thumb and animates the SVG spline path (`stroke-dashoffset` draw-in + vertical area fade). Pointer/touch movement snaps the tooltip pill smoothly (`transition: transform 120ms ease-out`).
7. **Tactile Press & Sheet Physics**:
   - All buttons/cards have `:active { transform: scale(0.975); transition: transform 100ms ease; }`.
   - Center FAB scales `1.06` on hover and rotates `+` slightly (`rotate(90deg)`) while opening the slide-up entry sheet (`translateY(100%) → 0` over `340ms cubic-bezier(0.32, 0.72, 0, 1)`).

---

## 6. Responsive Breakpoints

- **Mobile (`< 640px`)**: Full-bleed single-column layout (`padding: 16px`), sticky top bar, fixed bottom 5-slot navigation bar with elevated center `+` FAB, full-width slide-up bottom sheets with `env(safe-area-inset-bottom)`.
- **Tablet (`640px – 1023px`)**: Centered `640px` app container with subtle side breathing room, 2-column goal/budget cards, centered modal sheets (`border-radius: 24px`).
- **Desktop (`>= 1024px`)**: Centered `960px` two-column adaptive layout on Home (`60%` main column + `40%` sticky Goals & Budget summary column) and centered `680px` single-column focus layout on Budget, Insights, and Settings, with a sleek floating dock bottom navigation bar (`max-width: 480px`, `bottom: 16px`, `border-radius: 999px`).