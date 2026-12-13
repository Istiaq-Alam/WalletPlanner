import { icon } from '../ui.js';

export async function render(root) {
  root.className = 'view';
  root.innerHTML = `
    <div class="empty empty-page">
      <div class="empty-icon">${icon('search', 24)}</div>
      <h1 class="page-title">Page not found</h1>
      <p>That address is not part of WalletPlanner. The ledger itself is one tap away.</p>
      <a class="btn primary" href="/" data-route="/">Back to home</a>
    </div>`;
  root.querySelector('[data-route]').addEventListener('click', (event) => {
    event.preventDefault();
    import('../router.js').then(({ navigate }) => navigate('/'));
  });
}
