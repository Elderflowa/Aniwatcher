// Applies the saved theme before first paint (dark by default).
(() => {
  let t = 'dark';
  try { t = localStorage.getItem('catchup.theme') || 'dark'; } catch (_) { /* blocked storage: stay dark */ }
  document.documentElement.dataset.theme = t === 'light' ? 'light' : 'dark';
})();
