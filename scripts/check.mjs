import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rank = { operational: 0, unknown: 1, maintenance: 2, degraded: 3, outage: 4 };
const worst = (...states) => states.reduce((a, b) => rank[b] > rank[a] ? b : a, 'operational');

// A single failed request preserves the last known state. An unobserved service
// remains unknown until it has been checked successfully or fails twice.
export function nextState(previous = {}, success) {
  const consecutiveFailures = success ? 0 : (previous.consecutiveFailures || 0) + 1;
  const state = success ? 'operational' : consecutiveFailures >= 3 ? 'outage' : consecutiveFailures === 2 ? 'degraded' : (previous.state || 'unknown');
  return {state, consecutiveFailures};
}

export function mapStatus(status) {
  const states = {operational:'operational', degraded_performance:'degraded', partial_outage:'degraded', major_outage:'outage', under_maintenance:'maintenance'};
  if (!Object.hasOwn(states, status)) throw new Error('Unknown status feed state');
  return states[status];
}

export function aggregateDay(day, result) {
  return {checks:(day?.checks || 0) + 1, failures:(day?.failures || 0) + (result.success ? 0 : 1), worstLatencyMs:Math.max(day?.worstLatencyMs || 0, result.latencyMs || 0), state:worst(day?.state || 'operational', result.state)};
}

export function pruneDaily(days, today) {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - 89);
  const oldest = cutoff.toISOString().slice(0,10);
  return Object.fromEntries(Object.entries(days).filter(([date]) => date >= oldest && date <= today));
}

async function request(url, timeoutMs, fetcher, parse) {
  const controller = new AbortController();
  let timer;
  const start = performance.now();
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('Probe timed out')); }, timeoutMs); });
    const value = await Promise.race([(async () => {
      const response = await fetcher(url, {signal:controller.signal, redirect:'manual', headers:{accept:parse ? 'application/json' : '*/*'}});
      return parse ? await parse(response) : response.status;
    })(), timeout]);
    return {value, latencyMs:Math.round(performance.now() - start)};
  } finally { clearTimeout(timer); controller.abort(); }
}

export async function probeComponent(component, previous = {}, options = {}) {
  const {fetch:fetcher = globalThis.fetch, timeoutMs = 10000, prelaunch = true} = options;
  if (component.probe === 'manual') return {state:'operational', consecutiveFailures:0, latencyMs:null};
  if (component.probe === 'http') {
    let success = false, latencyMs;
    const start = performance.now();
    try {
      const base = component.urls[prelaunch ? 'prelaunch' : 'production'];
      const url = `${base.replace(/\/$/, '')}${component.path || (base.endsWith('/') ? '/' : '')}`;
      // Every address of the component must answer as expected: its own, then the ones listed in "also".
      const targets = [{url, expectedStatuses:component.expectedStatuses, expectedStatusRanges:component.expectedStatusRanges}, ...(component.also || [])];
      const responses = await Promise.all(targets.map(target => request(target.url, timeoutMs, fetcher)));
      latencyMs = Math.max(...responses.map(response => response.latencyMs));
      success = responses.every((response, i) => response.value < 500 && ((targets[i].expectedStatuses || []).includes(response.value) || (targets[i].expectedStatusRanges || []).some(([low,high]) => response.value >= low && response.value <= high)));
    } catch { latencyMs = Math.round(performance.now() - start); }
    return {...nextState(previous, success), success, latencyMs};
  }
  if (component.probe === 'statuspage') {
    if (!component.sources?.length) throw new Error('A status feed requires at least one source');
    const sources = await Promise.all(component.sources.map(async (source, i) => {
      const start = performance.now();
      try {
        const response = await request(source.url, timeoutMs, fetcher, async (res) => {
          if (res.status !== 200) throw new Error('Feed request failed');
          const data = await res.json();
          if (!Array.isArray(data.components) || !source.components?.length) throw new Error('Invalid feed');
          const matches = source.components.map(name => {
            const entries = data.components.filter(item => item.name === name);
            if (entries.length !== 1) throw new Error('Missing or ambiguous feed component');
            return mapStatus(entries[0].status);
          });
          return worst(...matches);
        });
        return {state:response.value, consecutiveFailures:0, latencyMs:response.latencyMs, success:response.value === 'operational'};
      } catch {
        return {...nextState(previous.sources?.[i], false), latencyMs:Math.round(performance.now()-start), success:false};
      }
    }));
    return {state:worst(...sources.map(item => item.state)), consecutiveFailures:Math.max(...sources.map(item => item.consecutiveFailures)), latencyMs:Math.max(...sources.map(item => item.latencyMs)), success:sources.every(item => item.success), sources};
  }
  throw new Error(`Unsupported probe type: ${component.probe}`);
}

async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

export async function runChecks(root = process.cwd(), { now = new Date(), fetch: fetcher = globalThis.fetch } = {}) {
  const config = await readJson(join(root,'status.config.json'));
  const dataDir = join(root,'data'), dailyDir = join(dataDir,'daily');
  await mkdir(dailyDir, {recursive:true});
  const previous = await readJson(join(dataDir,'current.json'), {components:{},raw:[]});
  const checkedAt = now.toISOString(), today = checkedAt.slice(0,10);
  // Hidden components are not probed; their stored days stay in the daily files until they age out.
  const active = config.components.filter(component => !component.hidden);
  const components = {};
  await Promise.all(active.map(async component => {
    components[component.id] = {...await probeComponent(component, previous.components?.[component.id], {timeoutMs:config.timeoutMs, prelaunch:config.prelaunch, fetch:fetcher}), checkedAt};
  }));
  const raw = (previous.raw || []).filter(item => item.checkedAt.slice(0,10) === today);
  raw.push({checkedAt, components:Object.fromEntries(active.filter(c => c.probe !== 'manual').map(c => [c.id, {state:components[c.id].state, success:components[c.id].success, latencyMs:components[c.id].latencyMs}]))});
  const files = (await readdir(dailyDir)).filter(name => /^\d{4}-\d{2}\.json$/.test(name));
  let allDays = {};
  for (const name of files) Object.assign(allDays, (await readJson(join(dailyDir,name))).days);
  const day = allDays[today] || {};
  for (const c of active.filter(c => c.probe !== 'manual')) day[c.id] = aggregateDay(day[c.id], components[c.id]);
  allDays[today] = day;
  allDays = pruneDaily(allDays, today);
  const months = {};
  for (const [date, entries] of Object.entries(allDays)) (months[date.slice(0,7)] ||= {})[date] = entries;
  for (const [month, days] of Object.entries(months)) await writeFile(join(dailyDir,`${month}.json`), JSON.stringify({days}, null, 2)+'\n');
  for (const name of files) if (!months[name.slice(0,7)]) await unlink(join(dailyDir,name));
  await writeFile(join(dataDir,'current.json'), JSON.stringify({checkedAt,components,raw},null,2)+'\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runChecks().catch(error => { console.error(error); process.exitCode = 1; });
}
