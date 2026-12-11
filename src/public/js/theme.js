/* Apply the saved (or system) theme before first paint. */
(function () {
  try {
    var saved = localStorage.getItem('vayro-theme');
    var theme = saved || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.classList.add('js');
  } catch (e) {
    document.documentElement.classList.add('js');
  }
})();
