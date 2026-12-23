import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../assets/app.js', import.meta.url), 'utf8');

// Runs the page script against the few elements it reads, `minutes` after the last check.
function load(minutes, { banner = true } = {}) {
  const checkedAt = '2026-12-23T13:56:00.000Z';
  const now = Date.parse(checkedAt) + minutes * 60000;
  const classes = (...names) => { const set = new Set(names); return { toggle: (n, on) => { on ? set.add(n) : set.delete(n); }, contains: n => set.has(n) }; };
  const last = { dataset: { checkTime: checkedAt }, textContent: '' };
  const strong = { textContent: 'Tous les services fonctionnaient à la dernière vérification' };
  const box = banner ? { dataset: { live: 'Tous les services fonctionnent', checked: strong.textContent }, classList: classes('banner', 'checked'), querySelector: () => strong } : null;
  const body = { dataset: { current: 'data/current.json' }, classList: classes('stale') };
  const document = { documentElement: { lang: 'fr' }, body, querySelector: s => s === '[data-check-time]' ? last : s === '.banner[data-live]' ? box : null, querySelectorAll: () => [], addEventListener: () => {} };
  class FakeDate extends Date { static now() { return now; } }
  vm.runInNewContext(source, { document, Date: FakeDate, Intl, Math, Number, String, fetch: () => Promise.resolve({ ok: false }), setInterval: () => 0 });
  return { last, strong, box, body };
}

test('a check under an hour old: the banner says the services work, in green', () => {
  const page = load(30);
  assert.equal(page.strong.textContent, 'Tous les services fonctionnent');
  assert.ok(page.box.classList.contains('operational')); assert.ok(!page.box.classList.contains('checked'));
  assert.ok(!page.body.classList.contains('stale'));
  assert.match(page.last.textContent, /il y a 30 min/);
});

test('a check over an hour old: the banner speaks of the last check and gives its age, without green', () => {
  const page = load(161);
  assert.equal(page.strong.textContent, 'Tous les services fonctionnaient à la dernière vérification');
  assert.ok(page.box.classList.contains('checked')); assert.ok(!page.box.classList.contains('operational'));
  assert.ok(page.body.classList.contains('stale'));
  assert.match(page.last.textContent, /Dernière vérification : il y a 2 h 41 min/);
});

test('sixty minutes is still fresh, sixty-one is not', () => {
  assert.ok(load(60).box.classList.contains('operational'));
  assert.ok(load(61).box.classList.contains('checked'));
});

test('a page whose banner reports a problem keeps its banner and still greys the service states when old', () => {
  assert.ok(!load(30, { banner: false }).body.classList.contains('stale'));
  assert.ok(load(161, { banner: false }).body.classList.contains('stale'));
});
