(() => {
  const navs = document.querySelectorAll('.section-nav');

  function markLocation() {
    for (const nav of navs) {
      const fragment = location.hash || nav.dataset.defaultSection;
      for (const link of nav.querySelectorAll(':scope > a[href^="#"]')) {
        if (link.getAttribute('href') === fragment) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }
  }

  window.addEventListener('hashchange', markLocation);
  markLocation();
})();
