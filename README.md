# PocketLedger

**PocketLedger** is an offline-first Progressive Web App (PWA) built for tracking pocket money, allowances, and personal monthly budgets. Designed with a mobile-first interface, it pairs zero-framework web speed on the frontend with edge persistence on Cloudflare.

---

## Features

- **Quick Pocket-Money Logging:** Add income, allowances, and daily cash expenses in a few taps.
- **Live Budget & Balance Tracking:** Monitor remaining pocket balance, category spending caps, and cashflow trends in real time.
- **Receipt & Attachment Storage:** Attach receipt photos or export data backups stored securely in object storage.
- **Offline-First PWA:** Installable on Android, iOS, and desktop with Service Worker asset caching and an IndexedDB background sync queue.
- **Custom Theme System:** Built with CSS Custom Properties for effortless light/dark mode and accent customization.

---

## Tech Stack

- **Frontend:** Vanilla HTML5, CSS3 (Grid, Flexbox, CSS Variables), Modular ES6+ JavaScript
- **Offline Layer:** Web App Manifest (`manifest.webmanifest`), Service Worker (`sw.js`), IndexedDB
- **Backend / API:** Cloudflare Workers (`/api/*`)
- **Database:** Cloudflare D1 (SQLite at the edge)
- **File Storage:** Cloudflare R2 (receipts, images, and exports)

---

## Project Structure

```text
pocketledger/
├── migrations/
│   └── 0001_init.sql          # Cloudflare D1 database schema
├── public/
│   ├── css/
│   │   ├── theme.css          # Color, typography, and spacing tokens
│   │   └── app.css            # Layout and mobile-first component styles
│   ├── js/
│   │   ├── api.js             # REST client for /api/* endpoints
│   │   ├── db-offline.js      # IndexedDB cache and offline sync queue
│   │   ├── router.js          # Client-side view routing
│   │   └── views/             # Modular screen components
│   ├── index.html             # App shell with safe-area viewport support
│   ├── manifest.webmanifest   # PWA install metadata
│   └── sw.js                  # Service Worker caching & offline sync
├── src/
│   └── worker.js              # Cloudflare Worker API & R2 file handlers
└── wrangler.jsonc             # Cloudflare Workers, D1, and R2 bindings
```

---

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- A [Cloudflare](https://dash.cloudflare.com/) account with Wrangler CLI authenticated

### 1. Install Dependencies

```bash
npm install
```

### 2. Provision Cloudflare D1 & R2

```bash
npx wrangler login
npx wrangler d1 create pocketledger-db
npx wrangler r2 bucket create pocketledger-storage
```

Copy the generated `database_id` into `wrangler.jsonc` under `d1_databases`.

### 3. Run Database Migrations

```bash
# Apply schema locally for development
npx wrangler d1 migrations apply pocketledger-db --local

# Apply schema to production D1
npx wrangler d1 migrations apply pocketledger-db --remote
```

### 4. Start Local Development

```bash
npx wrangler dev
```

Open `http://localhost:8787` in your browser to test the PWA, local D1 database, and R2 storage endpoints.

### 5. Deploy to Cloudflare

```bash
npx wrangler deploy
```

---

## API Overview

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/transactions` | List pocket-money income and expense entries |
| `POST` | `/api/transactions` | Create a new transaction |
| `PUT` | `/api/transactions/:id` | Update an existing transaction |
| `DELETE` | `/api/transactions/:id` | Delete a transaction |
| `GET` | `/api/budgets` | Fetch active budget limits and remaining balances |
| `POST` | `/api/files/upload` | Upload a receipt or attachment to Cloudflare R2 |
| `GET` | `/api/files/:key` | Retrieve a stored file from Cloudflare R2 |

---

## License

MIT
