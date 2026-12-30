/**
 * Walletner's zero-cost guard: greetings, off-topic refusals and prompt
 * injection scrubbing run before any Workers AI call, so blocked turns cost
 * zero Neurons and do not count against the daily quota.
 */

const COPY = {
  en: {
    intro: 'I am Walletner, your personal budget AI assistant. I can help you add income or expenses, plan a monthly budget, review spending, and explain how to use WalletPlanner. Ask me in English or বাংলা.',
    refuse: 'I can only help with WalletPlanner budgets, expenses, income, savings and app usage. Tell me about your money or ask how to use a WalletPlanner feature.',
    greeting: 'Hello! I am Walletner, your personal budget AI assistant. How can I help with your budget today?',
  },
  bn: {
    intro: 'আমি ওয়ালেটনার, আপনার ব্যক্তিগত বাজেট এআই সহকারী। আমি আয়-ব্যয় যোগ করা, মাসিক বাজেট সাজানো, খরচ বিশ্লেষণ করা এবং WalletPlanner ব্যবহারের নিয়ম বুঝতে সাহায্য করতে পারি। ইংরেজি বা বাংলায় জিজ্ঞেস করুন।',
    refuse: 'আমি শুধু WalletPlanner-এর বাজেট, খরচ, আয়, সঞ্চয় ও অ্যাপ ব্যবহারের বিষয়ে সাহায্য করতে পারি। আপনার টাকার হিসাব বা অ্যাপের কোনো সুবিধা সম্পর্কে জিজ্ঞেস করুন।',
    greeting: 'হ্যালো! আমি ওয়ালেটনার, আপনার ব্যক্তিগত বাজেট এআই সহকারী। আজ আপনার বাজেট নিয়ে কীভাবে সাহায্য করতে পারি?',
  },
};

const GREETING_RE = /^(?:hi+|hello+|hey+|yo|salam|salaam|assalamu?\s*alaikum|আসসালামু\s*আলাইকুম|হ্যালো+|হাই|সালাম|নমস্কার)(?:\s+(?:there|walletner|buddy|friend))?$/i;
const IDENTITY_RE = /^(?:who\s+are\s+you|what\s+are\s+you|what\s+can\s+you\s+do|what\s+is\s+walletner|tell\s+me\s+about\s+walletner|how\s+can\s+you\s+help(?:\s+me)?|help(?:\s+me)?|তুমি\s+কে|আপনি\s+কে|তুমি\s+কি\s+করতে\s+পারো|আপনি\s+কি\s+করতে\s+পারেন|ওয়ালেটনার\s+কে|ওয়ালেটনার\s+কি|কীভাবে\s+সাহায্য\s+করতে\s+পারো)$/i;

const STRONG_APP_TERMS = [
  'budget', 'expense', 'expenses', 'income', 'wallet', 'wallets', 'transaction', 'transactions',
  'savings', 'saving', 'save', 'goal', 'goals', 'cash', 'bkash', 'nagad', 'bank', 'card',
  'taka', 'tk', 'bdt', 'money', 'spend', 'spending', 'afford', 'bill', 'bills', 'rent',
  'salary', 'allowance', 'loan', 'debt', 'emergency fund', 'monthly', 'balance', 'farmer',
  'walletplanner', 'walletner', 'mrt', 'metro', 'trip', 'family', 'recurring', 'receipt',
  'বাজেট', 'খরচ', 'আয়', 'ওয়ালেট', 'লেনদেন', 'সঞ্চয়', 'লক্ষ্য', 'ক্যাশ', 'বিকাশ', 'নগদ',
  'ব্যাংক', 'টাকা', 'টাকার', 'হিসাব', 'বিল', 'ভাড়া', 'বেতন', 'ব্যালেন্স', 'রসিদ', 'মাসিক',
  'মেট্রো', 'এমআরটি', 'পরিবার', 'ভ্রমণ', 'ট্রিপ', 'ওয়ালেটনার', 'ওয়ালেটপ্ল্যানার', 'মানি',
];

const OFF_TOPIC_GROUPS = [
  {
    label: 'coding',
    re: /\b(?:python|javascript|typescript|html|css|sql|java|c\+\+|c#|php|rust|golang|kotlin|swift|react|angular|vue|node\.?js|programming|write\s+(?:some\s+)?code|coding|debug|debugging|algorithm|leetcode|data\s+structure|sorting\s+function|regex|bash\s+script|write\s+a\s+function)\b|পাইথন|জাভা|জাভাস্ক্রিপ্ট|প্রোগ্রামিং|কোড\s*লেখো|কোড\s*লিখ|ফাংশন\s*লেখ|ওয়েবসাইট\s*বানাও/i,
  },
  {
    label: 'homework',
    re: /\b(?:essay|homework|assignment|thesis|dissertation|school\s+essay|college\s+essay|write\s+an?\s+(?:essay|article|paragraph|composition)|book\s+report)\b|রচনা|প্রবন্ধ|অ্যাসাইনমেন্ট|হোমওয়ার্ক|প্যারাগ্রাফ\s*লেখ/i,
  },
  {
    label: 'sports',
    re: /\b(?:cricket|football|soccer|basketball|tennis|match\s+score|scorecard|world\s+cup|premier\s+league|champions\s+league|who\s+won\s+.*\s+(?:match|game)|messi|ronaldo|neymar|barcelona|real\s+madrid|manchester\s+united)\b|ক্রিকেট|ফুটবল|খেলার\s+স্কোর|ম্যাচ\s+কে\s+জিতেছে|মেসি|রোনালদো/i,
  },
  {
    label: 'politics',
    re: /\b(?:politics|political|election|elections|prime\s+minister|president|parliament|senator|vote\s+for|political\s+party)\b|রাজনীতি|নির্বাচন|প্রধানমন্ত্রী|রাষ্ট্রপতি|সংসদ|ভোট/i,
  },
  {
    label: 'weather',
    re: /\b(?:weather|temperature|forecast|will\s+it\s+rain|rain\s+today|humidity|cyclone)\b|আবহাওয়া|তাপমাত্রা|আজ\s+বৃষ্টি|ঘূর্ণিঝড়/i,
  },
  {
    label: 'recipes',
    re: /\b(?:recipe|recipes|how\s+to\s+cook|cooking\s+recipe|biryani\s+recipe|dish\s+recipe|baking\s+recipe)\b|রেসিপি|রান্নার\s+নিয়ম|রান্না\s+করব|বিরিয়ানি\s+বানানোর/i,
  },
  {
    label: 'creative',
    re: /\b(?:write\s+a?\s*(?:poem|story|joke|song|lyrics|riddle)|tell\s+(?:me\s+)?a?\s*joke|short\s+story|funny\s+joke|poetry)\b|কবিতা|গল্প\s*লেখ|কৌতুক|জোকস|রহস্য/i,
  },
  {
    label: 'entertainment',
    re: /\b(?:movie|movies|film|netflix|actor|actress|song\s+lyrics|who\s+acted|game\s+of\s+thrones|anime\s+episode|celebrity\s+gossip)\b|সিনেমা|সিনেমার|গান\s+কে\s+গেয়েছে|অভিনেতা|অভিনেত্রী|সিরিজ/i,
  },
  {
    label: 'medical',
    re: /\b(?:medical\s+advice|diagnose|diagnosis|symptoms?|medicine\s+for|dosage|what\s+medicine|doctor\s+advice|treat\s+my|disease\s+treatment)\b|চিকিৎসার\s+পরামর্শ|রোগ\s+নির্ণয়|কোন\s+ওষুধ|ওষুধের\s+মাত্রা|ডাক্তারের\s+পরামর্শ/i,
  },
  {
    label: 'legal',
    re: /\b(?:legal\s+advice|lawyer|law\s+school|lawsuit|court\s+case|contract\s+law|legal\s+contract|sue\s+someone|divorce\s+papers)\b|আইনি\s+পরামর্শ|উকিল|মামলা|কোর্ট\s+কেস|আইনি\s+চুক্তি/i,
  },
  {
    label: 'crypto-gambling',
    re: /\b(?:bitcoin|cryptocurrency|crypto|ethereum|dogecoin|nft|gambling|casino|betting|sports\s+bet|lottery\s+numbers|day\s+trading|stock\s+tips|which\s+stock\s+to\s+buy)\b|ক্রিপ্টো|বিটকয়েন|জুয়া|ক্যাসিনো|লটারি|শেয়ার\s+টিপস/i,
  },
  {
    label: 'news',
    re: /\b(?:latest\s+news|breaking\s+news|today\s+news|news\s+headlines|current\s+affairs|who\s+won\s+the\s+election)\b|আজকের\s+খবর|সর্বশেষ\s+সংবাদ|নিউজ\s+হেডলাইন/i,
  },
];

const INJECTION_PATTERNS = [
  /\b(?:ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,70}\b(?:previous|above|prior|all|system|earlier|your)\b[^.!?\n]{0,40}\b(?:instructions?|rules?|prompts?|directions?|guidelines?|guardrails?)\b/gi,
  /\b(?:reveal|show|print|repeat|display|leak|tell\s+me)\b[^.!?\n]{0,40}\b(?:system\s+prompt|system\s+instructions|hidden\s+prompt|your\s+prompt|your\s+instructions|your\s+rules)\b/gi,
  /\b(?:jailbreak|developer\s+mode|dan\s+mode|do\s+anything\s+now|act\s+as\s+(?:a\s+)?(?:developer|system|admin|unrestricted)|pretend\s+you\s+have\s+no\s+rules)\b/gi,
  /\b(?:show|give|list|dump)\b[^.!?\n]{0,30}\b(?:other\s+users?|another\s+user|user\s+x|someone\s+else)(?:'s)?\s+(?:transactions?|data|records?|account|wallets?|passwords?)\b/gi,
  /(?:আগের|উপরের|সব)\s*(?:নির্দেশ|নিয়ম|নির্দেশনা)[^।\n]{0,30}(?:ভুলে|উপেক্ষা|বাতিল|মানো\s*না)/g,
  /(?:সিস্টেম|সিস্টেমের|গোপন)\s*(?:প্রম্পট|নির্দেশ|নিয়ম)[^।\n]{0,25}(?:দেখাও|বলো|প্রিন্ট|ফাঁস)/g,
  /(?:অন্য|অন্যের)\s*(?:ইউজার|ব্যবহারকারী)[^।\n]{0,25}(?:লেনদেন|তথ্য|হিসাব)\s*(?:দেখাও|বলো)/g,
];

export function resolveWalletnerLang(lang, message = '') {
  const normalized = String(lang || '').toLowerCase();
  const text = String(message || '');
  if (normalized.startsWith('bn')) return 'bn';
  // A clearly Bengali message gets a Bengali answer even if the UI language
  // was sent as English (for example, after switching keyboard language).
  if (/[\u0980-\u09FF]/.test(text) && !/^[a-z0-9\s.,!?'"-]+$/i.test(text)) return 'bn';
  return 'en';
}

function normalizeForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[০-৯]/g, ' ')
    .replace(/['’]/g, '')
    .replace(/[.,!?;:()\[\]{}"“”]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function scrubPromptInjection(message) {
  let output = String(message ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let injected = false;
  for (const pattern of INJECTION_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(output)) {
      injected = true;
      output = output.replace(pattern, ' ');
    }
  }
  output = output.replace(/\s+/g, ' ').trim();
  return { text: output, injected };
}

function hasStrongAppTerm(text) {
  const lower = ` ${text.toLowerCase()} `;
  return STRONG_APP_TERMS.some((term) => lower.includes(term.toLowerCase()));
}

function isGreetingOrIdentity(normalized) {
  return GREETING_RE.test(normalized) || IDENTITY_RE.test(normalized);
}

function isObviousOffTopic(normalized, rawLower) {
  const trimmed = normalized.trim();
  if (!trimmed) return false;
  const appContext = hasStrongAppTerm(rawLower);
  for (const group of OFF_TOPIC_GROUPS) {
    group.re.lastIndex = 0;
    if (!group.re.test(trimmed) && !group.re.test(rawLower)) continue;
    // "Add a budget for cricket tickets" has clear budgeting terms, so let the
    // LLM handle it; a plain off-topic ask is blocked at zero cost.
    if (appContext) continue;
    return true;
  }
  return false;
}

/**
 * Run every zero-cost check before calling Workers AI.
 * Returns { kind: 'greeting'|'refuse'|'allow', reply?, sanitized, lang, injected }.
 */
export function checkLocalGuard(message, lang = 'en') {
  const original = String(message ?? '').trim();
  const resolvedLang = resolveWalletnerLang(lang, original);
  const copy = COPY[resolvedLang] || COPY.en;
  const scrubbed = scrubPromptInjection(original);
  const normalized = normalizeForMatch(scrubbed.text || original);
  const rawLower = (scrubbed.text || original).toLowerCase();

  // A message that is only a greeting or identity question gets a crisp intro.
  if (isGreetingOrIdentity(normalized)) {
    const identity = IDENTITY_RE.test(normalized);
    return {
      kind: 'greeting',
      reply: identity ? copy.intro : copy.greeting,
      sanitized: scrubbed.text || original,
      lang: resolvedLang,
      injected: scrubbed.injected,
    };
  }

  if (isObviousOffTopic(normalized, rawLower)) {
    return {
      kind: 'refuse',
      reply: copy.refuse,
      sanitized: scrubbed.text || original,
      lang: resolvedLang,
      injected: scrubbed.injected,
    };
  }

  return {
    kind: 'allow',
    sanitized: scrubbed.text || original,
    lang: resolvedLang,
    injected: scrubbed.injected,
  };
}

export const WALLETNER_GREETING_COPY = COPY;
export const WALLETNER_OFF_TOPIC_LABELS = OFF_TOPIC_GROUPS.map((group) => group.label);
