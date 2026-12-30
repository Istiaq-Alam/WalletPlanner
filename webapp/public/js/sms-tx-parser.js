/**
 * Strict on-device transaction SMS parser.
 *
 * Pure, zero-dependency ES module. It accepts only clearly completed bKash,
 * Nagad, Rocket, Upay and Bangladeshi bank/card SMS. OTPs, PINs, bare numbers,
 * phone numbers, URLs, promos, failed alerts and chat text are rejected
 * silently. The raw SMS never leaves this function's local scope.
 */

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const CURRENCY = '(?:Tk\\.?|BDT|৳|টাকা)';
const AMOUNT = '([0-9][0-9,]*(?:\\.[0-9]{1,2})?)';
const DUMMY_REF = /^(?:|[-.]+|na|n\/a|nil|none|1|test|payment|paid|send money|cash out|cash in)$/i;

const PROVIDER_WORDS = /\b(?:bkash|nagad|rocket|upay|dbbl|brac|city\s*bank|ebl|ibbl|islami\s*bank|scb|dutch[\s-]?bangla|mtb|ucb|prime\s*bank|sebl|pubali|sonali|bank\s*asia|ab\s*bank|one\s*bank|trust\s*bank|dhaka\s*bank|jamuna\s*bank|mercantile|nrb|modhumoti|bank|dtca|dmtcl|rapid\s*pass|mrt\s*pass|mrt\s*card|metro\s*(?:card|rail|pass))\b|\ba\/c\b|\bcard\b|বিকাশ|নগদ|রকেট|উপায়/i;

const OTP_WORDS = /\b(?:otp|o\.t\.p|one[\s-]?time(?:\s+(?:password|passcode|pin|code))?|verification\s+code|verify\s+(?:code|your)|security\s+code|auth(?:entication)?\s+code|login\s+code|reset\s+code|activation\s+code|confirmation\s+code|passcode|2fa|mfa|pin\s*(?:code|number|is|:)?|\bpin\b|cvv|cvc|password|secret\s+code|temp(?:orary)?\s+code)\b/i;
const OTP_SHARE = /\b(?:do\s+not\s+share|don'?t\s+share|never\s+share|share\s+this\s+code|enter\s+this\s+code|use\s+code\s+\d{4,8}|is\s+your\s+.*\bcode\b|valid\s+for\s+\d+\s*(?:min|minute|sec|second))\b/i;
const OTP_BN = /(?:ওটিপি|পিন|ভেরিফিকেশন|পাসওয়ার্ড|গোপন\s*কোড|গোপন|শেয়ার\s*করবেন\s*না|কাউকে\s*বলবেন\s*না|নিশ্চিতকরণ\s*কোড|কোড)/;
const OTP_NEAR_CODE = /(?:code|verify|otp|pin|login|reset|কোড)[^\d]{0,35}\d{4,8}\b|\b\d{4,8}\b[^\d]{0,35}(?:code|verify|otp|pin|login|reset|কোড)/i;

const PROMO_WORDS = /\b(?:offer|enjoy|win|win\s+tk|bonus\s+up\s+to|cashback\s+up\s+to|discount\s+up\s+to|get\s+up\s+to|promo(?:\s+code)?|coupon|apply\s+now|limited\s+time|register\s+now|loan\s+offer|campaign|download)\b/i;
const FAILED_WORDS = /\b(?:failed|declined|unsuccessful|rejected|cancelled|canceled|insufficient\s+balance|wrong\s+pin|invalid\s+pin|blocked|suspended|timed?\s*out|could\s+not\s+be\s+completed|being\s+reserved|wait\s+for\s+confirmation)\b/i;
const FAILED_BN = /(?:ব্যর্থ|অসফল|বাতিল)/;

const INCOME_CUES = /\b(?:you\s+have\s+received|received\s+(?:tk|bdt|৳|টাকা)|received\s+from|payment\s+received|cash\s+received|cash[\s-]?in|credited|deposited|refund|add\s+money|has\s+been\s+transferred\s+to\s+(?:a\/c|account)|transferred\s+to\s+(?:a\/c|account))\b|পেয়েছেন|ক্যাশ\s*ইন|জমা\s*হয়েছে/i;
const EXPENSE_CUES = /\b(?:send\s+money|cash[\s-]?out|merchant\s+payment|payment\b[\s\S]{0,120}?\b(?:is\s+)?successful|paid\b|bill\s*pay(?:ment)?|mobile\s+recharge|recharge\b[\s\S]{0,120}?\b(?:is\s+)?successful|successful\s+(?:recharge|top[\s-]?up)|top[\s-]?up\b[\s\S]{0,120}?\b(?:is\s+)?successful|recharged|debited|withdrawn|withdrawal|purchase|\bpos\b|transfer\b[\s\S]{0,120}?\b(?:is\s+)?successful|charged|fee\s+deducted)\b|পাঠানো\s*হয়েছে|ক্যাশ\s*আউট|পেমেন্ট\s*সফল|খরচ|কাটা\s*হয়েছে/i;

const PURPOSE_RULES = [
  {
    type: 'expense',
    id: 'cat_mrt_recharge',
    label: 'MRT Recharge',
    pattern: /\b(?:mrt|dmrt|dtca|dmtcl|rapid\s*pass|mrt\s*pass|metro\s*(?:card|recharge|top[\s-]?up|pass)|dhaka\s*metro\s*(?:card|recharge|top[\s-]?up))\b|মেট্রো\s*রিচার্জ|র‍্যাপিড\s*পাস/i,
  },
  {
    type: 'expense',
    id: 'cat_utilities',
    label: 'Utilities',
    pattern: /\b(?:desco|dpdc|wasa|titas|electricity|internet|wifi|broadband|gas\s*bill|water\s*bill|utility|bill\s*pay(?:ment)?|mobile\s+recharge|recharge|bill|teletalk|robi|grameenphone|banglalink|airtel)\b|বিদ্যুৎ|পানি|গ্যাস|বিল/i,
  },
  {
    type: 'expense',
    id: 'cat_food',
    label: 'Food',
    pattern: /\b(?:foodpanda|pathao\s*food|kfc|restaurant|restaur\w*|lunch|dinner|breakfast|snack|cafe|coffee|burger|pizza|biryani|tea)\b|খাবার|লাঞ্চ|নাস্তা|চা|রেস্টুরেন্ট/i,
  },
  {
    type: 'expense',
    id: 'cat_groceries',
    label: 'Groceries',
    pattern: /\b(?:shwapno|meena\s*bazar|chaldal|agora|grocery|groceries|super\s*shop|bazar)\b|মুদি|বাজার/i,
  },
  {
    type: 'expense',
    id: 'cat_transport',
    label: 'Transport',
    pattern: /\b(?:pathao|uber|obhai|shohoz|cng|bus|railway|train|ticket|fuel|petrol|rickshaw|metro)\b|ভাড়া|যাতায়াত/i,
  },
  {
    type: 'expense',
    id: 'cat_health',
    label: 'Health',
    pattern: /\b(?:hospital|pharmacy|lazz\s*pharma|doctor|clinic|medicine|diagnostic)\b|ওষুধ|ডাক্তার|স্বাস্থ্য/i,
  },
  {
    type: 'expense',
    id: 'cat_shopping',
    label: 'Shopping',
    pattern: /\b(?:daraz|aarong|unimart|shopping|shop|clothes|dress|shoes)\b|কেনাকাটা|জামা|জুতা/i,
  },
  {
    type: 'expense',
    id: 'cat_school',
    label: 'School',
    pattern: /\b(?:school|college|university|tuition|book|stationery)\b|স্কুল|বিশ্ববিদ্যালয়|বই|টিউশন/i,
  },
  {
    type: 'expense',
    id: 'cat_fun',
    label: 'Fun',
    pattern: /\b(?:cinema|movie|game|netflix|spotify|fun)\b|মজা|খেলা/i,
  },
  {
    type: 'expense',
    id: 'cat_savings',
    label: 'Savings',
    pattern: /\b(?:savings?|deposit\s+scheme)\b|সঞ্চয়/i,
  },
  {
    type: 'income',
    id: 'cat_salary',
    label: 'Salary',
    pattern: /\b(?:salary|payroll|stipend|wage)\b|বেতন|স্যালারি/i,
  },
  {
    type: 'income',
    id: 'cat_allowance',
    label: 'Allowance',
    pattern: /\b(?:allowance)\b|ভাতা/i,
  },
  {
    type: 'income',
    id: 'cat_pocket',
    label: 'Pocket Money',
    pattern: /\b(?:pocket\s*money)\b|হাত\s*খরচ/i,
  },
  {
    type: 'income',
    id: 'cat_gift_in',
    label: 'Gift',
    pattern: /\b(?:gift)\b|উপহার/i,
  },
  {
    type: 'income',
    id: 'cat_family_transfer_in',
    label: 'Family Transfer',
    pattern: /\b(?:family\s*transfer|family)\b|পারিবারিক/i,
  },
];

export function normalizeSmsText(raw) {
  return String(raw ?? '')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[০-৯]/g, (digit) => String(BN_DIGITS.indexOf(digit)))
    .replace(/\s+/g, ' ')
    .trim();
}

function amountToMinor(value) {
  const clean = String(value ?? '').replace(/,/g, '');
  const number = Number(clean);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.round(number * 100);
}

function firstCurrencyAmounts(text) {
  const found = [];
  const before = new RegExp(`${CURRENCY}\\s*${AMOUNT}`, 'gi');
  const after = new RegExp(`${AMOUNT}\\s*${CURRENCY}`, 'gi');
  for (const match of text.matchAll(before)) {
    found.push({ index: match.index, length: match[0].length, raw: match[1], minor: amountToMinor(match[1]) });
  }
  for (const match of text.matchAll(after)) {
    found.push({ index: match.index, length: match[0].length, raw: match[1], minor: amountToMinor(match[1]) });
  }
  const seen = new Set();
  return found
    .filter((item) => {
      const key = `${item.index}:${item.raw}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return item.minor > 0;
    })
    .sort((a, b) => a.index - b.index);
}

function extractMainAmount(text) {
  const candidates = firstCurrencyAmounts(text);
  if (!candidates.length) return null;
  const skipPrefix = new RegExp(`(?:fee|charge|balance|bal\\.?|avail(?:able)?\\s*bal|avl\\s*bal|current\\s*bal|ফি|ব্যালেন্স)\\s*(?:${CURRENCY})?\\s*$`, 'i');
  for (const candidate of candidates) {
    const prefix = text.slice(Math.max(0, candidate.index - 28), candidate.index);
    if (skipPrefix.test(prefix)) continue;
    return candidate;
  }
  return candidates[0];
}

function extractFee(text) {
  const match = new RegExp(`(?:fee|charge|ফি)\\s*[:.]?\\s*(?:${CURRENCY})?\\s*${AMOUNT}`, 'i').exec(text);
  if (!match) return 0;
  return amountToMinor(match[1]);
}

function extractBalance(text) {
  const match = new RegExp(
    `(?:balance|bal\\.?|avail(?:able)?\\s*bal(?:ance)?|avl\\s*bal|current\\s*bal(?:ance)?|ব্যালেন্স)\\s*[:.]?\\s*(?:${CURRENCY})?\\s*${AMOUNT}`,
    'i',
  ).exec(text);
  return match ? amountToMinor(match[1]) : null;
}

function countAnchors(text) {
  let count = 0;
  if (PROVIDER_WORDS.test(text)) count += 1;
  if (/\b(?:trxid|txnid|txn\s*id|trans(?:action)?\s*id|ref\s*id|ref|auth(?:\s*id)?|receipt)\b/i.test(text) || /(?:ব্যালেন্স|ট্রানজেকশন)/.test(text)) count += 1;
  if (/(?:balance|bal\.?|avail(?:able)?\s*bal(?:ance)?|avl\s*bal|current\s*bal(?:ance)?|ব্যালেন্স)/i.test(text)) count += 1;
  if (/(?:x{2,}|\*{2,}|•{2,})\s*\d{2,4}\b/i.test(text)
    || /\b(?:from|to)\s+(?:\+?88)?01[3-9]\d{8}\b/i.test(text)
    || /\b(?:at|to)\s+(?:[A-Z][A-Za-z0-9&.'-]+(?:\s+[A-Z][A-Za-z0-9&.'-]+){0,2}|[A-Za-z]{3,})\b/.test(text)) count += 1;
  if (/\b\d{1,2}[/-](?:\d{1,2}|[A-Za-z]{3,9})[/-]\d{2,4}(?:[ ,]+\d{1,2}:\d{2}(?::\d{2})?)?\b/.test(text)) count += 1;
  if (/\b(?:payment|recharge|top[\s-]?up|sent|received|withdrawn|debited|credited)\b[\s\S]{0,120}?\b(?:successful(?:ly)?|completed)\b/i.test(text)) count += 1;
  return count;
}

function maskPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '').replace(/^88(?=01)/, '');
  if (digits.length < 6) return '';
  return `${digits.slice(0, 3)}••••••${digits.slice(-2)}`;
}

function extractCounterparty(text) {
  const phone = /\b(?:from|to)\s+((?:\+?88)?01[3-9]\d{8})\b/i.exec(text);
  if (phone) return maskPhone(phone[1]);
  const merchant = /\b(?:at|to|from)\s+([^.,;\n]{1,80})/i.exec(text);
  if (!merchant) return '';
  let value = merchant[1].trim();
  value = value.replace(/\b(?:ref|fee|balance|bal|avail|trxid|txnid|success(?:ful(?:ly)?)?|your|the|this|account|bank|card|via|using|for|on)\b.*$/i, '').trim();
  value = value.replace(/\s+\bis$/i, '').replace(/^[\s:.-]+|[\s:.-]+$/g, '');
  if (!value || value.length < 2 || /^(?:tk|bdt|taka)$/i.test(value)) return '';
  if (/^(?:a\/c|acct|account|your\s+a\/c)\b/i.test(value)) return '';
  if (!/[A-Za-z\u0980-\u09FF]{2,}/.test(value) || /^\d/.test(value)) return '';
  return value.slice(0, 40);
}

function cleanRefNote(value) {
  let text = String(value || '').trim();
  text = text.replace(/\b(?:fee|balance|trxid|txnid|txn\s*id|avail|successful|successfully)\b.*$/i, '').trim();
  text = text.replace(/^[\s:.-]+|[\s:.-]+$/g, '');
  if (!text || text.length > 40) return '';
  if (DUMMY_REF.test(text)) return '';
  if (/^(?:fee|balance|trx|txn|bank|card)\b/i.test(text)) return '';
  if (/\b(?:tk|bdt|৳|টাকা)\b/i.test(text)) return '';
  if (!/[A-Za-z\u0980-\u09FF]/.test(text)) return '';
  return text;
}

function extractRefNote(text) {
  const match = /\bref\s*[:.]?\s*([^.,;\n]{1,50})/i.exec(text);
  return cleanRefNote(match ? match[1] : '');
}

function extractTransactionId(text) {
  const trx = /\b(?:trxid|txnid|txn\s*id|trans(?:action)?\s*id|auth(?:\s*id)?|receipt(?:\s*no\.?)?|ref\s*id)\s*[:.#]?\s*([A-Za-z0-9-]{4,24})/i.exec(text);
  if (trx) return trx[1];
  const plainRef = /\bref(?:erence)?(?:\s*(?:no\.?|number|id))?\s*[:.#]\s*([A-Za-z0-9-]{4,24})\b/i.exec(text);
  if (plainRef && /\d/.test(plainRef[1])) return plainRef[1];
  return '';
}

function extractAccountLast4(text) {
  const masked = /(?:x{2,}|\*{2,}|•{2,})\s*(\d{2,4})\b/i.exec(text);
  if (masked) return masked[1].slice(-4);
  const labeled = /\b(?:a\/c|account|ac|card)\s*(?:no\.?|number|#)?\s*[:.*x-]*\s*(\d{4})\b/i.exec(text);
  return labeled ? labeled[1] : '';
}

const SMS_MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function buildSmsTimestamp(day, month, year, hour, minute, second, meridiem, fallback = null) {
  if (year < 100) year += 2000;
  let h = hour;
  const ampm = String(meridiem || '').toLowerCase();
  if (ampm.startsWith('p') && h < 12) h += 12;
  if (ampm.startsWith('a') && h === 12) h = 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || h > 23 || minute > 59 || second > 59) return fallback;
  // Bangladeshi transaction alerts use BST (UTC+6).
  const ms = Date.UTC(year, month - 1, day, h - 6, minute, second);
  return Number.isFinite(ms) ? ms : fallback;
}

function parseTimestamp(text) {
  const named = /\b(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{2,4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp])\.?[Mm]\.?)?)?\b/.exec(text);
  if (named) {
    const month = SMS_MONTHS[named[2].slice(0, 3).toLowerCase()];
    if (month) {
      const value = buildSmsTimestamp(
        Number(named[1]), month, Number(named[3]),
        named[4] === undefined ? 12 : Number(named[4]),
        Number(named[5] || 0), Number(named[6] || 0), named[7], null,
      );
      if (value != null) return value;
    }
  }
  const match = /\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp])\.?[Mm]\.?)?)?\b/.exec(text);
  if (!match) return null;
  return buildSmsTimestamp(
    Number(match[1]), Number(match[2]), Number(match[3]),
    match[4] === undefined ? 12 : Number(match[4]),
    Number(match[5] || 0), Number(match[6] || 0), match[7], null,
  );
}

function detectProvider(text) {
  if (/\bbkash\b|বিকাশ/i.test(text)) return 'bkash';
  if (/\bnagad\b|নগদ/i.test(text) || /\btrxid\b\s*[:.]?\s*ng/i.test(text)) return 'nagad';
  if (/\brocket\b|রকেট/i.test(text)) return 'rocket';
  if (/\bupay\b|উপায়/i.test(text)) return 'upay';
  if (/(?:pos\s+purchase|\batm\b|debit\s+card|credit\s+card|card\s+(?:no|ending)|\*{4}\d{4}|x{4}\d{4})/i.test(text)
    && !/\ba\/c\b/i.test(text)) return 'card';
  // Most bKash alerts do not repeat the brand name. Treat mobile-wallet
  // phrasing with a TrxID (and no bank A/C wording) as bKash.
  if (/(?:send\s+money|cash[\s-]?(?:out|in)|you\s+have\s+received|পেয়েছেন|পাঠানো\s*হয়েছে|ক্যাশ[\s-]?(?:আউট|ইন))/i.test(text)
    && /\b(?:trxid|txnid)\b/i.test(text)) return 'bkash';
  if (/\b(?:trxid|txnid)\b/i.test(text) && /\bfee\b/i.test(text)) return 'bkash';
  if (/\btrxid\b/i.test(text) && !/\ba\/c\b|\bbank\b|\bcard\b/i.test(text)
    && /\b(?:payment|received|cashback|recharge|top[\s-]?up|balance|successful)\b/i.test(text)) return 'bkash';
  if (PROVIDER_WORDS.test(text) || /\b(?:debited|credited|withdrawn|deposited|salary)\b/i.test(text)) return 'bank';
  return 'unknown';
}

function detectKind(text, direction, provider) {
  if (direction === 'income') {
    if (/\bcashback\b/i.test(text)) return 'cashback';
    if (/\bcash[\s-]?in\b|add\s+money/i.test(text)) return 'cash_in';
    if ((provider === 'bank' || provider === 'card') && /\b(?:credited|deposited|salary)\b/i.test(text)) return 'bank_credit';
    return 'received';
  }
  if (/\bcash[\s-]?out\b/i.test(text)) return 'cash_out';
  if (/\bsend\s+money\b/i.test(text)) return 'send_money';
  if (/\bbill\s*pay(?:ment)?\b/i.test(text)) return 'bill_pay';
  if (/\b(?:mobile\s+)?recharge\b|\btop[\s-]?up\b|\brecharged\b/i.test(text)) return 'recharge';
  if (/\b(?:merchant\s+payment|paid|purchase|pos\b)/i.test(text)
    || /\bpayment\b[\s\S]{0,120}?\b(?:is\s+)?successful\b/i.test(text)) return 'payment';
  if (/\btransfer\b/i.test(text)) return 'transfer_hint';
  return 'bank_debit';
}

function fallbackHash(text) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a ^= code;
    a = Math.imul(a, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

function externalRefFor(provider, trxId, text, now) {
  const tag = provider === 'unknown' ? 'bank' : provider;
  if (trxId) return `sms:${tag}:${trxId.toUpperCase()}`;
  const bucket = Math.floor(now / 180000);
  return `sms:${tag}:b${bucket}:${fallbackHash(text)}`;
}

const SMS_DUPE_WINDOW_MS = 5 * 60 * 1000;
const MRT_DUPE_WINDOW_MS = 10 * 60 * 1000;

function directionOf(value) {
  return value === 'income' ? 'income' : 'expense';
}

/**
 * Find an existing ledger row that is the same payment as a parsed SMS.
 * A shared TrxID always matches. A manual entry or a linked Metro top-up has
 * no SMS reference, so it matches by direction, amount and timestamp.
 */
export function findDuplicateSmsTransaction(parsed, transactions, { windowMs = SMS_DUPE_WINDOW_MS } = {}) {
  if (!parsed || !parsed.isTransaction) return null;
  const list = Array.isArray(transactions) ? transactions : [];
  const ref = String(parsed.externalRef || '');
  const direction = directionOf(parsed.direction);
  const base = Number(parsed.amountMinor) || 0;
  const fee = Number(parsed.feeMinor) || 0;
  const amounts = new Set([base, base + fee].filter((value) => value > 0));
  const when = Number(parsed.transactionAt) || 0;
  const walletId = parsed.matchedWalletId || '';
  const purposeText = String(parsed.__purposeText || parsed.refNote || `${parsed.suggestedPurpose || ''} ${parsed.counterparty || ''}`);
  const isMrt = parsed.suggestedCategoryId === 'cat_mrt_recharge'
    || /\b(?:mrt|dmrt|dtca|dmtcl|rapid\s*pass|metro)\b/i.test(purposeText);
  const limit = isMrt ? Math.max(windowMs, MRT_DUPE_WINDOW_MS) : windowMs;
  if (ref) {
    const direct = list.find((tx) => tx && !tx.deleted_at && tx.external_ref && String(tx.external_ref) === ref);
    if (direct) return direct;
  }
  if (!parsed.timestampParsed || !when) return null;
  for (const tx of list) {
    if (!tx || tx.deleted_at) continue;
    if (directionOf(tx.type) !== direction) continue;
    if (!amounts.has(Number(tx.amount_minor) || 0)) continue;
    if (tx.wallet_id && walletId && tx.wallet_id !== walletId) continue;
    if (Math.abs((Number(tx.transaction_at) || 0) - when) > limit) continue;
    const existingRef = String(tx.external_ref || '');
    // A different TrxID is a separate SMS payment. Manual, Metro top-up and
    // other rows without an SMS reference can still be the same payment.
    if (existingRef.startsWith('sms:') && parsed.maskedRef) continue;
    return tx;
  }
  return null;
}

function detailsText(details) {
  if (!details) return '';
  if (typeof details === 'string') return details;
  try { return JSON.stringify(details); } catch { return ''; }
}

function matchWallet(parsed, wallets) {
  const list = Array.isArray(wallets) ? wallets.filter((wallet) => wallet && wallet.id) : [];
  if (!list.length) return null;
  const provider = parsed.provider;
  const last4 = parsed.accountLast4;
  if (last4) {
    const byDigits = list.find((wallet) => detailsText(wallet.details).replace(/\D/g, '').includes(last4)
      || detailsText(wallet.details).includes(last4));
    if (byDigits) return byDigits.id;
  }
  const typeMap = { bkash: 'bkash', nagad: 'nagad', rocket: 'bkash', upay: 'bkash' };
  const wanted = typeMap[provider] || (provider === 'bank' ? 'bank' : provider === 'card' ? 'card' : '');
  if (!wanted) return null;
  const byType = list.find((wallet) => String(wallet.type || '').toLowerCase() === wanted);
  if (byType) return byType.id;
  if ((provider === 'bank' || provider === 'card') && last4) return null;
  if (provider === 'bkash' || provider === 'nagad' || provider === 'rocket' || provider === 'upay') {
    const label = provider;
    const byName = list.find((wallet) => String(wallet.name || '').toLowerCase().includes(label));
    if (byName) return byName.id;
  }
  return null;
}

/** Reject non-transaction text before any extraction. */
export function isRejectedNonTransaction(raw) {
  const text = normalizeSmsText(raw);
  if (text.length < 20) return { rejected: true, reason: 'too_short' };
  if (text.length > 900) return { rejected: true, reason: 'too_long' };
  const stripped = text.replace(/[\s+\-().,/:৳$€£]/g, '');
  if (!/\p{L}/u.test(text) || /^[\d]+$/.test(stripped)) {
    return { rejected: true, reason: 'bare_number' };
  }
  if (/^(?:(?:\+?88)?01[3-9]\d{8}|\d{6,}|[A-Za-z0-9_-]{4,24}|https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+)$/i.test(text)) {
    return { rejected: true, reason: 'bare_data' };
  }
  if (OTP_WORDS.test(text) || OTP_SHARE.test(text) || OTP_BN.test(text) || OTP_NEAR_CODE.test(text)) {
    return { rejected: true, reason: 'otp_or_security' };
  }
  if (PROMO_WORDS.test(text)) return { rejected: true, reason: 'promo' };
  if (FAILED_WORDS.test(text) || FAILED_BN.test(text)) return { rejected: true, reason: 'failed_transaction' };
  return { rejected: false, reason: '' };
}

/** Pick a category and purpose from parsed fields, category list and past notes. */
export function inferPurposeCategory(parsed, categories = [], pastTransactions = []) {
  const direction = parsed?.direction === 'income' ? 'income' : 'expense';
  const list = Array.isArray(categories) ? categories : [];
  const typeOf = (category) => (String(category?.type || '').toLowerCase() === 'income' ? 'income' : 'expense');
  const findCategory = (id) => {
    if (!id) return null;
    const match = list.find((category) => category && category.id === id && typeOf(category) === direction);
    return match || null;
  };
  const hint = String(parsed?.__purposeText || `${parsed?.refNote || ''} ${parsed?.counterparty || ''}`).toLowerCase();
  const refNote = cleanRefNote(parsed?.refNote || '');
  let categoryId = null;
  let suggestedPurpose = '';
  let purposeDetected = false;

  // 1. Exact prior note/counterparty match for this user.
  if (refNote || parsed?.counterparty) {
    const needle = (refNote || parsed?.counterparty || '').toLowerCase();
    if (needle.length >= 3) {
      const prior = (Array.isArray(pastTransactions) ? pastTransactions : []).find((tx) => {
        if (!tx || tx.deleted_at || !tx.note) return false;
        if ((tx.type === 'income' ? 'income' : 'expense') !== direction) return false;
        const note = String(tx.note).toLowerCase();
        return (note.includes(needle) || needle.includes(note)) && note.length >= 3;
      });
      if (prior && findCategory(prior.category_id)) {
        categoryId = prior.category_id;
        suggestedPurpose = refNote || String(prior.note).slice(0, 60);
        purposeDetected = true;
      }
    }
  }

  // 2. Semantic merchant/biller keywords. Prefer the transaction direction,
  // then allow a clearly named purpose (for example "Lunch" on a received
  // money SMS) to map to its usual category.
  if (!categoryId) {
    const ordered = [...PURPOSE_RULES.filter((rule) => rule.type === direction),
      ...PURPOSE_RULES.filter((rule) => rule.type !== direction)];
    for (const rule of ordered) {
      if (!rule.pattern.test(hint)) continue;
      let found = findCategory(rule.id);
      if (!found && list.length) {
        const byName = list.find((category) => String(category.name || '').toLowerCase().includes(rule.label.toLowerCase()));
        found = byName || null;
      }
      if (found || !list.length) {
        categoryId = found ? found.id : rule.id;
        suggestedPurpose = refNote || rule.label;
        purposeDetected = true;
        break;
      }
    }
  }

  // 3. A meaningful Ref is enough to know the purpose, even without a category.
  if (!purposeDetected && refNote) {
    purposeDetected = true;
    suggestedPurpose = refNote;
    if (!categoryId && list.length) {
      const lower = refNote.toLowerCase();
      const byName = list.find((category) => typeOf(category) === direction
        && lower.includes(String(category.name || '').toLowerCase()));
      if (byName) categoryId = byName.id;
    }
  }

  if (!purposeDetected) {
    return { suggestedCategoryId: null, suggestedPurpose: '', purposeDetected: false };
  }
  if (categoryId && list.length && !list.some((category) => category && category.id === categoryId)) categoryId = null;
  return { suggestedCategoryId: categoryId, suggestedPurpose, purposeDetected: true };
}

/** Parse a copied SMS into a transaction candidate, or reject it silently. */
export function parseTransactionSms(raw, { wallets = [], categories = [], pastTransactions = [], now = Date.now() } = {}) {
  const text = normalizeSmsText(raw);
  const rejected = isRejectedNonTransaction(text);
  if (rejected.rejected) return { isTransaction: false, reason: rejected.reason };

  const amount = extractMainAmount(text);
  if (!amount) return { isTransaction: false, reason: 'no_amount' };

  const hasIncome = INCOME_CUES.test(text);
  const hasExpense = EXPENSE_CUES.test(text);
  if (!hasIncome && !hasExpense) return { isTransaction: false, reason: 'no_completed_transaction_verb' };
  let direction = 'expense';
  if (hasIncome && !hasExpense) direction = 'income';
  else if (hasIncome && hasExpense) {
    direction = /\b(?:send\s+money|cash[\s-]?out|debited|withdrawn|purchase|\bpos\b|bill\s*pay|recharge|payment\b[^.]{0,40}\bsuccessful)\b/i.test(text)
      ? 'expense' : 'income';
  }

  if (countAnchors(text) < 2) return { isTransaction: false, reason: 'insufficient_tx_evidence' };

  const provider = detectProvider(text);
  const txKind = detectKind(text, direction, provider);
  const feeMinor = extractFee(text);
  const balanceAfterMinor = extractBalance(text);
  const counterparty = extractCounterparty(text);
  const trxId = extractTransactionId(text);
  const refNote = extractRefNote(text);
  const accountLast4 = extractAccountLast4(text) || null;
  const parsedTimestamp = parseTimestamp(text);
  const timestampParsed = parsedTimestamp != null;
  const transactionAt = timestampParsed ? parsedTimestamp : now;
  const externalRef = externalRefFor(provider, trxId, text, now);
  const refCodeMatch = /\bref\s*[:.]?\s*([A-Za-z0-9-]{4,24})\b/i.exec(text);
  const refCode = refCodeMatch && /\d/.test(refCodeMatch[1]) ? refCodeMatch[1] : null;
  const maskedRef = trxId || refCode;

  const draft = {
    isTransaction: true,
    provider,
    direction,
    txKind,
    amountMinor: amount.minor,
    feeMinor,
    balanceAfterMinor,
    counterparty: counterparty || '',
    maskedRef,
    accountLast4,
    refNote,
    transactionAt,
    timestampParsed,
    externalRef,
    matchedWalletId: null,
    suggestedCategoryId: null,
    suggestedPurpose: '',
    purposeDetected: false,
    isInternalTransferHint: txKind === 'cash_out' || /\b(?:add\s+money|cash[\s-]?in)\b/i.test(text),
  };
  draft.matchedWalletId = matchWallet(draft, wallets);
  const purpose = inferPurposeCategory({ ...draft, __purposeText: text }, categories, pastTransactions);
  Object.assign(draft, purpose);
  return draft;
}

/** SHA-256 hex digest of the raw clip text (never stores or returns the text). */
export async function computeClipHash(raw) {
  const text = String(raw ?? '');
  try {
    if (globalThis.crypto?.subtle) {
      const bytes = new TextEncoder().encode(text);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* insecure context: fall through to deterministic fallback */ }
  return `fnv_${fallbackHash(text)}`;
}
