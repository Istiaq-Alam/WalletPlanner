import { icon } from '../ui.js';
import { t } from '../i18n.js';

export async function render(root) {
  root.className = 'view';
  root.innerHTML = `
    <div class="empty empty-page">
      <div class="empty-icon">${icon('search', 24)}</div>
      <h1 class="page-title">${t('notFound.title')}</h1>
      <p>${t('notFound.body')}</p>
      <a class="btn primary" href="/" data-route="/">${t('notFound.home')}</a>
    </div>`;
  root.querySelector('[data-route]').addEventListener('click', (event) => {
    event.preventDefault();
    import('../router.js').then(({ navigate }) => navigate('/'));
  });
}
