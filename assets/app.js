const lang = document.documentElement.lang;
const checked = document.querySelector('[data-check-time]');
const banner = document.querySelector('.banner[data-live]');
const healthy = banner?.classList.contains('checked');
function updateTime(value) {
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) return;
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  const utc = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date) + ' UTC';
  const local = new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(date);
  // Checks are not on a fixed rhythm: past an hour, say hours and minutes rather than a long count of minutes.
  const age = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
  // A check over an hour old says nothing sure about now: the banner then speaks of the last check,
  // in neutral colours, and the service states lose their green (class "stale", as the page is built).
  const fresh = minutes <= 60;
  document.body.classList.toggle('stale', !fresh);
  if (banner) {
    // A banner that reports a problem keeps its own colour: only its wording follows the age.
    if (healthy) {
      banner.classList.toggle('operational', fresh);
      banner.classList.toggle('checked', !fresh);
    }
    banner.querySelector('strong').textContent = fresh ? banner.dataset.live : banner.dataset.checked;
  }
  checked.textContent = lang === 'fr' ? `Dernière vérification : il y a ${age} · ${utc} · ${local} (heure locale)` : `Last checked: ${age} ago · ${utc} · ${local} (local time)`;
}
let timestamp = checked.dataset.checkTime;
updateTime(timestamp);
fetch(document.body.dataset.current).then(r => r.ok ? r.json() : null).then(data => { if (data?.checkedAt) { timestamp = data.checkedAt; updateTime(timestamp); } }).catch(() => {});
setInterval(() => updateTime(timestamp), 60000);
document.querySelectorAll('.bar').forEach(bar => {
  const show = () => { const tooltip = bar.closest('.component').querySelector('.tooltip'); tooltip.textContent = bar.getAttribute('aria-label'); tooltip.hidden = false; };
  bar.addEventListener('focus', () => {
    bar.parentElement.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    bar.tabIndex = 0;
    show();
  });
  bar.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') show(); });
  bar.addEventListener('click', show);
  bar.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const bars = Array.from(bar.parentElement.children), index = bars.indexOf(bar);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? bars.length - 1 : Math.max(0, Math.min(bars.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)));
    bar.tabIndex = -1; bars[next].tabIndex = 0; bars[next].focus();
  });
});
// Dragging lets touch users inspect individual days even when bars are narrow.
document.querySelectorAll('.bars').forEach(group => {
  let dragging = false;
  const selectAt = x => {
    const rect = group.getBoundingClientRect();
    const index = Math.max(0, Math.min(group.children.length - 1, Math.floor((x - rect.left) / rect.width * group.children.length)));
    const bar = group.children[index];
    group.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    bar.tabIndex = 0;
    const tooltip = group.closest('.component').querySelector('.tooltip');
    tooltip.textContent = bar.getAttribute('aria-label');
    tooltip.hidden = false;
  };
  group.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse') return;
    dragging = true;
    group.setPointerCapture(event.pointerId);
    selectAt(event.clientX);
  });
  group.addEventListener('pointermove', event => { if (dragging) selectAt(event.clientX); });
  group.addEventListener('pointerup', () => { dragging = false; });
  group.addEventListener('pointercancel', () => { dragging = false; });
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') document.querySelectorAll('.tooltip').forEach(tip => { tip.hidden = true; }); });
