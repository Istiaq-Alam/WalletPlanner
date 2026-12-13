/**
 * WalletPlanner API — Cloudflare Worker
 *
 * Routes (all under /api):
 *   GET    /api/health
 *   GET    /api/categories              POST /api/categories
 *   PUT    /api/categories/:id          DELETE /api/categories/:id
 *   GET    /api/transactions            POST /api/transactions
 *   PUT    /api/transactions/:id        DELETE /api/transactions/:id
 *   GET    /api/budgets                 POST /api/budgets
 *   PUT    /api/budgets/:id             DELETE /api/budgets/:id
 *   GET    /api/budget-details          POST /api/budget-details
 *   PUT    /api/budget-details/:id      DELETE /api/budget-details/:id
 *   GET    /api/goals                   POST /api/goals
 *   PUT    /api/goals/:id               DELETE /api/goals/:id
 *   GET    /api/goal-details            POST /api/goal-details
 *   GET    /api/wallets                 POST /api/wallets
 *   PUT    /api/wallets/:id             DELETE /api/wallets/:id
 *   GET    /api/recurring               (alias of /api/recurring-transactions)
 *   GET    /api/summary?year=&month=
 *   GET    /api/sync?since=             POST /api/sync   (batch offline mutations)
 *   POST   /api/files/upload            GET /api/files/:key   DELETE /api/files/:key
 *
 * Storage: D1 binding DB, R2 binding BUCKET, static assets binding ASSETS.
 * Deletes are soft (deleted_at) so that offline clients can pull tombstones.
 */

const TABLES = {
  categories: {
    columns: ['id', 'name', 'type', 'icon_key', 'color_hex', 'is_default', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'type'],
  },
  wallets: {
    columns: ['id', 'name', 'type', 'opening_balance_minor', 'color_hex', 'is_default', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'type'],
  },
  transactions: {
    columns: ['id', 'type', 'category_id', 'wallet_id', 'amount_minor', 'note', 'receipt_key', 'recurrence_template_id',
      'recurrence_occurrence_date_millis', 'transaction_at', 'is_pending', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'type', 'category_id', 'amount_minor', 'transaction_at'],
  },
  recurring_transactions: {
    columns: ['id', 'type', 'category_id', 'amount_minor', 'note', 'repeat_type', 'repeat_start_date_millis',
      'repeat_end_type', 'repeat_end_date_millis', 'repeat_interval', 'repeat_week_days', 'repeat_month_days',
      'last_processed_date_millis', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'type', 'category_id', 'amount_minor', 'repeat_type'],
  },
  budgets: {
    columns: ['id', 'amount_minor', 'month', 'year', 'is_every_month', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'amount_minor', 'month', 'year'],
  },
  budget_details: {
    columns: ['id', 'category_id', 'amount_minor', 'month', 'year', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'category_id', 'amount_minor', 'month', 'year'],
  },
  goals: {
    columns: ['id', 'name', 'target_amount_minor', 'saved_amount_minor', 'start_date_millis', 'target_date_millis',
      'icon_key', 'color_key', 'funding_type', 'funding_amount_minor',
      'auto_contribution_last_processed_year_month_key', 'is_force_completed', 'is_completed',
      'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'target_amount_minor', 'target_date_millis'],
  },
  goal_details: {
    columns: ['id', 'goal_id', 'amount_minor', 'type', 'contribution_year_month_key', 'is_pending',
      'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'goal_id', 'amount_minor', 'type'],
  },
};

const MAX_BODY_BYTES = 1_000_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

const fail = (status, message, code = 'bad_request') =>
  json({ error: { code, message } }, status);

const nowMs = () => Date.now();

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/** Coerce an incoming JSON value into the storage shape for a table column. */
function coerce(column, value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return column === 'icon_key' ? String(value) : Number(value);
  switch (column) {
    case 'amount_minor':
    case 'opening_balance_minor':
    case 'saved_amount_minor':
    case 'target_amount_minor':
    case 'funding_amount_minor':
    case 'transaction_at':
    case 'created_at':
    case 'updated_at':
    case 'deleted_at':
    case 'month':
    case 'year':
    case 'is_default':
    case 'is_pending':
    case 'is_every_month':
    case 'is_completed':
    case 'is_force_completed':
    case 'repeat_interval':
    case 'last_processed_date_millis':
    case 'repeat_start_date_millis':
    case 'repeat_end_date_millis':
    case 'recurrence_occurrence_date_millis':
    case 'start_date_millis':
    case 'target_date_millis':
    case 'contribution_year_month_key':
    case 'auto_contribution_last_processed_year_month_key':
      return Number(value);
    default:
      return typeof value === 'string' ? value : JSON.stringify(value);
  }
}

/**
 * Build and run an upsert for one validation-approved row.
 * `now` is the server timestamp written to updated_at.
 */
async function upsertRow(env, table, input, now) {
  const spec = TABLES[table];
  if (!spec) throw Object.assign(new Error(`Unknown table "${table}"`), { status: 404 });

  const row = {};
  for (const column of spec.columns) {
    if (column in input) row[column] = coerce(column, input[column]);
  }
  if (row.id === undefined || row.id === null || row.id === '') row.id = newId(table.slice(0, 3));
  for (const field of spec.required) {
    if (row[field] === undefined || row[field] === null || row[field] === '') {
      throw Object.assign(new Error(`Missing required field "${field}" for ${table}`), { status: 422 });
    }
  }
  if (table === 'transactions' && !row.transaction_at) row.transaction_at = now;
  if (row.created_at === undefined || row.created_at === null) row.created_at = now;
  row.updated_at = now;
  if (table === 'categories' && (row.icon_key == null || row.icon_key === '')) row.icon_key = 'tag';
  if (table === 'categories' && !row.color_hex) row.color_hex = '#2f9e6e';
  if (table === 'wallets' && !row.color_hex) row.color_hex = '#0f6f5c';
  if (table === 'wallets' && row.opening_balance_minor == null) row.opening_balance_minor = 0;
  if (table === 'recurring_transactions') {
    if (row.repeat_week_days == null) row.repeat_week_days = '';
    if (row.repeat_month_days == null) row.repeat_month_days = '';
  }
  if (table === 'goals' && row.saved_amount_minor == null) row.saved_amount_minor = 0;

  const columns = Object.keys(row).filter((c) => spec.columns.includes(c));
  const placeholders = columns.map(() => '?').join(', ');
  const updates = columns.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
  const sql =
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders}) ` +
    `ON CONFLICT(id) DO UPDATE SET ${updates}`;
  const statement = env.DB.prepare(sql).bind(...columns.map((c) => row[c]));
  await statement.run();

  const saved = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(row.id).first();
  return saved;
}

/** Business rules enforced on the server, mirroring the Android app. */
async function checkRules(env, table, row, previous) {
  if (table === 'transactions') {
    if (!['income', 'expense'].includes(row.type)) {
      throw Object.assign(new Error('Transaction type must be income or expense'), { status: 422 });
    }
    if (Number(row.amount_minor) <= 0) {
      throw Object.assign(new Error('Amount must be greater than zero.'), { status: 422 });
    }
    const category = await env.DB.prepare('SELECT id FROM categories WHERE id = ? AND deleted_at IS NULL')
      .bind(row.category_id).first();
    if (!category) throw Object.assign(new Error('Unknown category'), { status: 422 });
    if (row.wallet_id) {
      const wallet = await env.DB.prepare('SELECT id FROM wallets WHERE id = ? AND deleted_at IS NULL')
        .bind(row.wallet_id).first();
      if (!wallet) throw Object.assign(new Error('Unknown wallet'), { status: 422 });
    }
  }
  if (table === 'wallets' && !row.name) {
    throw Object.assign(new Error('A wallet needs a name'), { status: 422 });
  }
  if (table === 'goals') {
    if (Number(row.target_amount_minor) <= 0) {
      throw Object.assign(new Error('Target amount must be greater than zero.'), { status: 422 });
    }
    if (Number(row.saved_amount_minor) > Number(row.target_amount_minor)) {
      throw Object.assign(new Error('Saved amount cannot exceed target amount.'), { status: 422 });
    }
    if (previous && Number(previous.saved_amount_minor) !== Number(row.saved_amount_minor)) {
      // Keep the ledger in step with the goal balance.
      const delta = Number(row.saved_amount_minor) - Number(previous.saved_amount_minor);
      const now = nowMs();
      await env.DB.prepare(
        'INSERT INTO goal_details (id, goal_id, amount_minor, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(newId('gdt'), row.id, Math.abs(delta), delta >= 0 ? 'contribution' : 'withdrawal', now, now).run();
    }
  }
  if (table === 'categories') {
    if (!['income', 'expense'].includes(row.type)) {
      throw Object.assign(new Error('Category type must be income or expense'), { status: 422 });
    }
  }
}

async function listRows(request, env, table) {
  const url = new URL(request.url);
  const spec = TABLES[table];
  const where = [];
  const binds = [];

  const filters = {
    transactions: ['type', 'category_id', 'wallet_id'],
    categories: ['type'],
    wallets: ['type', 'is_default'],
    goals: ['is_completed'],
    goal_details: ['goal_id'],
  }[table] || [];
  for (const key of filters) {
    const value = url.searchParams.get(key);
    if (value !== null && value !== '') {
      where.push(`${key} = ?`);
      binds.push(value);
    }
  }
  if (['budgets', 'budget_details'].includes(table)) {
    const year = url.searchParams.get('year');
    const month = url.searchParams.get('month');
    if (year) { where.push('year = ?'); binds.push(Number(year)); }
    if (month) { where.push('month = ?'); binds.push(Number(month)); }
  }
  if (table === 'transactions') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (from) { where.push('transaction_at >= ?'); binds.push(Number(from)); }
    if (to) { where.push('transaction_at <= ?'); binds.push(Number(to)); }
  }
  if (url.searchParams.get('include_deleted') !== '1') where.push('deleted_at IS NULL');

  const order = table === 'transactions' ? 'transaction_at DESC' : 'updated_at DESC';
  const limit = Math.min(Number(url.searchParams.get('limit')) || 500, 1000);
  const sql =
    `SELECT * FROM ${table} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ` +
    `ORDER BY ${order} LIMIT ${limit}`;
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  return json({ data: results || [] });
}

/**
 * Budget rows carry live figures so a client can render progress without a
 * second query: spent, remaining and percentage used for the row's month.
 */
async function budgetList(request, env, table) {
  const url = new URL(request.url);
  const now = new Date();
  const year = Number(url.searchParams.get('year')) || now.getUTCFullYear();
  const month = Number(url.searchParams.get('month')) || now.getUTCMonth() + 1;
  const start = Date.UTC(year, month - 1, 1);
  const end = month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);
  const isDetails = table === 'budget_details';
  const sql = isDetails
    ? `SELECT * FROM budget_details WHERE deleted_at IS NULL AND year = ? AND month = ? ORDER BY updated_at DESC`
    : `SELECT * FROM budgets WHERE deleted_at IS NULL AND (is_every_month = 1 OR (year = ? AND month = ?)) ORDER BY updated_at DESC`;
  const { results } = await env.DB.prepare(sql).bind(year, month).all();

  const rows = [];
  for (const row of results || []) {
    const query = isDetails
      ? `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM transactions
          WHERE deleted_at IS NULL AND type = 'expense' AND category_id = ?
            AND transaction_at >= ? AND transaction_at < ?`
      : `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM transactions
          WHERE deleted_at IS NULL AND type = 'expense'
            AND transaction_at >= ? AND transaction_at < ?`;
    const binds = isDetails ? [row.category_id, start, end] : [start, end];
    const spent = Number((await env.DB.prepare(query).bind(...binds).first())?.total || 0);
    const amount = Number(row.amount_minor || 0);
    rows.push({
      ...row,
      spent_minor: spent,
      remaining_minor: amount - spent,
      percentage_used: amount ? Math.round((spent / amount) * 100) : 0,
      over_budget: spent > amount,
    });
  }
  return json({ data: rows });
}

async function monthlySummary(env, year, month, incomeParam = 0) {
  const start = Date.UTC(year, month - 1, 1);
  const end = month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);

  const totals = await env.DB.prepare(
    `SELECT type, SUM(amount_minor) AS total, COUNT(*) AS count
       FROM transactions
      WHERE deleted_at IS NULL AND transaction_at >= ? AND transaction_at < ?
      GROUP BY type`
  ).bind(start, end).all();

  const byCategory = await env.DB.prepare(
    `SELECT t.category_id, c.name, c.color_hex, c.icon_key, SUM(t.amount_minor) AS total
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.deleted_at IS NULL AND t.transaction_at >= ? AND t.transaction_at < ?
      GROUP BY t.category_id`
  ).bind(start, end).all();

  const budget = await env.DB.prepare(
    `SELECT SUM(amount_minor) AS total FROM budget_details
      WHERE deleted_at IS NULL AND year = ? AND month = ?`
  ).bind(year, month).first();
  const overall = await env.DB.prepare(
    `SELECT SUM(amount_minor) AS total FROM budgets
      WHERE deleted_at IS NULL AND (is_every_month = 1 OR (year = ? AND month = ?))`
  ).bind(year, month).first();

  const income = Number(totals.results?.find((r) => r.type === 'income')?.total || 0);
  const expense = Number(totals.results?.find((r) => r.type === 'expense')?.total || 0);
  const opening = await env.DB.prepare(
    `SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount_minor ELSE -amount_minor END), 0) AS total
       FROM transactions WHERE deleted_at IS NULL AND transaction_at < ?`
  ).bind(start).first();

  const walletOpening = await env.DB.prepare(
    'SELECT COALESCE(SUM(opening_balance_minor), 0) AS total FROM wallets WHERE deleted_at IS NULL'
  ).first();

  const walletRows = await env.DB.prepare(
    `SELECT w.id, w.name, w.type, w.color_hex, w.opening_balance_minor,
            COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount_minor ELSE -t.amount_minor END), 0) AS movement
       FROM wallets w
       LEFT JOIN transactions t ON t.wallet_id = w.id AND t.deleted_at IS NULL
      WHERE w.deleted_at IS NULL
      GROUP BY w.id
      ORDER BY w.is_default DESC, w.created_at ASC`
  ).all();

  const budgetTotal = Number(budget?.total || overall?.total || 0);
  const incomeTarget = Number(incomeParam) > 0 ? Number(incomeParam) : 0;
  const spendTarget = budgetTotal || incomeTarget;
  const remaining = spendTarget ? spendTarget - expense : 0;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const today = new Date();
  const isCurrentMonth = today.getUTCFullYear() === year && today.getUTCMonth() + 1 === month;
  const daysLeft = isCurrentMonth
    ? Math.max(daysInMonth - today.getUTCDate() + 1, 1)
    : start > today.getTime() ? daysInMonth : 0;
  const daily = spendTarget && daysLeft > 0 ? Math.floor(Math.max(remaining, 0) / daysLeft) : 0;

  return {
    year,
    month,
    currency: null,
    income_minor: income,
    expense_minor: expense,
    net_minor: income - expense,
    balance_minor: Number(opening?.total || 0) + income - expense + Number(walletOpening?.total || 0),
    opening_balance_minor: Number(opening?.total || 0) + Number(walletOpening?.total || 0),
    budget_minor: budgetTotal,
    category_budget_minor: Number(budget?.total || 0),
    budget_spent_minor: budgetTotal ? expense : 0,
    budget_remaining_minor: budgetTotal ? spendTarget - expense : 0,
    budget_percent_used: budgetTotal ? Math.round((expense / budgetTotal) * 100) : 0,
    safe_to_spend_source: budgetTotal ? 'budget' : incomeTarget ? 'income' : 'none',
    safe_to_spend_minor: spendTarget ? remaining : 0,
    safe_to_spend_daily_minor: daily,
    days_left: daysLeft,
    spent_by_category: byCategory.results || [],
    wallets: (walletRows.results || []).map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      color_hex: row.color_hex,
      balance_minor: Number(row.opening_balance_minor || 0) + Number(row.movement || 0),
    })),
  };
}

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;

  if (path === '/api/health') {
    return json({ status: 'ok', service: 'wallet-planner', time: nowMs() });
  }

  // Optional shared-secret guard. Set with: wrangler secret put API_TOKEN
  if (env.API_TOKEN) {
    const auth = request.headers.get('authorization') || '';
    if (auth !== `Bearer ${env.API_TOKEN}`) {
      return fail(401, 'Unauthorized', 'unauthorized');
    }
  }

  if (path.startsWith('/api/files')) {
    return handleFiles(request, env, path);
  }

  if (path === '/api/summary' && method === 'GET') {
    const year = Number(url.searchParams.get('year')) || new Date().getUTCFullYear();
    const month = Number(url.searchParams.get('month')) || new Date().getUTCMonth() + 1;
    const income = Number(url.searchParams.get('income')) || 0;
    return json({ data: await monthlySummary(env, year, month, income) });
  }

  if (path === '/api/sync') return handleSync(request, env, url);

  // ---- Generic CRUD for the seven ledger tables -----------------------------
  const match = path.match(/^\/api\/([a-z-]+)(?:\/([^/]+))?$/);
  if (!match) return fail(404, 'Not found', 'not_found');
  const table = match[1].replace(/-/g, '_') === 'recurring'
    ? 'recurring_transactions'
    : match[1].replace(/-/g, '_');
  const id = match[2] ? decodeURIComponent(match[2]) : null;
  const spec = TABLES[table];
  if (!spec) return fail(404, `Unknown resource "${match[1]}"`, 'not_found');

  if (method === 'GET' && !id) {
    if (['budgets', 'budget_details'].includes(table)) return budgetList(request, env, table);
    return listRows(request, env, table);
  }

  let body = null;
  if (method === 'POST' || method === 'PUT') {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail(413, 'Body too large', 'too_large');
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      return fail(400, 'Invalid JSON body', 'invalid_json');
    }
    if (id) body.id = id;
  }

  if (method === 'POST') {
    if (table !== 'wallets') body.is_default = 0;
    if (table === 'wallets' && Number(body.is_default) === 1) {
      await env.DB.prepare('UPDATE wallets SET is_default = 0, updated_at = ? WHERE is_default = 1')
        .bind(nowMs()).run();
    }
    body.created_at = nowMs();
    const saved = await upsertRow(env, table, body, nowMs());
    await checkRules(env, table, saved, null);
    return json({ data: saved }, 201);
  }

  if (method === 'PUT' && id) {
    const previous = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
    if (!previous) return fail(404, 'Record not found', 'not_found');
    const saved = await upsertRow(env, table, { ...previous, ...body }, nowMs());
    await checkRules(env, table, saved, previous);
    return json({ data: saved });
  }

  if (method === 'DELETE' && id) {
    const now = nowMs();
    const result = await env.DB.prepare(
      `UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`
    ).bind(now, now, id).run();
    if (!result.meta?.changes) return fail(404, 'Record not found', 'not_found');
    return json({ data: { id, deleted_at: now } });
  }

  return fail(405, 'Method not allowed', 'method_not_allowed');
}

/** Delta sync: everything changed since a server timestamp. */
async function handleSyncGet(env, url) {
  const since = Number(url.searchParams.get('since')) || 0;
  const payload = {};
  for (const table of Object.keys(TABLES)) {
    const { results } = await env.DB.prepare(
      `SELECT * FROM ${table} WHERE updated_at >= ? ORDER BY updated_at ASC LIMIT 2000`
    ).bind(since).all();
    payload[table] = results || [];
  }
  payload.server_time = nowMs();
  return json({ data: payload });
}

/** Batch push of queued offline mutations: { changes: [{ table, op, data }] }. */
async function handleSyncPost(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'Invalid JSON body', 'invalid_json');
  }
  const changes = Array.isArray(body?.changes) ? body.changes : [];
  if (changes.length > 500) return fail(413, 'Too many changes in one batch', 'too_large');

  const applied = [];
  const rejected = [];
  for (const change of changes) {
    try {
      const table = String(change.table || '').replace(/-/g, '_');
      if (!TABLES[table]) throw Object.assign(new Error(`Unknown table "${table}"`), { status: 404 });
      const data = change.data || {};
      const now = nowMs();
      if (change.op === 'delete') {
        const id = data.id || change.id;
        if (!id) throw Object.assign(new Error('Missing id for delete'), { status: 422 });
        await env.DB.prepare(
          `UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE id = ?`
        ).bind(now, now, id).run();
        applied.push({ table, op: 'delete', id });
      } else {
        const previous = data.id
          ? await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(data.id).first()
          : null;
        const saved = await upsertRow(env, table, data, now);
        await checkRules(env, table, saved, previous);
        applied.push({ table, op: 'upsert', id: saved.id });
      }
    } catch (error) {
      rejected.push({ table: change?.table, op: change?.op, id: change?.data?.id || change?.id, error: error.message });
    }
  }
  return json({ data: { applied, rejected, server_time: nowMs() } },
    rejected.length ? 207 : 200);
}

function handleSync(request, env, url) {
  if (request.method === 'GET') return handleSyncGet(env, url);
  if (request.method === 'POST') return handleSyncPost(request, env);
  return fail(405, 'Method not allowed', 'method_not_allowed');
}

async function handleFiles(request, env, path) {
  const bucket = env.BUCKET || env.FILES;
  if (!bucket) return fail(503, 'R2 bucket is not configured. Bind it as BUCKET.', 'no_storage');
  if (path === '/api/files/upload' && request.method === 'POST') {
    const contentType = request.headers.get('content-type') || '';
    let bytes;
    let name = 'attachment';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') return fail(422, 'Missing "file" field', 'invalid_upload');
      if (file.size > MAX_FILE_BYTES) return fail(413, 'File is larger than 10 MB', 'too_large');
      bytes = await file.arrayBuffer();
      name = file.name || name;
    } else {
      bytes = await request.arrayBuffer();
      if (bytes.byteLength > MAX_FILE_BYTES) return fail(413, 'File is larger than 10 MB', 'too_large');
      name = new URL(request.url).searchParams.get('name') || name;
    }
    if (!bytes.byteLength) return fail(422, 'Empty upload', 'invalid_upload');
    const safeName = name.replace(/[^\w.\-]/g, '_').slice(0, 80);
    const key = `receipts/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${safeName}`;
    await bucket.put(key, bytes, {
      httpMetadata: { contentType: contentType.includes('multipart') ? 'application/octet-stream' : contentType },
    });
    return json({ data: { key, name: safeName, size: bytes.byteLength, url: `/api/files/${key}` } }, 201);
  }

  if (path.startsWith('/api/files/') && request.method === 'GET') {
    const key = decodeURIComponent(path.slice('/api/files/'.length));
    if (!key) return fail(400, 'Missing file key', 'bad_request');
    const object = await bucket.get(key);
    if (!object) return fail(404, 'File not found', 'not_found');
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('cache-control', 'private, max-age=86400');
    return new Response(object.body, { headers });
  }

  if (path.startsWith('/api/files/') && request.method === 'DELETE') {
    const key = decodeURIComponent(path.slice('/api/files/'.length));
    if (!key) return fail(400, 'Missing file key', 'bad_request');
    if (!key.startsWith('receipts/')) {
      return fail(403, 'Only receipt files can be deleted', 'forbidden');
    }
    await bucket.delete(key);
    return json({ data: { key, deleted: true } });
  }
  return fail(405, 'Method not allowed', 'method_not_allowed');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('Not found', { status: 404 });
    }
    try {
      return await handle(request, env, ctx);
    } catch (error) {
      const status = error && error.status ? error.status : 500;
      if (status === 500) console.error('WalletPlanner API error:', error && error.stack ? error.stack : error);
      return fail(status, status === 500 ? 'Something went wrong' : error.message);
    }
  },
};
