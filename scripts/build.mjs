import { readFile, readdir, mkdir, writeFile, cp } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const rank = { operational: 0, maintenance: 1, degraded: 2, outage: 3 };
const text = {
  fr: { title: 'État des services', all: 'Tous les services fonctionnent', degraded: 'Certains services sont perturbés', outage: 'Panne en cours', operational: 'Opérationnel', maintenance: 'Maintenance', noData: 'Aucune donnée', checks: 'des vérifications réussies', rate: 'des vérifications réussies', of: 'sur', since: 'depuis le', full: 'sur 90 jours', incidents: 'Incidents en cours', planned: 'Maintenances prévues', history: 'Historique des incidents', none: 'Aucun incident signalé.', past: 'Il y a 90 jours', today: 'Aujourd’hui', last: 'Dernière vérification', unknown: 'Aucune vérification disponible', investigating: 'Enquête', identified: 'Identifié', monitoring: 'Surveillance', resolved: 'Résolu', feed: 'Flux Atom', minutes: 'min', ago: 'il y a', local: 'heure locale' },
  en: { title: 'Service status', all: 'All systems operational', degraded: 'Some systems are degraded', outage: 'Major outage', operational: 'Operational', maintenance: 'Maintenance', noData: 'No data', checks: 'successful checks', rate: 'of checks successful', of: 'of', since: 'since', full: 'over 90 days', incidents: 'Open incidents', planned: 'Planned maintenance', history: 'Incident history', none: 'No incidents reported.', past: '90 days ago', today: 'Today', last: 'Last checked', unknown: 'No checks available', investigating: 'Investigating', identified: 'Identified', monitoring: 'Monitoring', resolved: 'Resolved', feed: 'Atom feed', minutes: 'min', ago: 'ago', local: 'local time' }
};
text.fr.outageState = 'Panne'; text.en.outageState = 'Outage';
text.fr.from = 'Mesures à partir du'; text.en.from = 'Measured from';
text.fr.degradedState = 'Dégradé'; text.en.degradedState = 'Degraded';
text.fr.unknownBanner = 'État des services en attente de vérification'; text.en.unknownBanner = 'Service status awaiting checks';
// Checks can be hours apart: the built page speaks of the last check; assets/app.js switches to the
// present tense and to green only while that check is under an hour old.
text.fr.allChecked = 'Tous les services fonctionnaient à la dernière vérification'; text.en.allChecked = 'All systems were operational at the last check';
text.fr.degradedChecked = 'Certains services étaient perturbés à la dernière vérification'; text.en.degradedChecked = 'Some systems were degraded at the last check';
text.fr.outageChecked = 'Panne constatée à la dernière vérification'; text.en.outageChecked = 'Major outage at the last check';
text.fr.historyHelp = 'Pour consulter un jour, utilisez les flèches du clavier ou faites glisser votre doigt sur les barres.';
text.en.historyHelp = 'Use the arrow keys or drag across the bars to explore each day.';
const label = (state, lang) => state === 'outage' ? text[lang].outageState : state === 'degraded' ? text[lang].degradedState : text[lang][state] || text[lang].noData;

// Banner icon: a solid disc in the state colour with a white, round-capped glyph, drawn in SVG so it
// is optically centred whatever the font (a text glyph like a check mark sits off its baseline).
const ICON_GLYPHS = {
  operational: '<path d="M8.5 14.4l3.6 3.6 7.4-7.6"/>',
  degraded: '<path d="M14 8.5v6.5"/><path d="M14 19.4v.1"/>',
  outage: '<path d="M10 10l8 8"/><path d="M18 10l-8 8"/>',
  unknown: '<path d="M9.5 14h9"/>',
};
// Percentages in the reader's language: « 99,98 % » in French, "99.98%" in English.
function pctLabel(value, lang) {
  const n = value.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return lang === 'fr' ? `${n}\u00a0%` : `${n}%`;
}
function bannerIcon(state) {
  const glyph = ICON_GLYPHS[state] || ICON_GLYPHS.unknown;
  return `<svg viewBox="0 0 28 28" width="28" height="28" focusable="false" shape-rendering="geometricPrecision"><circle cx="14" cy="14" r="14" fill="currentColor"/><g fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${glyph}</g></svg>`;
}

function scalar(value) {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  if (v.startsWith('[') && v.endsWith(']')) return v.slice(1, -1).split(',').map(s => scalar(s)).filter(Boolean);
  return v;
}

// A deliberately small, documented front-matter format; content is rendered as text.
export function parseIncident(source, id = '') {
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`Missing front matter: ${id}`);
  const incident = { id, updates: [] }; let update = null; let inUpdates = false;
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (/^updates:\s*$/.test(line)) { inUpdates = true; continue; }
    const item = line.match(/^\s*-\s+([\w_]+):\s*(.*)$/);
    if (item && inUpdates) { update = {}; incident.updates.push(update); update[item[1]] = scalar(item[2]); continue; }
    const field = line.match(/^(\s*)([\w_]+):\s*(.*)$/);
    if (!field) throw new Error(`Invalid incident field in ${id}: ${line}`);
    if (field[1] && update && inUpdates) update[field[2]] = scalar(field[3]);
    else { inUpdates = false; incident[field[2]] = scalar(field[3]); }
  }
  if (!incident.title_fr || !incident.title_en || !Array.isArray(incident.components) || !['minor', 'major', 'maintenance'].includes(incident.impact) || !incident.updates.length) throw new Error(`Incomplete incident: ${id}`);
  if (incident.scheduled_at && !Number.isFinite(Date.parse(incident.scheduled_at))) throw new Error(`Invalid maintenance date: ${id}`);
  for (const u of incident.updates) if (!u.at || !Number.isFinite(Date.parse(u.at)) || !['investigating', 'identified', 'monitoring', 'resolved'].includes(u.state) || !u.message_fr || !u.message_en) throw new Error(`Invalid incident update: ${id}`);
  incident.updates.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return incident;
}

export function applyIncidentOverrides(components, incidents, now = new Date()) {
  const result = structuredClone(components);
  const overrides = {};
  for (const incident of incidents) {
    if (incident.updates[0].state === 'resolved' || (incident.scheduled_at && Date.parse(incident.scheduled_at) > +now)) continue;
    const state = incident.impact === 'major' ? 'outage' : incident.impact === 'maintenance' ? 'maintenance' : 'degraded';
    for (const id of incident.components) if (!overrides[id] || rank[state] > rank[overrides[id]]) overrides[id] = state;
  }
  for (const [id, state] of Object.entries(overrides)) result[id] = { ...result[id], state };
  return result;
}

function dates90(now) { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())); return Array.from({ length: 90 }, (_, i) => new Date(+d - (89 - i) * 86400000).toISOString().slice(0, 10)); }
const dateLabel = (date, lang) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
const longDate = (date, lang) => new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
const timeLabel =(at, lang) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(at)) + ' UTC';
function incidentHtml(incident, lang) {
  return `<article class="incident"><h3>${esc(incident[`title_${lang}`])}</h3>${incident.scheduled_at ? `<p><time datetime="${esc(incident.scheduled_at)}">${esc(timeLabel(incident.scheduled_at, lang))}</time></p>` : ''}${incident.updates.map(u => `<div class="update"><p><strong>${esc(text[lang][u.state])}</strong> <span>${esc(u[`message_${lang}`])}</span></p><time datetime="${esc(u.at)}">${esc(timeLabel(u.at, lang))}</time></div>`).join('')}</article>`;
}
function feed(incidents, lang, now) {
  const base = `https://status.keyhando.com/${lang === 'en' ? 'en/' : ''}`;
  const entries = incidents.map(i => `<entry><id>${esc(base + '#incident-' + i.id)}</id><title>${esc(i[`title_${lang}`])}</title><updated>${new Date(i.updates[0].at).toISOString()}</updated><link href="${esc(base)}"/><content type="text">${esc(i.updates.map(u => `${text[lang][u.state]}: ${u[`message_${lang}`]}`).join('\n'))}</content></entry>`).join('');
  return `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${lang}"><id>${base}</id><title>KeyHando — ${text[lang].title}</title><updated>${incidents.length ? new Date(incidents[0].updates[0].at).toISOString() : now.toISOString()}</updated><link href="${base}"/><link rel="self" href="${base}feed.xml"/>${entries}</feed>`;
}

export function renderPage({ config, current, days, incidents, lang, now = new Date() }) {
  const t = text[lang], prefix = lang === 'en' ? '../' : './', dates = dates90(now);
  const states = applyIncidentOverrides(current.components || {}, incidents, now);
  // Hidden components (not open to customers) keep their code and stored days; they are not shown or counted.
  const visible = config.components.filter(c => !c.hidden);
  const highest = visible.reduce((n, c) => Math.max(n, rank[states[c.id]?.state] ?? 0), 0);
  const missing = visible.some(c => c.probe !== 'manual' && (!states[c.id]?.state || states[c.id].state === 'unknown'));
  const banner = highest >= 3 ? 'outage' : highest ? 'degraded' : missing ? 'unknown' : 'operational';
  // An open incident is declared by a person and stands until it is resolved: only a state that comes
  // from the checks alone is told as of the last check.
  const incidentStates = applyIncidentOverrides({}, incidents, now);
  const declared = visible.reduce((n, c) => Math.max(n, rank[incidentStates[c.id]?.state] ?? 0), 0);
  const wording = banner === 'operational' ? [t.all, t.allChecked] : banner !== 'unknown' && highest > declared ? [t[banner], t[`${banner}Checked`]] : null;
  const bannerOpen = `<div class="banner ${banner === 'operational' ? 'checked' : banner}"${wording ? ` data-live="${esc(wording[0])}" data-checked="${esc(wording[1])}"` : ''}>`;
  const bannerText = wording ? wording[1] : t[banner === 'unknown' ? 'unknownBanner' : banner];
  const rows = visible.map(c => {
    const state = states[c.id]?.state || (c.probe === 'manual' ? 'operational' : 'unknown');
    // A component measured on a new address starts its history that day (since); earlier days read as no data.
    const records = dates.map(date => c.since && date < c.since ? undefined : days[date]?.[c.id]);
    const checks = records.reduce((n, r) => n + (r?.checks || 0), 0), failures = records.reduce((n, r) => n + (r?.failures || 0), 0);
    // Only what was measured: the rate, its counts and the real period. No measure, no percentage.
    const first = dates.find((_, i) => records[i]?.checks);
    const measure = checks ? `${pctLabel((checks - failures) / checks * 100, lang)} ${t.rate} (${checks - failures} ${t.of} ${checks}) ${first === dates[0] ? t.full : `${t.since} ${longDate(first, lang)}`}` : c.since ? `${t.from} ${longDate(c.since, lang)}` : t.noData;
    const bars = dates.map((date, i) => { const r = records[i], state = r?.checks ? r.state : 'unknown'; const pct = r?.checks ? `${pctLabel((r.checks - r.failures) / r.checks * 100, lang)} ${t.checks}` : t.noData; const tip = `${dateLabel(date, lang)} · ${label(state, lang)} · ${pct}`; return `<button class="bar ${esc(state)}" type="button" aria-label="${esc(tip)}" tabindex="${i === 89 ? '0' : '-1'}"></button>`; }).join('');
    const name = c.names?.[lang] || c.name?.[lang] || c[`name_${lang}`] || c.id;
    return `<section class="component"><div class="component-head"><h3>${esc(name)}</h3><span class="state ${esc(state)}"><span aria-hidden="true">●</span> ${esc(label(state, lang))}</span></div><div class="bars" role="group" aria-describedby="history-help" aria-label="${esc(name)}">${bars}</div><div class="bar-caption"><span>${t.past}</span><span>${t.today}</span></div><p class="measure">${esc(measure)}</p><div class="tooltip" role="status" aria-live="polite" hidden></div></section>`;
  }).join('');
  const recent = incidents.filter(i => Date.parse(i.updates[0].at) >= +now - 90 * 86400000);
  const open = incidents.filter(i => i.updates[0].state !== 'resolved' && !(i.impact === 'maintenance' && i.scheduled_at && Date.parse(i.scheduled_at) > +now));
  const planned = incidents.filter(i => i.updates[0].state !== 'resolved' && i.impact === 'maintenance' && i.scheduled_at && Date.parse(i.scheduled_at) > +now);
  const history = recent.filter(i => i.updates[0].state === 'resolved');
  const section = (heading, list) => list.length ? `<section class="incident-section"><h2>${heading}</h2>${list.map(i => incidentHtml(i, lang)).join('')}</section>` : '';
  const checkedAt = current.checkedAt && Number.isFinite(Date.parse(current.checkedAt)) ? current.checkedAt : '';
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'"><title>KeyHando — ${t.title}</title><link rel="stylesheet" href="${prefix}assets/style.css"><link rel="alternate" type="application/atom+xml" title="${t.feed}" href="${prefix}${lang === 'en' ? 'en/' : ''}feed.xml"><script src="${prefix}assets/app.js" defer></script></head><body class="stale" data-lang="${lang}" data-current="${prefix}data/current.json"><div class="shell"><header><a href="https://www.keyhando.com/" aria-label="KeyHando"><picture><source media="(prefers-color-scheme: dark)" srcset="${prefix}assets/keyhando-logo-primary-dark.svg"><img src="${prefix}assets/keyhando-logo-primary.svg" alt="KeyHando" width="164" height="38"></picture></a><nav aria-label="Language"><a href="${prefix}" ${lang === 'fr' ? 'aria-current="page"' : 'lang="fr"'}>FR</a><span aria-hidden="true">/</span><a href="${prefix}en/" ${lang === 'en' ? 'aria-current="page"' : 'lang="en"'}>EN</a></nav></header><main><div class="title-line"><h1>${t.title}</h1><p class="last-check" data-check-time="${esc(checkedAt)}">${checkedAt ? `${t.last} : ${esc(timeLabel(checkedAt, lang))}` : t.unknown}</p></div>${bannerOpen}<span class="banner-icon" aria-hidden="true">${bannerIcon(banner)}</span><strong>${bannerText}</strong></div><p id="history-help" class="history-help">${t.historyHelp}</p><div class="components">${rows}</div>${section(t.incidents, open)}${section(t.planned, planned)}<section class="incident-section"><h2>${t.history}</h2>${history.length ? history.map(i => incidentHtml(i, lang)).join('') : `<p class="empty">${t.none}</p>`}</section></main><footer><span>© KeyHando Limited</span><a href="https://www.keyhando.com/">keyhando.com</a><a href="${prefix}${lang === 'en' ? 'en/' : ''}feed.xml">${t.feed}</a></footer></div></body></html>`;
}

async function readJson(path, fallback) { try { return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; } }
export async function build({ sample = false, now = new Date() } = {}) {
  const config = await readJson(join(root, 'status.config.json'), { components: [] });
  let current = await readJson(join(root, 'data/current.json'), { components: {} });
  const days = {}; let incidents = [];
  for (const file of await readdir(join(root, 'data/daily')).catch(() => [])) if (/^\d{4}-\d{2}\.json$/.test(file)) Object.assign(days, (await readJson(join(root, 'data/daily', file), {})).days || {});
  for (const file of await readdir(join(root, 'incidents')).catch(() => [])) if (/^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/.test(file)) incidents.push(parseIncident(await readFile(join(root, 'incidents', file), 'utf8'), file.slice(0, -3)));
  for (const incident of incidents) for (const id of incident.components) if (!config.components.some(c => c.id === id)) throw new Error(`Unknown component ${id} in incident ${incident.id}`);
  if (sample) {
    const dates = dates90(now); current = { checkedAt: now.toISOString(), components: Object.fromEntries(config.components.map(c => [c.id, { state: 'operational' }])) };
    for (const date of dates) days[date] = Object.fromEntries(config.components.filter(c => c.probe !== 'manual').map(c => [c.id, { checks: 288, failures: 0, state: 'operational' }]));
    if (config.components[1]) days[dates[80]][config.components[1].id] = { checks: 288, failures: 12, state: 'degraded' };
    const at = new Date(+now - 9 * 86400000).toISOString();
    incidents = [{ id: 'sample-resolved', title_fr: 'Perturbation de l’espace client', title_en: 'Customer area disruption', components: ['app'], impact: 'minor', updates: [{ at, state: 'resolved', message_fr: 'Le service est rétabli.', message_en: 'Service has been restored.' }] }];
  }
  incidents.sort((a, b) => Date.parse(b.updates[0].at) - Date.parse(a.updates[0].at));
  const out = join(root, sample ? 'preview' : 'site'); await mkdir(join(out, 'en'), { recursive: true }); await mkdir(join(out, 'data'), { recursive: true });
  await cp(join(root, 'assets'), join(out, 'assets'), { recursive: true });
  await writeFile(join(out, 'data/current.json'), JSON.stringify({ checkedAt: current.checkedAt || null }));
  const supplierNames = config.components.flatMap(c => c.sources || []).map(s => { try { return new URL(s.url).hostname.split('.').at(-2); } catch { return ''; } }).filter(name => name && name.length > 3);
  for (const lang of ['fr', 'en']) {
    const dir = lang === 'en' ? join(out, 'en') : out;
    const html = renderPage({ config, current, days, incidents, lang, now });
    const atom = feed(incidents, lang, now);
    if (supplierNames.some(name => (html + atom).toLowerCase().includes(name.toLowerCase()))) throw new Error('A supplier name appears in the rendered content');
    await writeFile(join(dir, 'index.html'), html); await writeFile(join(dir, 'feed.xml'), atom);
  }
  await cp(join(root, 'robots.txt'), join(out, 'robots.txt'));
  try { await cp(join(root, 'CNAME'), join(out, 'CNAME')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return out;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build({ sample: process.argv.includes('--sample') }).then(out => console.log(`Built ${out}`)).catch(err => { console.error(err); process.exitCode = 1; });
