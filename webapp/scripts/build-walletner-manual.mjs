/**
 * Build Walletner's compact manual index.
 *
 * Sources:
 *   - docs/walletner-extra-guide.md (curated from the bilingual PDF manuals and live screens)
 *   - README.md (app feature summary)
 *   - public/docs/**\/*.md and **\/*.txt (markdown/text manuals when present)
 *
 * The PDFs in public/docs stay untouched because Node built-ins cannot parse
 * PDF reliably; the curated guide mirrors their user-facing content.
 * Run: node scripts/build-walletner-manual.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const repoRoot = path.resolve(root, '..');

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

function parseKeywordLine(line) {
  return String(line || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function cleanContent(text) {
  return String(text || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Parse `## Heading` chunks with optional `Keywords EN:` / `Keywords BN:` lines. */
function parseMarkdownSections(text, sourceName) {
  const source = String(text || '').replace(/\r\n/g, '\n');
  const parts = source.split(/^##\s+/m).slice(1);
  const sections = [];
  for (const part of parts) {
    const lines = part.split('\n');
    const title = lines.shift().trim();
    if (!title) continue;
    let body = lines.join('\n');
    const idMatch = body.match(/<!--\s*id:\s*([a-z0-9-]+)\s*-->/i);
    const id = idMatch ? idMatch[1].toLowerCase() : slugify(title);
    const keywordsEn = [];
    const keywordsBn = [];
    const kept = [];
    for (const line of body.split('\n')) {
      const en = line.match(/^\s*Keywords EN:\s*(.+)$/i);
      const bn = line.match(/^\s*Keywords BN:\s*(.+)$/i);
      if (en) keywordsEn.push(...parseKeywordLine(en[1]));
      else if (bn) keywordsBn.push(...parseKeywordLine(bn[1]));
      else kept.push(line);
    }
    body = cleanContent(kept.join('\n'));
    if (!body) continue;
    sections.push({
      id,
      title,
      keywordsEn: [...new Set(keywordsEn.map((x) => x.toLowerCase()))],
      keywordsBn: [...new Set(keywordsBn)],
      content: body,
      source: sourceName,
    });
  }
  return sections;
}

function collectMarkdownFrom(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', '.git', 'screenshots', 'icons', 'img'].includes(entry.name)) continue;
      out.push(...collectMarkdownFrom(full));
    } else if (/\.(md|txt)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function slugList(items) {
  return [...new Set(items.map((item) => slugify(item)))];
}

function mergeSections(primary, extras) {
  const byId = new Map(primary.map((section) => [section.id, section]));
  for (const extra of extras) {
    const existing = byId.get(extra.id);
    if (existing) {
      if (!existing.content.includes(extra.content)) existing.content = `${existing.content}\n\n${extra.content}`;
      existing.keywordsEn = [...new Set([...existing.keywordsEn, ...extra.keywordsEn])];
      existing.keywordsBn = [...new Set([...existing.keywordsBn, ...extra.keywordsBn])];
    } else {
      primary.push(extra);
      byId.set(extra.id, extra);
    }
  }
  return primary;
}

const guidePath = path.join(root, 'docs', 'walletner-extra-guide.md');
const guideSections = parseMarkdownSections(readText(guidePath), 'walletner-extra-guide.md');
if (!guideSections.length) {
  throw new Error('No manual sections found in docs/walletner-extra-guide.md');
}

// Read the real user manual files when they are markdown/text. The PDFs are
// mirrored in the curated guide above because this script uses only Node built-ins.
const publicDocs = path.join(root, 'public', 'docs');
const extraDocs = collectMarkdownFrom(publicDocs)
  .filter((file) => !file.endsWith('walletner-extra-guide.md'))
  .flatMap((file) => parseMarkdownSections(readText(file), path.relative(root, file)));

const readme = readText(path.join(repoRoot, 'README.md'));
let readmeSections = parseMarkdownSections(readme, 'README.md').filter((section) => (
  ['app-overview', 'getting-started', 'backup-export', 'themes-skins', 'sync-offline'].includes(section.id)
));
// Keep README's feature list as a compact overview note, without replacing the
// curated step-by-step content.
const whatItDoes = readme.match(/## What the app does\s+([\s\S]*?)(?:\n---|\n## )/);
if (whatItDoes) {
  const bullets = whatItDoes[1]
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.replace(/^-\s*/, ''))
    .slice(0, 14);
  if (bullets.length) {
    const overview = guideSections.find((section) => section.id === 'app-overview');
    const note = `Manual summary: ${bullets.join('; ')}.`;
    if (overview && !overview.content.includes('Manual summary:')) overview.content = `${overview.content}\n\n${note}`;
    readmeSections = [];
  }
}

const merged = mergeSections(guideSections, [...extraDocs, ...readmeSections]);
// Keep content compact (~180-320 words per section) so 3 retrieved chunks stay small.
for (const section of merged) {
  const words = section.content.split(/\s+/).filter(Boolean);
  if (words.length > 330) section.content = `${words.slice(0, 330).join(' ')}…`;
}

const toc = merged.map((section) => `- ${section.id}: ${section.title}`).join('\n');

const output = `/**
 * Generated by scripts/build-walletner-manual.mjs. Do not edit by hand.
 * Sources: docs/walletner-extra-guide.md, public/docs markdown/text files, README.md.
 */

export const MANUAL_TOC = ${JSON.stringify(toc)};

export const MANUAL_SECTIONS = ${JSON.stringify(merged.map(({ id, title, keywordsEn, keywordsBn, content }) => ({
  id, title, keywordsEn, keywordsBn, content,
})), null, 2)};

const SYNONYM_GROUPS = [
  ['mrt', 'metro', 'rapid pass', 'rapidpass', 'nfc', 'metro card', 'মেট্রো', 'মেট্রো কার্ড', 'র‍্যাপিড', 'র‍্যাপিড পাস', 'এনএফসি', 'কার্ড'],
  ['budget', 'cap', 'limit', 'spending limit', 'বাজেট', 'সীমা', 'খরচের সীমা'],
  ['expense', 'spend', 'spending', 'cost', 'খরচ', 'ব্যয়', 'লেনদেন'],
  ['income', 'salary', 'earn', 'earning', 'আয়', 'বেতন'],
  ['wallet', 'cash', 'bkash', 'nagad', 'bank', 'card', 'ওয়ালেট', 'ক্যাশ', 'বিকাশ', 'নগদ', 'ব্যাংক', 'কার্ড'],
  ['goal', 'target', 'saving', 'savings', 'লক্ষ্য', 'সঞ্চয়', 'সঞ্চয়ের লক্ষ্য'],
  ['recurring', 'repeat', 'bill', 'subscription', 'পুনরাবৃত্ত', 'রিপিট', 'বিল', 'সাবস্ক্রিপশন'],
  ['sync', 'offline', 'outbox', 'queue', 'reconnect', 'সিঙ্ক', 'অফলাইন', 'পুনঃসংযোগ'],
  ['export', 'backup', 'import', 'json', 'csv', 'excel', 'pdf', 'report', 'এক্সপোর্ট', 'ব্যাকআপ', 'আমদানি', 'রিপোর্ট', 'পিডিএফ'],
  ['theme', 'skin', 'glass', 'liquid glass', 'vertex', 'classic', 'dark mode', 'থিম', 'স্কিন', 'গ্লাস', 'ভার্টেক্স', 'ক্লাসিক'],
  ['language', 'bangla', 'bengali', 'translate', 'ভাষা', 'বাংলা', 'অনুবাদ'],
  ['receipt', 'photo', 'image', 'রসিদ', 'ছবি'],
  ['login', 'signin', 'sign in', 'sign up', 'otp', 'password', 'account delete', 'delete account', 'লগইন', 'ওটিপি', 'পাসওয়ার্ড', 'অ্যাকাউন্ট মুছুন', 'মুছে ফেলুন'],
  ['family', 'household', 'shared wallet', 'পরিবার', 'সংসার', 'শেয়ার্ড'],
  ['trip', 'tour', 'group trip', 'ভ্রমণ', 'ট্যুর', 'ট্রিপ'],
  ['walletner', 'ai', 'assistant', 'chat', 'premium', 'ওয়ালেটনার', 'এআই', 'সহকারী', 'চ্যাট', 'প্রিমিয়াম'],
  ['install', 'pwa', 'home screen', 'notification', 'reminder', 'ইনস্টল', 'নোটিফিকেশন', 'রিমাইন্ডার'],
];

const STOP_WORDS = new Set(['the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'do', 'does', 'how', 'can', 'i', 'my', 'me', 'you', 'your', 'it', 'this', 'that', 'with', 'from', 'about', 'what', 'where', 'when', 'why', 'please', 'tell', 'show', 'help', 'এবং', 'কি', 'কী', 'কিভাবে', 'কীভাবে', 'আমি', 'আমার', 'আমাকে', 'এই', 'সেই', 'একটি', 'করতে', 'করব', 'হয়', 'করে', 'থেকে', 'জন্য', 'কি', 'না']);

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[০-৯]/g, (digit) => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)))
    .replace(/[^a-z0-9\\u0980-\\u09FF]+/g, ' ')
    .trim();
}

function tokenize(value) {
  const normalized = normalizeText(value);
  if (!normalized) return [];
  const raw = normalized.split(/\\s+/).filter(Boolean);
  const tokens = new Set();
  for (const token of raw) {
    if (token.length >= 2 && !STOP_WORDS.has(token)) tokens.add(token);
  }
  return [...tokens];
}

function includesPhrase(haystack, phrase) {
  return Boolean(phrase) && haystack.includes(phrase);
}

/**
 * Zero-cost bilingual keyword matcher. Returns the most relevant manual
 * sections (default 3) for the user's query or language.
 */
export function retrieveManualSections(query, lang = 'en', maxSections = 3) {
  const normalized = normalizeText(query);
  if (!normalized) return [];
  const queryTokens = tokenize(query);
  const queryWords = normalized.split(/\\s+/);
  const expanded = new Set(queryTokens);
  for (const group of SYNONYM_GROUPS) {
    const hit = group.some((term) => includesPhrase(normalized, normalizeText(term)));
    if (hit) for (const term of group) for (const token of tokenize(term)) expanded.add(token);
  }
  // Also match multi-word phrases against normalized text.
  const scored = MANUAL_SECTIONS.map((section) => {
    const titleText = normalizeText(section.title);
    const keywordText = normalizeText([...(section.keywordsEn || []), ...(section.keywordsBn || [])].join(' '));
    const bodyText = normalizeText(section.content);
    let score = 0;
    for (const token of queryTokens) {
      if (titleText.includes(token)) score += 5;
      if (keywordText.includes(token)) score += 4;
      if (bodyText.includes(token)) score += 1;
    }
    for (const token of expanded) {
      if (!queryTokens.includes(token)) {
        if (keywordText.includes(token)) score += 1.5;
        else if (bodyText.includes(token)) score += 0.4;
      }
    }
    for (const phrase of [...queryWords, normalized]) {
      if (phrase.length >= 4 && keywordText.includes(phrase)) score += 3;
      if (phrase.length >= 4 && titleText.includes(phrase)) score += 4;
    }
    // The language hint gives a small boost to sections with matching keywords.
    if (lang === 'bn' && (section.keywordsBn || []).length) {
      for (const token of queryTokens) if ((section.keywordsBn || []).some((kw) => normalizeText(kw).includes(token))) score += 1;
    }
    return { section, score };
  }).filter((item) => item.score > 0);

  scored.sort((a, b) => b.score - a.score);
  const limit = Math.max(1, Math.min(4, Number(maxSections) || 3));
  if (!scored.length) {
    return MANUAL_SECTIONS.filter((section) => ['app-overview', 'walletner-ai', 'account-auth'].includes(section.id)).slice(0, limit);
  }
  return scored.slice(0, limit).map(({ section }) => section);
}
`;

const outPath = path.join(root, 'src', 'walletner-manual.js');
fs.writeFileSync(outPath, output, 'utf8');
console.log(`Walletner manual built: ${merged.length} sections -> ${path.relative(root, outPath)}`);
