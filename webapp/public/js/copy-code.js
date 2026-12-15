/* Copy an OTP code from the link fragment in the verification email. */
(function () {
  const code = decodeURIComponent((location.hash || '').replace(/^#/, '')).replace(/\D/g, '').slice(0, 6);
  const codeEl = document.getElementById('copy-code');
  const statusEl = document.getElementById('copy-status');
  const btn = document.getElementById('copy-btn');
  const expiry = document.getElementById('copy-expiry');
  if (!code || code.length !== 6) {
    statusEl.textContent = 'This copy link has no valid code. Open the code in your verification email and type it on the sign-in screen.';
    return;
  }
  codeEl.textContent = code;
  btn.hidden = false;
  expiry.hidden = false;
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      statusEl.textContent = 'Copied. Go back to WalletPlanner and paste it.';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(codeEl);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      statusEl.textContent = 'Select the code below and copy it, or tap Copy code again.';
    }
  }
  btn.addEventListener('click', copy);
  copy();
})();
