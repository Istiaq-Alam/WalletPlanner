/**
 * Walletner screen: premium AI chat with local Budget Alerts fallback and
 * confirmation cards for transaction/budget proposals. Free accounts see the
 * local alerts plus the WalletPremium Bundle upsell.
 */

import { loadAll, budgetProgress } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtWalletMoney, fmtDate, fmtMonth, icon, toast, confirmSheet, setBusy,
  parseAmountToMinor, currentMonth, spinner,
} from '../ui.js';
import {
  getMeta, getWalletnerMessages, putWalletnerMessage, clearWalletnerMessages,
  trimWalletnerMessages,
} from '../db-offline.js';
import {
  walletnerAccess, buildWalletnerContext, buildLocalBudgetAlerts, walletnerHistory,
  sendWalletnerMessage, fetchWalletnerQuota, fetchWalletnerAlertBrief,
  commitProposedTransactions, commitProposedBudgets, commitProposedDeletes,
  commitProposedActions,
} from '../walletner-client.js';
import { refreshEntitlements, isOnline, authToken } from '../api.js';
import { t, currentLanguage, translateCategoryName, translateWalletName } from '../i18n.js';
import { bindChatViewport } from '../chat-viewport.js';
import {
  CHAT_REACTIONS, getReactionMeta, openReactionPopover, bindChatLongPress,
  closeReactionPopover, playReactionBurst,
} from '../chat-reactions.js';

let renderSeq = 0;
let sending = false;
let briefLoading = false;
let viewportCleanup = null;
const WALLETNER_AVATAR = '/img/walletner-avatar.jpeg';
const SUGGESTION_KEYS = ['walletner.suggest1', 'walletner.suggest2', 'walletner.suggest3', 'walletner.suggest4'];

function walletnerReactionLabels() {
  const labels = { menu: t('walletner.reactMenu') };
  for (const meta of CHAT_REACTIONS) labels[meta.id] = t(`walletner.${meta.labelKey}`);
  return labels;
}

function nl2br(value) {
  return escapeHtml(value).replace(/\n/g, '<br>');
}

/**
 * Normalize model markdown before parsing. Models sometimes return a whole
 * answer on one line with inline bullets/numbered items; break those into
 * real lines so the structured renderer can organize them.
 */
function normalizeAssistantMarkdown(value) {
  const original = String(value ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  const singleLine = !original.includes('\n');
  let text = original.replace(/^\s*```[a-z0-9_-]*\s*$/gim, '');
  // Break headings packed on one line or placed after a sentence.
  text = text.replace(/([^\n])\s+(#{1,6}\s+)/g, '$1\n$2');
  text = text.replace(/([:.!?)])\s*(#{1,6}\s+)/g, '$1\n$2');
  // Break inline bullets/numbers that follow a colon or sentence ending.
  text = text.replace(/([:.!?)])\s+[-•*]\s+/g, '$1\n- ');
  text = text.replace(/([:.!?)])\s+(\d{1,2})[.)]\s+/g, '$1\n$2. ');
  // Also break them after a bold label, for example "**Categories:** 1. Food".
  text = text.replace(/(:\*\*)\s+[-•*]\s+/g, '$1\n- ');
  text = text.replace(/(:\*\*)\s+(\d{1,2})[.)]\s+/g, '$1\n$2. ');
  // Numbered steps often start with a bold label and have no punctuation
  // before them in one-line answers.
  text = text.replace(/\s+(\d{1,2})[.)]\s+(?=\*\*)/g, '\n$1. ');
  // Break a quote marker and text after a closing quote.
  text = text.replace(/([.!?)])\s+>\s?/g, '$1\n> ');
  text = text.replace(/^(>\s*["“][^"”\n]+["”])\s+(?=[A-Z\u0980-\u09FF])/gm, '$1\n');
  // Split packed bullet lists, while keeping a one-dash explanation inside
  // a normal multiline list item.
  text = text.split('\n').map((line) => {
    const markers = (line.match(/\s[-•]\s/g) || []).length;
    const startsBullet = /^\s*[-•]\s+/.test(line);
    if (markers >= 2 || (singleLine && startsBullet && markers >= 1)) {
      return line.replace(/\s+[-•]\s+/g, '\n- ');
    }
    return line;
  }).join('\n');
  // Break an inline bold heading that starts after a sentence.
  text = text.split('\n').map((line) => line.replace(
    /([a-z0-9%)])\s+(\*\*[A-Z\u0980-\u09FF][^*\n]{1,70}:\*\*)/g, '$1\n$2',
  )).join('\n');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/** Escape HTML first; then allow only safe inline markdown. */
function inlineAssistantMarkdown(raw) {
  let out = escapeHtml(String(raw ?? ''));
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, url) => {
    const href = String(url || '').replace(/&amp;/g, '&');
    if (!/^(?:https?:\/\/|mailto:)/i.test(href)) return label;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  // Never leave raw heading markers in rendered text.
  out = out.replace(/(^|\s)#{1,6}\s+/g, '$1');
  return out;
}

function isAssistantBlockStart(rawLine) {
  const line = String(rawLine || '').trim();
  return !line
    || /^#{1,6}\s*/.test(line)
    || /^[-*•–—]\s+/.test(line)
    || /^\d{1,2}[.)]\s+/.test(line)
    || /^>\s?/.test(line)
    || /^([-*_])\1{2,}$/.test(line)
    || /^\|.*\|$/.test(line)
    || /^\*\*[^*\n]{1,90}:?\*\*\s*$/.test(line)
    || /^\*\*[^*\n]{1,90}:\*\*\s+/.test(line);
}

function splitTableRow(line) {
  return String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function isTableSeparator(line) {
  const clean = String(line || '').trim();
  if (!clean.includes('-') || !clean.includes('|')) return false;
  const cells = splitTableRow(clean);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function renderMarkdownTable(headerLine, bodyLines) {
  const headerCells = splitTableRow(headerLine);
  const head = headerCells.map((cell) => `<th>${inlineAssistantMarkdown(cell)}</th>`).join('');
  const rows = bodyLines.map((line) => {
    const cells = splitTableRow(line);
    while (cells.length < headerCells.length) cells.push('');
    return `<tr>${cells.slice(0, headerCells.length).map((cell) => `<td>${inlineAssistantMarkdown(cell)}</td>`).join('')}</tr>`;
  }).join('');
  return `<div class="wn-md-table-wrap"><table class="wn-md-table"><thead><tr>${head}</tr></thead>${rows ? `<tbody>${rows}</tbody>` : ''}</table></div>`;
}

/** Render an organized, XSS-safe assistant reply: headings, lists, tables, quotes, bold. */
function formatAssistantText(value) {
  const text = normalizeAssistantMarkdown(value);
  if (!text) return '';
  const lines = text.split('\n');
  const blocks = [];
  let index = 0;
  let lastBlockType = '';

  while (index < lines.length) {
    const line = lines[index].trim();
    if (!line) { index += 1; continue; }

    if (/^([-*_])\1{2,}$/.test(line)) {
      blocks.push('<hr class="wn-md-hr">');
      index += 1;
      lastBlockType = 'hr';
      continue;
    }

    if (/^\|.*\|$/.test(line) && isTableSeparator(lines[index + 1])) {
      const bodyLines = [];
      index += 2;
      while (index < lines.length && /^\|.*\|$/.test(lines[index].trim())) {
        bodyLines.push(lines[index].trim());
        index += 1;
      }
      blocks.push(renderMarkdownTable(line, bodyLines));
      lastBlockType = 'table';
      continue;
    }

    const heading = /^(#{1,6})\s*(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push(`<h4 class="wn-md-heading">${inlineAssistantMarkdown(heading[2])}</h4>`);
      index += 1;
      lastBlockType = 'heading';
      continue;
    }

    const boldOnly = /^\*\*([^*\n]{1,90}?)\*\*\s*:?\s*$/.exec(line);
    if (boldOnly) {
      blocks.push(`<h4 class="wn-md-heading">${inlineAssistantMarkdown(boldOnly[1].replace(/:\s*$/, ''))}</h4>`);
      index += 1;
      lastBlockType = 'heading';
      continue;
    }

    const boldLead = /^\*\*([^*\n]{1,90}):\*\*\s+(.+)$/.exec(line);
    if (boldLead) {
      blocks.push(`<h4 class="wn-md-heading">${inlineAssistantMarkdown(boldLead[1].replace(/:\s*$/, ''))}</h4>`);
      lines[index] = boldLead[2];
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quote = [];
      while (index < lines.length && /^>\s?/.test(lines[index].trim())) {
        quote.push(inlineAssistantMarkdown(lines[index].trim().replace(/^>\s?/, '')));
        index += 1;
      }
      blocks.push(`<blockquote class="wn-md-quote">${quote.join('<br>')}</blockquote>`);
      lastBlockType = 'quote';
      continue;
    }

    if (/^[-*•–—]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^[-*•–—]\s+/.test(lines[index].trim())) {
        const content = lines[index].trim().replace(/^[-*•–—]\s+/, '').replace(/\s+-\s+/g, ' — ');
        items.push(inlineAssistantMarkdown(content));
        index += 1;
      }
      const sublist = lastBlockType === 'ol' ? ' wn-md-sublist' : '';
      blocks.push(`<ul class="wn-md-list${sublist}">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`);
      lastBlockType = 'ul';
      continue;
    }

    if (/^\d{1,2}[.)]\s+/.test(line)) {
      const firstNumber = Number(/^(\d{1,2})[.)]\s+/.exec(line)[1]);
      const items = [];
      while (index < lines.length && /^\d{1,2}[.)]\s+/.test(lines[index].trim())) {
        items.push(inlineAssistantMarkdown(lines[index].trim().replace(/^\d{1,2}[.)]\s+/, '')));
        index += 1;
      }
      const startAttr = firstNumber > 1 ? ` start="${firstNumber}"` : '';
      blocks.push(`<ol class="wn-md-list"${startAttr}>${items.map((item) => `<li>${item}</li>`).join('')}</ol>`);
      lastBlockType = 'ol';
      continue;
    }

    const paragraph = [];
    while (index < lines.length && !isAssistantBlockStart(lines[index])) {
      paragraph.push(inlineAssistantMarkdown(lines[index].trim()));
      index += 1;
    }
    if (paragraph.length) {
      blocks.push(`<p>${paragraph.join('<br>')}</p>`);
      lastBlockType = 'p';
    } else {
      // Unknown marker line: keep its text visible without raw markdown symbols.
      blocks.push(`<p>${inlineAssistantMarkdown(lines[index].trim())}</p>`);
      index += 1;
      lastBlockType = 'p';
    }
  }
  return blocks.join('');
}

function walletnerAvatarHtml(extraClass = '') {
  return `<span class="wn-avatar${extraClass ? ` ${extraClass}` : ''}" aria-hidden="true"><img src="${WALLETNER_AVATAR}" alt="" width="28" height="28" decoding="async"></span>`;
}

function typingBubbleHtml() {
  return `
    <div class="wn-msg is-assistant is-typing" role="status" aria-live="polite">
      ${walletnerAvatarHtml()}
      <div class="wn-msg-body">
        <div class="wn-bubble wn-typing-bubble">
          <span class="wn-typing-label">${escapeHtml(t('walletner.typing'))}</span>
          <span class="wn-typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
        </div>
      </div>
    </div>`;
}

function alertIconName(tone) {
  return tone === 'ok' ? 'check' : tone === 'info' ? 'budget' : 'alert';
}

function quotaMessage(error) {
  const map = {
    cooldown: 'walletner.quotaCooldown',
    burst_limit: 'walletner.quotaBurst',
    user_daily_limit: 'walletner.quotaUser',
    global_daily_limit: 'walletner.quotaGlobal',
  };
  if (error?.code && map[error.code]) return t(map[error.code]);
  if (error?.status === 429 && error.message) return error.message;
  return '';
}

function renderAlerts(alerts) {
  return `<div class="wn-alert-list">
    ${(alerts || []).map((alert) => `
      <div class="wn-alert is-${escapeHtml(alert.tone || 'info')}">
        <span class="wn-alert-icon">${icon(alertIconName(alert.tone), 16)}</span>
        <div class="wn-alert-main">
          <p class="alert-title">${escapeHtml(alert.title)}</p>
          <p class="alert-detail">${escapeHtml(alert.detail)}</p>
        </div>
        ${alert.value ? `<span class="wn-alert-value">${escapeHtml(alert.value)}</span>` : ''}
      </div>`).join('')}
  </div>`;
}

function proposalDateLabel(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return '';
  const [year, month, day] = String(date).split('-').map(Number);
  const ms = new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
  return Number.isFinite(ms) ? fmtDate(ms, 'short') : String(date);
}

function categoryOptions(type, selectedId, categories) {
  const list = (categories || []).filter((category) => (
    String(category.type || '').toLowerCase() === (type === 'income' ? 'income' : 'expense')
  ));
  if (!list.length) return `<option value="">${escapeHtml(t('transactions.uncategorised'))}</option>`;
  return list.map((category) => `
    <option value="${escapeHtml(category.id)}" ${category.id === selectedId ? 'selected' : ''}>${escapeHtml(translateCategoryName(category))}</option>`).join('');
}

function walletOptions(selectedId, wallets) {
  return (wallets || []).map((wallet) => `
    <option value="${escapeHtml(wallet.id)}" ${wallet.id === selectedId ? 'selected' : ''}>${escapeHtml(translateWalletName(wallet))}</option>`).join('');
}

function actionSummary(action, baseCurrency) {
  const money = (value, currency) => fmtMoney(parseAmountToMinor(String(value ?? ''), currency || baseCurrency), { currency: currency || baseCurrency });
  const kind = String(action?.kind || '');
  const title = t(`walletner.action.${kind}`);
  let detail = '';
  if (kind === 'create_wallet') {
    detail = t('walletner.action.walletDetail', {
      type: t(`walletTypes.${action.walletType || 'cash'}`), currency: action.currency || baseCurrency,
      amount: money(action.openingBalance, action.currency),
    });
  } else if (kind === 'create_category') {
    detail = t(action.categoryType === 'income' ? 'dashboard.income' : 'dashboard.expense');
  } else if (kind === 'create_goal') {
    detail = t('walletner.action.goalDetail', {
      target: money(action.targetAmount, action.currency), wallet: action.walletName || t('walletner.action.noWallet'),
    });
  } else if (kind === 'create_transfer') {
    detail = t('walletner.action.transferDetail', {
      from: action.fromWalletName || '', to: action.toWalletName || '',
      amount: money(action.amount, action.currency),
    });
  } else if (kind === 'create_recurring') {
    detail = t('walletner.action.recurringDetail', {
      amount: money(action.amount, action.currency), category: action.categoryName || '',
      repeat: t(`settings.repeat${String(action.repeatType || 'monthly').replace(/^./, (ch) => ch.toUpperCase())}`),
    });
  } else if (kind === 'update_settings') {
    const parts = [];
    if (action.monthlyIncome !== null && action.monthlyIncome !== undefined) {
      parts.push(t('walletner.action.incomeValue', { amount: money(action.monthlyIncome, action.currency) }));
    }
    if (action.monthlySavingsTarget !== null && action.monthlySavingsTarget !== undefined) {
      parts.push(t('walletner.action.savingsValue', { amount: money(action.monthlySavingsTarget, action.currency) }));
    }
    detail = parts.join(' · ');
  }
  return { title, detail, name: action?.name || '' };
}

function renderProposal(proposal, msgId, propIndex, data) {
  if (proposal.committed) {
    const label = proposal.kind === 'delete_transaction' ? t('walletner.proposalRemoved')
      : proposal.kind === 'action' ? t('walletner.actionApplied')
        : t('walletner.proposalSaved');
    return `<div class="wn-prop-done">${icon('check', 15)} <span>${escapeHtml(label)}</span></div>`;
  }
  if (proposal.dismissed) return '';
  const attrs = `data-wn-proposal="${escapeHtml(msgId)}" data-wn-prop="${propIndex}"`;
  const baseCurrency = data?.settings?.currency || 'BDT';
  if (proposal.kind === 'delete_transaction') {
    const entries = Array.isArray(proposal.entries) ? proposal.entries : [];
    return `
      <div class="wn-proposal is-delete" ${attrs}>
        <div class="wn-proposal-head">
          <span class="wn-proposal-icon">${icon('trash', 18)}</span>
          <div>
            <strong>${escapeHtml(t('walletner.removeConfirmTitle'))}</strong>
            <p>${escapeHtml(t('walletner.removeConfirmHint'))}</p>
          </div>
        </div>
        <div class="wn-prop-rows">
          ${entries.map((entry) => {
            const type = entry.type === 'income' ? 'income' : 'expense';
            const currency = entry.currency || baseCurrency;
            const minor = parseAmountToMinor(String(entry.amount ?? ''), currency);
            const dateLabel = proposalDateLabel(entry.date);
            return `
              <div class="wn-prop-row">
                <div class="wn-prop-summary">
                  <span class="wn-tag is-${type}">${escapeHtml(t(type === 'income' ? 'dashboard.income' : 'dashboard.expense'))}</span>
                  <strong class="wn-prop-amount">${escapeHtml(fmtWalletMoney(minor, currency))}</strong>
                  ${dateLabel ? `<span class="wn-prop-date">${escapeHtml(dateLabel)}</span>` : ''}
                </div>
                <p class="wn-prop-note-text">${escapeHtml([entry.category, entry.wallet, entry.note].filter(Boolean).join(' · ') || t('transactions.uncategorised'))}</p>
              </div>`;
          }).join('')}
        </div>
        <div class="wn-prop-error" data-wn-error hidden></div>
        <div class="wn-proposal-actions">
          <button class="btn" type="button" data-wn-dismiss>${escapeHtml(t('walletner.dismiss'))}</button>
          <button class="btn danger" type="button" data-wn-confirm>${icon('trash', 16)} ${escapeHtml(t('walletner.confirmRemove'))}</button>
        </div>
      </div>`;
  }
  if (proposal.kind === 'action') {
    const actions = Array.isArray(proposal.actions) ? proposal.actions : [];
    return `
      <div class="wn-proposal is-action" ${attrs}>
        <div class="wn-proposal-head">
          <span class="wn-proposal-icon">${icon('sparkles', 18)}</span>
          <div>
            <strong>${escapeHtml(t('walletner.actionConfirmTitle'))}</strong>
            <p>${escapeHtml(t('walletner.actionConfirmHint'))}</p>
          </div>
        </div>
        <div class="wn-prop-rows">
          ${actions.map((action) => {
            const summary = actionSummary(action, baseCurrency);
            return `
              <div class="wn-prop-row">
                <div class="wn-prop-summary">
                  <span class="wn-tag">${escapeHtml(summary.title)}</span>
                  ${summary.name ? `<strong class="wn-prop-amount">${escapeHtml(summary.name)}</strong>` : ''}
                </div>
                ${summary.detail ? `<p class="wn-prop-note-text">${escapeHtml(summary.detail)}</p>` : ''}
              </div>`;
          }).join('')}
        </div>
        <div class="wn-prop-error" data-wn-error hidden></div>
        <div class="wn-proposal-actions">
          <button class="btn" type="button" data-wn-dismiss>${escapeHtml(t('walletner.dismiss'))}</button>
          <button class="btn primary" type="button" data-wn-confirm>${icon('check', 16)} ${escapeHtml(t('walletner.confirmApply'))}</button>
        </div>
      </div>`;
  }
  if (proposal.kind === 'budget') {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(proposal.month || ''));
    const monthLabel = match ? fmtMonth(Number(match[1]), Number(match[2])) : String(proposal.month || '');
    const overall = Number(proposal.overallCap) > 0
      ? fmtMoney(parseAmountToMinor(String(proposal.overallCap), baseCurrency), { currency: baseCurrency })
      : t('walletner.noOverallCap');
    const caps = Array.isArray(proposal.categoryCaps) ? proposal.categoryCaps : [];
    const categoryById = new Map((data?.categories || []).map((category) => [category.id, category]));
    return `
      <div class="wn-proposal is-budget" ${attrs}>
        <div class="wn-proposal-head">
          <span class="wn-proposal-icon">${icon('budget', 18)}</span>
          <div>
            <strong>${escapeHtml(t('walletner.budgetConfirmTitle'))}</strong>
            <p>${escapeHtml(t('walletner.confirmHint'))}</p>
          </div>
        </div>
        <div class="wn-budget-rows">
          <div class="wn-budget-row">
            <span>${escapeHtml(t('walletner.budgetMonth'))}</span>
            <strong>${escapeHtml(monthLabel)}</strong>
          </div>
          <div class="wn-budget-row">
            <span>${escapeHtml(t('walletner.overallBudget'))}</span>
            <strong>${escapeHtml(overall)}</strong>
          </div>
          ${proposal.isEveryMonth ? `<p class="wn-prop-note">${icon('repeat', 13)} ${escapeHtml(t('walletner.repeatsMonthly'))}</p>` : ''}
          ${caps.length ? `
            <p class="wn-budget-caps-title">${escapeHtml(t('walletner.categoryCaps'))}</p>
            ${caps.map((cap) => {
              const category = categoryById.get(cap.categoryId);
              const amount = fmtMoney(parseAmountToMinor(String(cap.amount), baseCurrency), { currency: baseCurrency });
              return `<div class="wn-budget-row"><span>${escapeHtml(category ? translateCategoryName(category) : cap.categoryId)}</span><strong>${escapeHtml(amount)}</strong></div>`;
            }).join('')}` : ''}
        </div>
        <div class="wn-prop-error" data-wn-error hidden></div>
        <div class="wn-proposal-actions">
          <button class="btn" type="button" data-wn-dismiss>${escapeHtml(t('walletner.dismiss'))}</button>
          <button class="btn primary" type="button" data-wn-confirm>${icon('check', 16)} ${escapeHtml(t('walletner.applyBudget'))}</button>
        </div>
      </div>`;
  }

  const entries = Array.isArray(proposal.entries) ? proposal.entries : [];
  return `
    <div class="wn-proposal" ${attrs}>
      <div class="wn-proposal-head">
        <span class="wn-proposal-icon">${icon('sparkles', 18)}</span>
        <div>
          <strong>${escapeHtml(t('walletner.confirmTransactions', { count: entries.length }))}</strong>
          <p>${escapeHtml(t('walletner.confirmHint'))}</p>
        </div>
      </div>
      <div class="wn-prop-rows">
        ${entries.map((entry, index) => {
          const type = entry.type === 'income' ? 'income' : 'expense';
          const currency = entry.currency || baseCurrency;
          const minor = parseAmountToMinor(String(entry.amount ?? ''), currency);
          const dateLabel = proposalDateLabel(entry.date);
          return `
            <div class="wn-prop-row" data-wn-row="${index}">
              <div class="wn-prop-summary">
                <span class="wn-tag is-${type}">${icon(type === 'income' ? 'arrowDown' : 'arrowUp', 12)} ${escapeHtml(t(type === 'income' ? 'dashboard.income' : 'dashboard.expense'))}</span>
                <strong class="wn-prop-amount">${escapeHtml(fmtWalletMoney(minor, currency))}</strong>
                ${dateLabel ? `<span class="wn-prop-date">${escapeHtml(dateLabel)}</span>` : ''}
              </div>
              ${entry.note ? `<p class="wn-prop-note-text">${escapeHtml(entry.note)}</p>` : ''}
              <div class="wn-prop-fields">
                <label class="wn-prop-field">
                  <span>${escapeHtml(t('walletner.wallet'))}</span>
                  <select class="select wn-prop-select" data-wn-wallet aria-label="${escapeHtml(t('walletner.wallet'))}">
                    ${walletOptions(entry.walletId, data?.wallets)}
                  </select>
                </label>
                <label class="wn-prop-field">
                  <span>${escapeHtml(t('walletner.category'))}</span>
                  <select class="select wn-prop-select" data-wn-category aria-label="${escapeHtml(t('walletner.category'))}">
                    ${categoryOptions(type, entry.categoryId, data?.categories)}
                  </select>
                </label>
              </div>
              ${entry.needsReview ? `<p class="wn-review-note">${icon('info', 13)} ${escapeHtml(t('walletner.reviewEntry'))}</p>` : ''}
            </div>`;
        }).join('')}
      </div>
      <div class="wn-prop-error" data-wn-error hidden></div>
      <div class="wn-proposal-actions">
        <button class="btn" type="button" data-wn-dismiss>${escapeHtml(t('walletner.dismiss'))}</button>
        <button class="btn primary" type="button" data-wn-confirm>${icon('check', 16)} ${escapeHtml(t('walletner.confirm'))}</button>
      </div>
    </div>`;
}

function renderMessage(message, data) {
  if (message.role === 'user') {
    return `<div class="wn-msg is-user"><div class="wn-bubble"><p>${nl2br(message.text)}</p></div></div>`;
  }
  const proposals = Array.isArray(message.proposals) ? message.proposals : [];
  const localBadge = message.source === 'local'
    ? `<span class="wn-local-badge">${escapeHtml(t('walletner.localBadge'))}</span>`
    : '';
  const reactionMeta = getReactionMeta(message.reaction);
  const reaction = reactionMeta?.id || null;
  const reactionEmoji = reactionMeta?.emoji || '';
  const reactionLabel = reactionMeta ? t(`walletner.${reactionMeta.labelKey}`) : '';
  return `
    <div class="wn-msg is-assistant" data-wn-msg-id="${escapeHtml(message.id || '')}">
      ${walletnerAvatarHtml()}
      <div class="wn-msg-body">
        <div class="wn-bubble-wrap">
          <div class="wn-bubble wn-rich">${formatAssistantText(message.text || '')}${localBadge}</div>
          <span class="chat-react-badge wn-react-badge${reaction ? ` is-${reaction}` : ''}" data-wn-reaction-badge${reaction ? ` role="img" aria-label="${escapeHtml(reactionLabel)}"` : ' hidden'} aria-hidden="${reaction ? 'false' : 'true'}">${reactionEmoji}</span>
        </div>
        ${message.notice ? `<div class="wn-notice-links">
          <a class="btn sm" href="/">${escapeHtml(t('walletner.manualAdd'))}</a>
          <a class="btn sm" href="/analytics">${escapeHtml(t('walletner.viewAlerts'))}</a>
        </div>` : ''}
        ${proposals.map((proposal, index) => renderProposal(proposal, message.id, index, data)).join('')}
      </div>
    </div>`;
}

function renderThread(messages, data, typing = false) {
  if (!messages.length && !typing) {
    return `<div class="wn-empty">
      <span class="wn-empty-icon wn-empty-avatar" aria-hidden="true"><img src="${WALLETNER_AVATAR}" alt="" width="60" height="60" decoding="async"></span>
      <h2 class="wn-empty-title">${escapeHtml(t('walletner.emptyTitle'))}</h2>
      <p class="wn-empty-sub">${escapeHtml(t('walletner.emptySub'))}</p>
    </div>`;
  }
  return messages.map((message) => renderMessage(message, data)).join('') + (typing ? typingBubbleHtml() : '');
}

function suggestionsHtml() {
  return `
    <p class="wn-suggest-label">${escapeHtml(t('walletner.suggestionsLabel'))}</p>
    <div class="wn-suggestions" role="group" aria-label="${escapeHtml(t('walletner.suggestionsLabel'))}">
      ${SUGGESTION_KEYS.map((key) => `<button class="wn-suggest-chip" type="button" data-wn-suggest="${escapeHtml(t(key))}">${icon('sparkles', 13)} ${escapeHtml(t(key))}</button>`).join('')}
    </div>`;
}

function quotaChipText(quotaData) {
  if (!quotaData) return isOnline() && authToken() ? t('walletner.quotaUnknown') : t('walletner.offlineChip');
  if (quotaData.globalLimited) return t('walletner.quotaGlobal');
  return t('walletner.quota', { remaining: quotaData.remainingToday, limit: quotaData.userDailyLimit });
}

function updateQuotaDom(root, quotaData) {
  const chip = root.querySelector('[data-wn-quota]');
  if (!chip || !quotaData) return;
  chip.textContent = quotaChipText(quotaData);
  chip.classList.toggle('is-low', Number(quotaData.remainingToday) <= 2 || Boolean(quotaData.globalLimited));
}

let revealCleanup = null;

function cancelActiveReveal() {
  if (!revealCleanup) return;
  const stop = revealCleanup;
  revealCleanup = null;
  stop();
}

/** Type out a newly arrived assistant reply inside its rendered markdown. */
function startAssistantReveal(root, messageId) {
  cancelActiveReveal();
  if (!messageId || typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const scroller = root.querySelector('[data-wn-scroll]');
  const msg = [...root.querySelectorAll('[data-wn-msg-id]')].find((el) => el.dataset.wnMsgId === String(messageId));
  const bubble = msg?.querySelector('.wn-bubble.wn-rich');
  if (!msg || !bubble) return;
  msg.classList.add('is-revealing');
  const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest('.wn-local-badge')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const entries = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const full = node.nodeValue;
    if (!full) continue;
    entries.push({ node, full, shown: 0 });
    node.nodeValue = '';
  }
  const total = entries.reduce((sum, entry) => sum + entry.full.length, 0);
  if (!total) {
    msg.classList.remove('is-revealing');
    return;
  }
  const duration = Math.min(2600, Math.max(650, total * 4.2));
  let started = 0;
  let rafId = 0;
  let done = false;
  const nearBottom = () => {
    if (!scroller) return false;
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160;
  };
  let follow = nearBottom();
  const onScroll = () => { follow = nearBottom(); };
  scroller?.addEventListener('scroll', onScroll, { passive: true });
  function finish() {
    if (done) return;
    done = true;
    cancelAnimationFrame(rafId);
    scroller?.removeEventListener('scroll', onScroll);
    for (const entry of entries) entry.node.nodeValue = entry.full;
    msg.classList.remove('is-revealing');
    if (revealCleanup === finish) revealCleanup = null;
  }
  revealCleanup = finish;
  const paintProgress = (count) => {
    let left = count;
    for (const entry of entries) {
      const take = Math.min(entry.full.length, Math.max(0, left));
      if (entry.shown !== take) {
        entry.node.nodeValue = entry.full.slice(0, take);
        entry.shown = take;
      }
      left -= entry.full.length;
    }
  };
  const step = (timestamp) => {
    if (done) return;
    if (!bubble.isConnected || !msg.isConnected) { finish(); return; }
    if (!started) started = timestamp;
    const progress = Math.min(1, (timestamp - started) / duration);
    paintProgress(Math.floor(progress * total));
    if (progress >= 1) { finish(); return; }
    if (follow && scroller) scroller.scrollTop = scroller.scrollHeight;
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
}

function scrollBottom(root) {
  const jump = () => {
    const scroller = root.querySelector('[data-wn-scroll]');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  };
  jump();
  requestAnimationFrame(() => {
    jump();
    requestAnimationFrame(jump);
  });
}

/** Update one assistant message reaction in place without rebuilding the thread. */
function updateAssistantReactionDom(root, messageId, reaction, animate = true) {
  const msg = [...root.querySelectorAll('[data-wn-msg-id]')]
    .find((el) => el.dataset.wnMsgId === String(messageId));
  const badge = msg?.querySelector('[data-wn-reaction-badge]');
  if (!badge) return;
  const meta = getReactionMeta(reaction);
  const next = meta?.id || null;
  const bubble = msg?.querySelector('.wn-bubble');
  badge.classList.remove('is-pop', ...CHAT_REACTIONS.map((item) => `is-${item.id}`));
  bubble?.classList.remove('is-reacted');
  if (!next) {
    badge.hidden = true;
    badge.textContent = '';
    badge.setAttribute('aria-hidden', 'true');
    badge.removeAttribute('aria-label');
    badge.removeAttribute('role');
    return;
  }
  badge.hidden = false;
  badge.textContent = meta.emoji;
  badge.classList.add(`is-${next}`);
  badge.setAttribute('aria-hidden', 'false');
  badge.setAttribute('role', 'img');
  badge.setAttribute('aria-label', t(`walletner.${meta.labelKey}`));
  if (!animate) return;
  void badge.offsetWidth;
  badge.classList.add('is-pop');
  if (bubble) {
    void bubble.offsetWidth;
    bubble.classList.add('is-reacted');
    setTimeout(() => bubble.classList.remove('is-reacted'), 950);
    playReactionBurst(bubble, next);
  }
}

function paintThread(root, messages, data, typing = false) {
  cancelActiveReveal();
  const thread = root.querySelector('[data-wn-thread]');
  if (thread) thread.innerHTML = renderThread(messages, data, typing);
  const hasUser = messages.some((message) => message.role === 'user');
  const suggestions = root.querySelector('[data-wn-quick]');
  if (suggestions) suggestions.hidden = hasUser;
  const clearButton = root.querySelector('[data-wn-clear]');
  if (clearButton) clearButton.hidden = !messages.length;
}

function paywallMarkup(alerts) {
  return `
    <div class="walletner-scroll" data-wn-scroll>
      <div class="walletner-inner walletner-paywall">
        <section class="card wn-pay-hero">
          <span class="wn-pay-icon" aria-hidden="true"><img src="${WALLETNER_AVATAR}" alt="" width="64" height="64" decoding="async"></span>
          <span class="premium-badge">${icon('sparkles', 12)} ${escapeHtml(t('walletner.premiumBadge'))}</span>
          <h2 class="wn-pay-title">${escapeHtml(t('walletner.paywallTitle'))}</h2>
          <p class="wn-pay-desc">${escapeHtml(t('walletner.paywallDesc'))}</p>
        </section>
        <section class="card wn-pay-card">
          <ul class="wn-pay-features">
            ${['walletner.paywallF1', 'walletner.paywallF2', 'walletner.paywallF3', 'walletner.paywallF4'].map((key) => `
              <li><span class="wn-pay-check" aria-hidden="true">${icon('check', 14)}</span><span>${escapeHtml(t(key))}</span></li>`).join('')}
          </ul>
          <button class="btn primary wn-upgrade-btn" type="button" data-wn-upgrade>${icon('sparkles', 16)} ${escapeHtml(t('walletner.upgradeCta'))}</button>
          <p class="field-hint wn-pay-note">${escapeHtml(t('walletner.paywallNote'))}</p>
        </section>
        <section class="card wn-brief" aria-labelledby="wn-free-alerts-title">
          <div class="wn-brief-head">
            <div>
              <h2 class="card-title" id="wn-free-alerts-title">${escapeHtml(t('walletner.freeAlertsTitle'))}</h2>
              <p class="chart-sub">${escapeHtml(t('walletner.briefSub'))}</p>
            </div>
          </div>
          ${renderAlerts(alerts)}
        </section>
      </div>
    </div>`;
}

function chatMarkup(messages, alerts, data) {
  return `
    <div class="walletner-scroll" data-wn-scroll>
      <div class="wn-quota-row">
        <span class="wn-quota-chip" data-wn-quota>${escapeHtml(quotaChipText(null))}</span>
      </div>
      <div class="walletner-inner">
        ${alerts.length ? `<div class="wn-alert-strip" role="group" aria-label="${escapeHtml(t('walletner.alertsAria'))}">
          ${alerts.slice(0, 4).map((alert) => `
            <button class="wn-alert-pill is-${escapeHtml(alert.tone || 'info')}" type="button"
              data-wn-alert-prompt="${escapeHtml(t('walletner.alertPrompt', { title: alert.title }))}">
              ${icon(alertIconName(alert.tone), 13)}
              <span>${escapeHtml(alert.title)}</span>
              ${alert.value ? `<strong>${escapeHtml(alert.value)}</strong>` : ''}
            </button>`).join('')}
        </div>` : ''}
        <section class="card wn-brief" aria-labelledby="wn-brief-title">
          <div class="wn-brief-head">
            <div>
              <h2 class="card-title" id="wn-brief-title">${escapeHtml(t('walletner.briefTitle'))} <span class="wn-local-badge">${escapeHtml(t('walletner.localBadge'))}</span></h2>
              <p class="chart-sub">${escapeHtml(t('walletner.briefSub'))}</p>
            </div>
            <button class="pill-action wn-brief-btn" type="button" data-wn-brief ${!isOnline() ? 'disabled' : ''}>${icon('sparkles', 14)} <span>${escapeHtml(t(isOnline() ? 'walletner.briefAction' : 'walletner.offlineBrief'))}</span></button>
          </div>
          ${renderAlerts(alerts)}
          <div class="wn-brief-ai" data-brief-result hidden></div>
        </section>
        <div class="wn-thread" data-wn-thread aria-live="polite">${renderThread(messages, data)}</div>
        <div class="wn-quick" data-wn-quick ${messages.some((message) => message.role === 'user') ? 'hidden' : ''}>${suggestionsHtml()}</div>
      </div>
    </div>
    <form class="wn-composer" data-wn-form autocomplete="off">
      <div class="wn-composer-inner">
        <label class="sr-only" for="wn-input">${escapeHtml(t('walletner.inputLabel'))}</label>
        <textarea class="wn-input" id="wn-input" data-wn-input rows="1" maxlength="500"
          placeholder="${escapeHtml(t('walletner.inputPlaceholder'))}" enterkeyhint="send"></textarea>
        <button class="wn-send" type="submit" data-wn-send aria-label="${escapeHtml(t('walletner.send'))}">${icon('send', 19)}</button>
      </div>
      <p class="wn-disclaimer">${escapeHtml(t('walletner.cardHintPremium'))}</p>
    </form>`;
}

function screenHeader(access, hasMessages) {
  return `
    <header class="walletner-top">
      <a class="icon-btn walletner-back" href="/analytics" aria-label="${escapeHtml(t('walletner.back'))}" title="${escapeHtml(t('walletner.back'))}">${icon('arrowLeft', 20)}</a>
      <div class="walletner-title-wrap">
        <div class="walletner-title-row">
          <span class="wn-brand-avatar" aria-hidden="true"><img src="${WALLETNER_AVATAR}" alt="" width="34" height="34" decoding="async"></span>
          <h1 class="walletner-title">${escapeHtml(t('walletner.title'))}</h1>
          <span class="premium-badge">${icon('sparkles', 11)} ${escapeHtml(t('walletner.premiumBadge'))}</span>
        </div>
        <p class="walletner-sub">${escapeHtml(t('walletner.sub'))}</p>
      </div>
      ${access.allowed ? `<button class="icon-btn walletner-clear" type="button" data-wn-clear aria-label="${escapeHtml(t('walletner.clear'))}" title="${escapeHtml(t('walletner.clear'))}" ${hasMessages ? '' : 'hidden'}>${icon('trash', 18)}</button>` : ''}
    </header>`;
}

/** Keep the chat screen fixed while the keyboard opens and follow the newest
 * message; the shared helper also locks the page behind and allows scrolling. */
function bindViewport(root) {
  const screen = root.querySelector('.walletner-screen');
  if (!screen) return () => {};
  const cleanup = bindChatViewport({
    screen,
    scroller: root.querySelector('[data-wn-scroll]'),
    routePath: '/walletner',
  });
  return () => {
    closeReactionPopover();
    cleanup();
  };
}

export async function render(root) {
  const seq = ++renderSeq;
  viewportCleanup?.();
  viewportCleanup = null;
  closeReactionPopover();
  root.className = 'view view-walletner';
  root.innerHTML = `<div class="walletner-screen"><div class="wn-loading" role="status">${spinner()}<span>${escapeHtml(t('common.loading'))}</span></div></div>`;
  let entitlements = await getMeta('entitlements', null);
  if (isOnline() && authToken()) {
    const fresh = await refreshEntitlements();
    if (fresh) entitlements = fresh;
  }
  const access = walletnerAccess(entitlements);
  let data = null;
  let alerts = [];
  try {
    data = await loadAll();
    const month = currentMonth();
    alerts = buildLocalBudgetAlerts(budgetProgress(data, month.year, month.month));
  } catch { /* alerts fall back to empty; the AI still works when online */ }
  let messages = [];
  if (access.allowed) {
    try { messages = await getWalletnerMessages(); } catch { messages = []; }
  }
  if (seq !== renderSeq) return;
  root.innerHTML = `
    <div class="walletner-screen">
      ${screenHeader(access, messages.length > 0)}
      ${access.allowed ? chatMarkup(messages, alerts, data) : paywallMarkup(alerts)}
    </div>`;
  if (!access.allowed) {
    root.querySelector('[data-wn-upgrade]')?.addEventListener('click', async () => {
      const { openPremiumSheet } = await import('./family.js');
      openPremiumSheet({ root, planCode: 'bundle' });
    });
    return;
  }
  wireChat(root, { seq, data, alerts, messages });
  viewportCleanup = bindViewport(root);
  scrollBottom(root);
  if (isOnline() && authToken()) {
    fetchWalletnerQuota().then((quotaData) => {
      if (seq === renderSeq && quotaData) updateQuotaDom(root, quotaData);
    }).catch(() => {});
  }
}

function wireChat(root, state) {
  const { seq, data, alerts } = state;
  let messages = state.messages;
  const form = root.querySelector('[data-wn-form]');
  const input = root.querySelector('[data-wn-input]');

  const autoGrow = () => {
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 112)}px`;
  };
  input?.addEventListener('input', autoGrow);
  input?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form?.requestSubmit();
    }
  });

  const submitMessage = async (rawText) => {
    if (sending) return;
    const text = String(rawText ?? '').trim().slice(0, 500);
    if (!text) return;
    const sendButton = root.querySelector('[data-wn-send]');
    const sendIcon = sendButton ? sendButton.innerHTML : '';
    let premiumRevoked = false;
    let typing = false;
    sending = true;
    const paint = (isTyping, revealId = null) => {
      typing = isTyping;
      if (seq !== renderSeq || !root.querySelector('[data-wn-thread]')) return;
      paintThread(root, messages, data, isTyping);
      scrollBottom(root);
      if (revealId) startAssistantReveal(root, revealId);
    };
    try {
      const userMsg = await putWalletnerMessage({ role: 'user', text, created_at: Date.now() });
      messages.push(userMsg);
      if (input) {
        input.value = '';
        input.style.height = 'auto';
        // Keep the mobile keyboard open while Walletner replies.
        input.focus({ preventScroll: true });
      }
      paint(true);
      const history = walletnerHistory(messages.slice(0, -1));
      if (sendButton) {
        sendButton.disabled = true;
        sendButton.setAttribute('aria-busy', 'true');
        sendButton.innerHTML = spinner();
      }

      let replyData = null;
      try {
        const context = await buildWalletnerContext();
        replyData = await sendWalletnerMessage({ message: text, history, context, lang: currentLanguage() });
      } catch (error) {
        if (error?.code === 'premium_required') {
          premiumRevoked = true;
        } else {
          const quotaText = quotaMessage(error);
          const fallbackText = quotaText
            || (error?.status === 429 && error.message ? error.message : '')
            || (!isOnline() ? t('walletner.offline') : t('walletner.errorGeneric'));
          if (error?.details?.quota && seq === renderSeq) updateQuotaDom(root, error.details.quota);
          replyData = {
            reply: fallbackText,
            proposals: [],
            source: 'local',
            notice: quotaText ? 'quota' : (!isOnline() ? 'offline' : 'error'),
          };
        }
      }
      if (premiumRevoked) {
        toast(t('walletner.premium'), 'info');
        await render(root);
        return;
      }

      const savedAssistant = await putWalletnerMessage({
        role: 'assistant',
        text: replyData?.reply || t('walletner.empty'),
        proposals: Array.isArray(replyData?.proposals) ? replyData.proposals : [],
        source: replyData?.source || 'ai',
        notice: replyData?.notice || null,
        model: replyData?.model || null,
        created_at: Date.now(),
      });
      messages.push(savedAssistant);
      await trimWalletnerMessages(80);
      if (replyData?.quota && seq === renderSeq) updateQuotaDom(root, replyData.quota);
      paint(false, savedAssistant.id);
    } catch (error) {
      toast(t('common.couldNotSave', { message: error.message }), 'error');
    } finally {
      if (typing) paint(false);
      sending = false;
      if (sendButton?.isConnected) {
        sendButton.disabled = false;
        sendButton.removeAttribute('aria-busy');
        sendButton.innerHTML = sendIcon;
      }
      if (seq === renderSeq && input?.isConnected) {
        input.disabled = false;
        input.focus({ preventScroll: true });
      }
    }
  };

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    submitMessage(input?.value || '');
  });
  // Tapping send or a prompt chip must not steal focus from the text field.
  root.addEventListener('mousedown', (event) => {
    if (event.target.closest('[data-wn-send], [data-wn-suggest], [data-wn-alert-prompt]')) {
      event.preventDefault();
    }
  });
  root.querySelector('[data-wn-suggestions], [data-wn-quick]')?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-wn-suggest]');
    if (!chip) return;
    submitMessage(chip.dataset.wnSuggest || chip.textContent);
  });
  root.addEventListener('click', (event) => {
    const pill = event.target.closest('[data-wn-alert-prompt]');
    if (!pill) return;
    submitMessage(pill.dataset.wnAlertPrompt || '');
  });
  root.querySelector('[data-wn-clear]')?.addEventListener('click', async () => {
    const ok = await confirmSheet({
      title: t('walletner.clearTitle'),
      message: t('walletner.clearBody'),
      confirmLabel: t('walletner.clearConfirm'),
      danger: true,
    });
    if (!ok) return;
    await clearWalletnerMessages();
    messages = [];
    toast(t('walletner.cleared'));
    await render(root);
  });

  root.querySelector('[data-wn-brief]')?.addEventListener('click', async (event) => {
    if (briefLoading) return;
    const button = event.currentTarget;
    if (!isOnline()) {
      toast(t('walletner.offlineBrief'));
      return;
    }
    briefLoading = true;
    setBusy(button, true, t('walletner.briefLoading'));
    try {
      const context = await buildWalletnerContext();
      const brief = await fetchWalletnerAlertBrief({
        monthKey: context.monthKey,
        alerts,
        context,
        lang: currentLanguage(),
      });
      if (seq !== renderSeq) return;
      if (brief.quota) updateQuotaDom(root, brief.quota);
      const result = root.querySelector('[data-brief-result]');
      if (result) {
        const label = brief.source === 'local' ? t('walletner.localBadge') : t('walletner.briefAiLabel');
        result.hidden = false;
        result.innerHTML = `<div class="wn-brief-ai-head">${icon('sparkles', 15)}<span>${escapeHtml(label)}</span></div><div class="wn-brief-ai-body wn-rich">${formatAssistantText(brief.summary || '')}</div>`;
      }
    } catch (error) {
      if (error?.code === 'premium_required') {
        toast(t('walletner.premium'), 'info');
        await render(root);
        return;
      }
      if (error?.details?.quota && seq === renderSeq) updateQuotaDom(root, error.details.quota);
      toast(quotaMessage(error) || (!isOnline() ? t('walletner.offlineBrief') : t('walletner.errorGeneric')), 'error');
    } finally {
      briefLoading = false;
      if (button?.isConnected) setBusy(button, false);
    }
  });

  const thread = root.querySelector('[data-wn-thread]');
  bindChatLongPress(thread, {
    targetSelector: '.wn-bubble',
    resolve(bubble) {
      const msgEl = bubble.closest('.wn-msg.is-assistant');
      const id = msgEl?.dataset.wnMsgId;
      if (!id) return null;
      const message = (messages || []).find((item) => item.id === id);
      if (!message) return null;
      return { message, id };
    },
    onLongPress({ message, anchor }) {
      if (message.role !== 'assistant') return;
      const current = getReactionMeta(message.reaction)?.id || null;
      openReactionPopover({
        anchor,
        value: current,
        labels: walletnerReactionLabels(),
        onPick: async (picked) => {
          if (!getReactionMeta(picked)) return;
          const previous = getReactionMeta(message.reaction)?.id || null;
          const next = previous === picked ? null : picked;
          message.reaction = next;
          updateAssistantReactionDom(root, message.id, next, true);
          try {
            await putWalletnerMessage(message);
          } catch {
            message.reaction = previous;
            updateAssistantReactionDom(root, message.id, previous, false);
            toast(t('walletner.reactionFailed'), 'error');
          }
        },
      });
    },
  });
  thread?.addEventListener('click', async (event) => {
    const card = event.target.closest('.wn-proposal');
    if (!card) return;
    const msgId = card.dataset.wnProposal;
    const propIndex = Number(card.dataset.wnProp);
    const message = messages.find((item) => item.id === msgId);
    const proposal = message?.proposals?.[propIndex];
    if (!message || !proposal) return;
    const errorEl = card.querySelector('[data-wn-error]');

    const dismiss = event.target.closest('[data-wn-dismiss]');
    if (dismiss) {
      proposal.dismissed = true;
      await putWalletnerMessage(message);
      paintThread(root, messages, data);
      return;
    }

    const confirm = event.target.closest('[data-wn-confirm]');
    if (!confirm) return;
    if (errorEl) errorEl.hidden = true;
    setBusy(confirm, true, t('walletner.saving'));
    try {
      if (proposal.kind === 'delete_transaction') {
        const removed = await commitProposedDeletes(proposal);
        proposal.committed = true;
        await putWalletnerMessage(message);
        toast(removed.length === 1
          ? t('walletner.removedOne')
          : t('walletner.removedMany', { count: removed.length }));
      } else if (proposal.kind === 'action') {
        await commitProposedActions(proposal);
        proposal.committed = true;
        await putWalletnerMessage(message);
        toast(t('walletner.actionsSaved'));
      } else if (proposal.kind === 'budget') {
        await commitProposedBudgets(proposal);
        proposal.committed = true;
        await putWalletnerMessage(message);
        toast(t('walletner.budgetsSaved'));
      } else {
        card.querySelectorAll('[data-wn-row]').forEach((rowEl) => {
          const index = Number(rowEl.dataset.wnRow);
          const entry = proposal.entries?.[index];
          if (!entry) return;
          const walletSelect = rowEl.querySelector('[data-wn-wallet]');
          const categorySelect = rowEl.querySelector('[data-wn-category]');
          if (walletSelect && walletSelect.value) entry.walletId = walletSelect.value;
          if (categorySelect && categorySelect.value) entry.categoryId = categorySelect.value;
        });
        const savedRows = await commitProposedTransactions(proposal);
        proposal.committed = true;
        await putWalletnerMessage(message);
        toast(savedRows.length === 1
          ? t('walletner.savedOne')
          : t('walletner.savedMany', { count: savedRows.length }));
      }
      paintThread(root, messages, data);
      window.dispatchEvent(new Event('wp:changed'));
    } catch (error) {
      if (error?.code === 'premium_required') {
        toast(t('walletner.premium'), 'info');
        await render(root);
        return;
      }
      if (errorEl) {
        errorEl.textContent = error.message || t('walletner.errorGeneric');
        errorEl.hidden = false;
      }
      if (confirm.isConnected) setBusy(confirm, false);
    }
  });
}
