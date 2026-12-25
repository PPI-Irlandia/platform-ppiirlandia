// Light and dark mode for PPI apps (assets/ui/README.md).
//
// Load it in <head> as a plain script, before the stylesheets are used, so
// the page never flashes the wrong theme:
//   <script src="/ui/theme.js"></script>
//
// - First visit: follows the device (prefers-color-scheme), and keeps
//   following it when the device changes.
// - After the member presses a theme button, the choice ("light" or "dark")
//   is kept in this browser's storage under "ppi:theme". It stays on the
//   device and is never sent anywhere (privacy notice section 9, MEM-04).
//   Storage is per domain, so each app remembers its own choice.
// - A theme button is any <button data-theme-toggle> with a
//   <span class="icon"> and a <span class="theme-label"> inside. Its text
//   names the theme it switches to: "Mode gelap" or "Mode terang"
//   (approved wording, #design 2026-12-25).
//
// Exposes window.ppiTheme.current() ("light" | "dark") and
// window.ppiTheme.chosen() (the saved choice or null), for the sign-in code.

(function main(root) {
  const KEY = 'ppi:theme';
  const LABEL = { light: 'Mode terang', dark: 'Mode gelap' };

  function init(win) {
    const doc = win.document;
    const media = typeof win.matchMedia === 'function' ? win.matchMedia('(prefers-color-scheme: dark)') : null;

    let pageOnly = null; // the choice when storage is blocked: this page only

    function chosen() {
      try {
        const value = win.localStorage.getItem(KEY);
        if (value === 'light' || value === 'dark') return value;
      } catch {
        // storage blocked: follow the device or this page's choice
      }
      return pageOnly;
    }

    const device = () => (media && media.matches ? 'dark' : 'light');
    const current = () => chosen() || device();

    function paint() {
      const theme = current();
      doc.documentElement.setAttribute('data-theme', theme);
      const next = theme === 'dark' ? 'light' : 'dark';
      for (const button of doc.querySelectorAll('[data-theme-toggle]')) {
        const label = button.querySelector('.theme-label');
        if (label) label.textContent = LABEL[next];
        const icon = button.querySelector('.icon');
        if (icon) icon.className = `icon icon-${next === 'dark' ? 'moon' : 'sun'}`;
        button.setAttribute('aria-label', LABEL[next]);
      }
    }

    function choose(theme) {
      if (theme !== 'light' && theme !== 'dark') return;
      pageOnly = theme;
      try {
        win.localStorage.setItem(KEY, theme);
      } catch {
        // storage blocked: the choice lasts for this page only
      }
      paint();
    }

    function toggle() {
      choose(current() === 'dark' ? 'light' : 'dark');
    }

    paint();
    if (media && typeof media.addEventListener === 'function') {
      media.addEventListener('change', () => { if (!chosen()) paint(); });
    }
    // The buttons are in the body, which is not parsed yet in <head>.
    const wire = () => {
      for (const button of doc.querySelectorAll('[data-theme-toggle]')) {
        if (button.dataset.themeWired) continue;
        button.dataset.themeWired = '1';
        button.addEventListener('click', toggle);
      }
      paint();
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', wire);
    else wire();

    return { current, chosen, choose, toggle, KEY };
  }

  if (root && root.document) root.ppiTheme = init(root);
  if (typeof module === 'object' && module.exports) module.exports = { init };
})(typeof window === 'undefined' ? undefined : window);
