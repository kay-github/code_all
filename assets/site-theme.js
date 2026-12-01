(function () {
  const key = 'tool-site:theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  if (window.frameElement?.classList.contains('tool-frame')) root.dataset.toolEmbedded = '';
  const valid = value => value === 'dark' || value === 'light' ? value : null;
  let preference = null;
  try { preference = valid(localStorage.getItem(key)); } catch { /* Use system appearance. */ }

  function apply() {
    root.dataset.siteTheme = preference || (system.matches ? 'dark' : 'light');
    document.dispatchEvent(new Event('sitethemechange'));
  }
  system.addEventListener('change', apply);
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    preference = valid(event.newValue);
    apply();
  });
  window.ToolSiteTheme = {
    toggle() {
      preference = root.dataset.siteTheme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(key, preference); } catch { /* Apply for the current page. */ }
      apply();
    },
  };
  apply();

  if (location.pathname.startsWith('/tools/fund-dragon-recovery') &&
      !document.querySelector('script[src="/assets/data-status.js"]')) {
    const script = document.createElement('script');
    script.src = '/assets/data-status.js';
    script.defer = true;
    document.head.appendChild(script);
  }
})();
