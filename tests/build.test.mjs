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
