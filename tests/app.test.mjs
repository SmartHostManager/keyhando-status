import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../assets/app.js', import.meta.url), 'utf8');

// Runs the page script against the few elements it reads, `minutes` after the last check.
function load(minutes, { banner = true, state = 'checked', live = 'Tous les services fonctionnent', was = 'Tous les services fonctionnaient à la dernière vérification' } = {}) {
  const checkedAt = '2026-12-23T13:56:00.000Z';
  const now = Date.parse(checkedAt) + minutes * 60000;
  const classes = (...names) => { const set = new Set(names); return { toggle: (n, on) => { on ? set.add(n) : set.delete(n); }, contains: n => set.has(n) }; };
  const last = { dataset: { checkTime: checkedAt }, textContent: '' };
  const strong = { textContent: was };
  const box = banner ? { dataset: { live, checked: was }, classList: classes('banner', state), querySelector: () => strong } : null;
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

const problem = { state: 'outage', live: 'Panne en cours', was: 'Panne constatée à la dernière vérification' };
test('a measured problem is current under an hour, then told as of the last check', () => {
  assert.equal(load(30, problem).strong.textContent, 'Panne en cours');
  assert.equal(load(60, problem).strong.textContent, 'Panne en cours');
  assert.equal(load(61, problem).strong.textContent, 'Panne constatée à la dernière vérification');
});

test('a problem keeps its own colour at any age: never green, never neutral', () => {
  for (const state of ['outage', 'degraded']) for (const minutes of [0, 30, 60, 61, 600]) {
    const { box } = load(minutes, { ...problem, state });
    assert.ok(box.classList.contains(state)); assert.ok(!box.classList.contains('operational')); assert.ok(!box.classList.contains('checked'));
  }
});

test('a page whose banner has no live wording (open incident) keeps its banner and still greys the service states when old', () => {
  assert.ok(!load(30, { banner: false }).body.classList.contains('stale'));
  assert.ok(load(161, { banner: false }).body.classList.contains('stale'));
});
