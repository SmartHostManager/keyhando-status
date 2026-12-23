import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIncidentOverrides, parseIncident, renderPage } from '../scripts/build.mjs';

const sample = `---
title_fr: Perturbation de l’API
title_en: API disruption
components: [api, app]
impact: major
updates:
  - at: 2026-12-17T12:00:00Z
    state: investigating
    message_fr: Nous examinons le problème.
    message_en: We are investigating.
---
`;
const config = { components: [{ id: 'api', names: { fr: 'API', en: 'API' } }, { id: 'app', names: { fr: 'Espace client', en: 'Customer area' } }] };
const now = new Date('2026-12-17T14:00:00Z');

test('incident front matter parses updates and overrides affected components', () => {
  const incident = parseIncident(sample, 'incident');
  const result = applyIncidentOverrides({ api: { state: 'operational' }, app: { state: 'degraded' }, site: { state: 'operational' } }, [incident], now);
  assert.equal(result.api.state, 'outage');
  assert.equal(result.app.state, 'outage');
  assert.equal(result.site.state, 'operational');
  incident.updates.unshift({ at: '2026-12-17T13:00:00Z', state: 'resolved' });
  assert.equal(applyIncidentOverrides({ api: { state: 'operational' } }, [incident], now).api.state, 'operational');
});

test('planned maintenance does not override service before its scheduled time', () => {
  const incident = { ...parseIncident(sample), impact: 'maintenance', scheduled_at: '2026-12-18T12:00:00Z' };
  assert.equal(applyIncidentOverrides({ api: { state: 'operational' } }, [incident], now).api.state, 'operational');
});

test('an unobserved service never yields an all-operational banner', () => {
  const html = renderPage({ config, current: { components: { api: { state: 'unknown' } } }, days: {}, incidents: [], lang: 'en', now });
  assert.match(html, /Service status awaiting checks/);
  assert.doesNotMatch(html, /All systems operational/);
});

test('renders localized pages, incident content, 90 days and no supplier name', () => {
  const incident = parseIncident(sample);
  const context = { config, current: { checkedAt: now.toISOString(), components: { api: { state: 'operational' }, app: { state: 'operational' } } }, days: { '2026-12-17': { app: { checks: 10, failures: 1, state: 'degraded' } } }, incidents: [incident], now };
  const fr = renderPage({ ...context, lang: 'fr' });
  const en = renderPage({ ...context, lang: 'en' });
  assert.match(fr, /lang="fr"/); assert.match(fr, /Espace client/); assert.match(fr, /Panne en cours/);
  assert.match(en, /lang="en"/); assert.match(en, /Customer area/); assert.match(en, /Major outage/);
  assert.match(fr, /90,00\u00a0%/); assert.doesNotMatch(fr, /\d\.\d\d%/); assert.equal((fr.match(/class="bar /g) || []).length, 180);
  assert.doesNotMatch(fr + en, /keycafe/i);
  assert.doesNotMatch(fr + en, /<script(?![^>]*\bsrc=)/i);
});

test('daily histories expose localized instructions for keyboard and touch exploration', () => {
  const context = { config, current: { components: {} }, days: {}, incidents: [], now };
  const fr = renderPage({ ...context, lang: 'fr' });
  const en = renderPage({ ...context, lang: 'en' });
  assert.match(fr, /flèches du clavier/);
  assert.match(en, /arrow keys/);
  assert.match(en, /drag/);
  assert.match(en, /role="group"[^>]*aria-describedby="history-help"/);
});

// 22/12/2026: the page says only what was measured.
const later = new Date('2026-12-22T14:00:00Z');
const section = (html, name) => html.split('<section class="component">').find(part => part.includes(`<h3>${name}</h3>`)) || '';

test('a short history names its real period and its counts, never 90 days', () => {
  const context = { config, current: { checkedAt: later.toISOString(), components: { api: { state: 'operational' }, app: { state: 'operational' } } }, days: { '2026-12-17': { app: { checks: 10, failures: 1, state: 'degraded' } }, '2026-12-18': { app: { checks: 17, failures: 0, state: 'operational' } } }, incidents: [], now: later };
  const fr = renderPage({ ...context, lang: 'fr' }), en = renderPage({ ...context, lang: 'en' });
  assert.match(section(fr, 'Espace client'), /96,30\u00a0% des vérifications réussies \(26 sur 27\) depuis le 17 décembre 2026/);
  assert.match(section(en, 'Customer area'), /96\.30% of checks successful \(26 of 27\) since December 17, 2026/);
  assert.doesNotMatch(fr + en, /sur 90 jours|over 90 days|disponibilité|uptime/);
});

test('a service without measures shows no percentage', () => {
  const html = renderPage({ config, current: { components: { api: { state: 'operational' }, app: { state: 'operational' } } }, days: { '2026-12-17': { app: { checks: 10, failures: 0, state: 'operational' } } }, incidents: [], lang: 'fr', now: later });
  const api = section(html, 'API').split('class="bar-caption"')[1];
  assert.doesNotMatch(api, /%/);
  assert.match(api, /Aucune donnée/);
});

test('ninety measured days are called ninety days', () => {
  const days = {}; for (let i = 0; i < 90; i++) days[new Date(Date.UTC(2026, 11, 22) - i * 86400000).toISOString().slice(0, 10)] = { app: { checks: 4, failures: 0, state: 'operational' } };
  const html = renderPage({ config, current: { components: {} }, days, incidents: [], lang: 'fr', now: later });
  assert.match(section(html, 'Espace client'), /100,00\u00a0% des vérifications réussies \(360 sur 360\) sur 90 jours/);
});

test('a component with a start date ignores the measures made before it', () => {
  const since = { components: [{ id: 'site', names: { fr: 'Site web', en: 'Website' }, since: '2026-12-22' }] };
  const days = { '2026-12-21': { site: { checks: 5, failures: 5, state: 'outage' } }, '2026-12-22': { site: { checks: 2, failures: 0, state: 'operational' } } };
  const html = renderPage({ config: since, current: { components: { site: { state: 'operational' } } }, days, incidents: [], lang: 'fr', now: later });
  assert.match(html, /100,00\u00a0% des vérifications réussies \(2 sur 2\) depuis le 22 décembre 2026/);
  assert.equal((html.match(/class="bar outage"/g) || []).length, 0);
  const before = renderPage({ config: since, current: { components: { site: { state: 'operational' } } }, days: { '2026-12-21': days['2026-12-21'] }, incidents: [], lang: 'fr', now: new Date('2026-12-21T14:00:00Z') });
  assert.match(before, /<p class="measure">Mesures à partir du 22 décembre 2026<\/p>/);
  assert.doesNotMatch(before.split('class="bar-caption"')[1], /%/);
});

test('hidden components are neither displayed nor counted in the banner', () => {
  const hidden = { components: [{ id: 'app', names: { fr: 'Espace client', en: 'Customer area' } }, { id: 'stay', names: { fr: 'Lien de séjour voyageur', en: 'Guest stay link' }, hidden: true }] };
  const html = renderPage({ config: hidden, current: { components: { app: { state: 'operational' }, stay: { state: 'outage' } } }, days: { '2026-12-22': { app: { checks: 1, failures: 0, state: 'operational' }, stay: { checks: 1, failures: 1, state: 'outage' } } }, incidents: [], lang: 'fr', now: later });
  assert.doesNotMatch(html, /Lien de séjour/);
  assert.match(html, /Tous les services fonctionnent/);
  assert.equal((html.match(/class="bar /g) || []).length, 90);
});

test('pages are closed to search engines and promise no period for incidents', () => {
  const html = renderPage({ config, current: { components: {} }, days: {}, incidents: [], lang: 'fr', now: later }) + renderPage({ config, current: { components: {} }, days: {}, incidents: [], lang: 'en', now: later });
  assert.equal((html.match(/<meta name="robots" content="noindex, nofollow">/g) || []).length, 2);
  assert.doesNotMatch(html, /90 derniers jours|last 90 days/);
});

test('robots.txt closes the page like the website: one review robot allowed, no sitemap', async () => {
  const { readFile } = await import('node:fs/promises');
  const robots = (await readFile(new URL('../robots.txt', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  assert.match(robots, /^User-agent: Stripebot\nAllow: \/\n\nUser-agent: \*\nDisallow: \/\n/m);
  assert.equal((robots.match(/^Allow:/gm) || []).length, 1);
  assert.doesNotMatch(robots, /sitemap/i);
  const { build } = await import('../scripts/build.mjs');
  const out = await build({ sample: true });
  assert.equal((await readFile(new URL('../preview/robots.txt', import.meta.url), 'utf8')).replaceAll('\r\n', '\n'), robots);
  assert.match(out, /preview$/);
});
test('the incident files of the repository parse and name the cabinets incident of 21/12 without its source', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  const dir = new URL('../incidents/', import.meta.url);
  const files = (await readdir(dir)).filter(name => name.endsWith('.md'));
  assert.ok(files.includes('2026-12-21-reseau-mobile-armoires.md'));
  for (const name of files) {
    const incident = parseIncident(await readFile(new URL(name, dir), 'utf8'), name.slice(0, -3));
    assert.doesNotMatch(JSON.stringify(incident), /keycafe/i);
  }
  const incident = parseIncident(await readFile(new URL('2026-12-21-reseau-mobile-armoires.md', dir), 'utf8'), 'x');
  assert.deepEqual(incident.components, ['cabinets']);
  assert.equal(incident.impact, 'minor');
  assert.equal(incident.updates[0].state, 'resolved');
  assert.equal(incident.updates[0].at, '2026-12-21T23:34:00Z');
  assert.equal(incident.updates.at(-1).at, '2026-12-21T15:20:00Z');
});

// 23/12/2026: checks can be hours apart. Without its script the page speaks of the last check, never of now.
test('the served page says the services were working at the last check, in neutral colours', () => {
  const context = { config, current: { checkedAt: later.toISOString(), components: { api: { state: 'operational' }, app: { state: 'operational' } } }, days: {}, incidents: [], now: later };
  const fr = renderPage({ ...context, lang: 'fr' }), en = renderPage({ ...context, lang: 'en' });
  assert.match(fr, /<div class="banner checked" data-live="Tous les services fonctionnent" data-checked="Tous les services fonctionnaient à la dernière vérification">/);
  assert.match(fr, /<strong>Tous les services fonctionnaient à la dernière vérification<\/strong>/);
  assert.match(en, /<strong>All systems were operational at the last check<\/strong>/);
  assert.doesNotMatch(fr + en, /class="banner operational"/);
  assert.match(fr, /<body class="stale"/);
});

test('a problem seen by the checks is told as of the last check, in its own colour, in both languages', () => {
  const page = (state, lang) => renderPage({ config, current: { checkedAt: later.toISOString(), components: { api: { state }, app: { state: 'operational' } } }, days: {}, incidents: [], lang, now: later });
  assert.match(page('outage', 'fr'), /<div class="banner outage" data-live="Panne en cours" data-checked="Panne constatée à la dernière vérification">/);
  assert.match(page('outage', 'fr'), /<strong>Panne constatée à la dernière vérification<\/strong>/);
  assert.match(page('degraded', 'fr'), /<div class="banner degraded" data-live="Certains services sont perturbés" data-checked="Certains services étaient perturbés à la dernière vérification">/);
  assert.match(page('outage', 'en'), /<strong>Major outage at the last check<\/strong>/);
  assert.match(page('degraded', 'en'), /<strong>Some systems were degraded at the last check<\/strong>/);
});

test('a problem declared by an open incident does not depend on the last check', () => {
  const declared = { ...parseIncident(sample), impact: 'minor' };
  const page = state => renderPage({ config, current: { checkedAt: later.toISOString(), components: { api: { state }, app: { state: 'operational' } } }, days: {}, incidents: [declared], lang: 'fr', now: later });
  assert.match(page('operational'), /<div class="banner degraded"><span/);
  assert.match(page('operational'), /<strong>Certains services sont perturbés<\/strong>/);
  // The checks saw the same level as the incident: the incident is still open, so the problem is still current.
  assert.match(page('degraded'), /<div class="banner degraded"><span/);
  assert.doesNotMatch(page('degraded'), /data-live=/);
});

test('a measured outage on another service, worse than the open incident, is told as of the last check', () => {
  const declared = { ...parseIncident(sample), impact: 'minor', components: ['api'] };
  const html = renderPage({ config, current: { checkedAt: later.toISOString(), components: { api: { state: 'operational' }, app: { state: 'outage' } } }, days: {}, incidents: [declared], lang: 'fr', now: later });
  assert.match(html, /<strong>Panne constatée à la dernière vérification<\/strong>/);
});

test('without any check the banner stays on waiting and has nothing to switch to', () => {
  const html = renderPage({ config, current: { components: {} }, days: {}, incidents: [], lang: 'fr', now: later });
  assert.match(html, /<div class="banner unknown"><span/);
  assert.doesNotMatch(html, /data-live=/);
});