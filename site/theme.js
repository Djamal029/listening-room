/* Theme chosen by the reader, applied before first paint. Same three themes as Career Radar. */
(() => {
  const THEMES = ["minuit", "marine", "foret"];
  let t = "minuit";
  try { const s = localStorage.getItem("lr-theme"); if (THEMES.includes(s)) t = s; } catch (e) { /* storage unavailable */ }
  document.documentElement.setAttribute("data-theme", t);
  document.addEventListener("DOMContentLoaded", () => {
    const btns = [...document.querySelectorAll("[data-set-theme]")];
    const sync = () => btns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.setTheme === document.documentElement.dataset.theme)));
    btns.forEach((b) => b.addEventListener("click", () => {
      document.documentElement.setAttribute("data-theme", b.dataset.setTheme);
      try { localStorage.setItem("lr-theme", b.dataset.setTheme); } catch (e) { /* ignore */ }
      sync();
    }));
    sync();
  });
})();
