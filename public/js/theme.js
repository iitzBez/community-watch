// Light or dark. Loaded before the page is drawn, so it never flashes in the wrong colours.
// Follows the phone until somebody picks one on their profile; the choice stays on this phone.
(() => {
  const phone = matchMedia('(prefers-color-scheme: dark)');
  const read = () => { try { return localStorage.getItem('look'); } catch { return null; } };
  let look = ['light', 'dark'].includes(read()) ? read() : 'phone';
  const apply = () => {
    const dark = look === 'phone' ? phone.matches : look === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]').content = dark ? '#15121f' : '#f5f3fa';
  };
  phone.addEventListener('change', apply);
  window.addEventListener('storage', e => { if (e.key === 'look') { look = e.newValue ?? 'phone'; apply(); } });
  window.look = {
    get value() { return look; },
    set(v) { look = v; try { v === 'phone' ? localStorage.removeItem('look') : localStorage.setItem('look', v); } catch { /* lasts until the app closes */ } apply(); },
  };
  apply();
})();
