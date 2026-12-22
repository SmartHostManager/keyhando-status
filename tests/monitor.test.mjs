import test from 'node:test';
import assert from 'node:assert/strict';
import { nextState, mapStatus, aggregateDay, pruneDaily, probeComponent } from '../scripts/check.mjs';

test('isolated failures do not flap and three consecutive failures cause outage', () => {
  let state = { state: 'operational', consecutiveFailures: 0 };
  state = nextState(state, false); assert.equal(state.state, 'operational');
  state = nextState(state, false); assert.equal(state.state, 'degraded');
  state = nextState(state, false); assert.equal(state.state, 'outage');
  state = nextState(state, true); assert.equal(state.state, 'operational');
  assert.equal(nextState(state, false).state, 'operational');
});

test('maps every supplier component state and rejects unknown states', () => {
  for (const [input, expected] of Object.entries({operational:'operational', degraded_performance:'degraded', partial_outage:'degraded', major_outage:'outage', under_maintenance:'maintenance'})) assert.equal(mapStatus(input), expected);
  assert.throws(() => mapStatus('unknown'));
});

test('daily aggregation keeps count, failures, worst latency and worst state', () => {
  let day = aggregateDay(undefined, {success:true, latencyMs:100, state:'operational'});
  day = aggregateDay(day, {success:false, latencyMs:250, state:'degraded'});
  day = aggregateDay(day, {success:true, latencyMs:20, state:'operational'});
  assert.deepEqual(day, {checks:3, failures:1, worstLatencyMs:250, state:'degraded'});
});

test('only the latest 90 UTC days are retained', () => {
  const daily = {'2026-09-18':{}, '2026-09-19':{}, '2026-12-17':{}, '2026-12-18':{}};
  assert.deepEqual(Object.keys(pruneDaily(daily, '2026-12-17')), ['2026-09-19','2026-12-17']);
});

test('supplier source statuses use worst state and malformed feeds fail safely', async () => {
  const component = {probe:'statuspage', sources:[{url:'https://example.test/',components:['API','SmartBox']}]};
  const good = async () => new Response(JSON.stringify({components:[{name:'API',status:'operational'},{name:'SmartBox',status:'major_outage'}]}), {status:200});
  const result = await probeComponent(component, {}, {fetch:good, timeoutMs:1000});
  assert.equal(result.state, 'outage'); assert.equal(result.success, false);
  const bad = async () => new Response(JSON.stringify({components:[]}), {status:200});
  const first = await probeComponent(component, {}, {fetch:bad, timeoutMs:1000});
  const second = await probeComponent(component, first, {fetch:bad, timeoutMs:1000});
  assert.equal(second.state, 'degraded');
});

test('HTTP probe accepts configured statuses and rejects unexpected 4xx', async () => {
  const component = {probe:'http',urls:{prelaunch:'https://example.test/'},expectedStatuses:[200]};
  const fetch = async () => new Response('', {status:404});
  const result = await probeComponent(component, {consecutiveFailures:1}, {fetch, timeoutMs:1000, prelaunch:true});
  assert.equal(result.state,'degraded'); assert.equal(result.success,false);
});

test('an unreachable new source cannot appear operational beside a healthy source', async () => {
  const component = {probe:'statuspage', sources:[{url:'https://healthy.test/',components:['API']},{url:'https://missing.test/',components:['API']}]};
  const fetch = async url => {if (url.includes('missing')) throw new Error('offline'); return new Response(JSON.stringify({components:[{name:'API',status:'operational'}]}));};
  const result = await probeComponent(component, {}, {fetch,timeoutMs:1000});
  assert.equal(result.state,'unknown');
});

test('timeout includes reading the supplier response body', async () => {
  const component = {probe:'statuspage',sources:[{url:'https://slow.test/',components:['API']}]};
  const fetch = async () => ({status:200, json: () => new Promise(() => {})});
  const result = await probeComponent(component, {sources:[{state:'operational',consecutiveFailures:1}]}, {fetch,timeoutMs:20});
  assert.equal(result.state,'degraded');
  assert.equal(result.success,false);
});

test('server errors fail even if accidentally configured as accepted', async () => {
  const component = {probe:'http',urls:{prelaunch:'https://example.test/'},expectedStatusRanges:[[200,599]]};
  const fetch = async () => new Response('', {status:503});
  const result = await probeComponent(component, {consecutiveFailures:1}, {fetch,prelaunch:true});
  assert.equal(result.success,false); assert.equal(result.state,'degraded');
});

test('check runs retain only today’s raw samples and 90 days of daily history', async (t) => {
  const { mkdtemp, mkdir, writeFile, readFile, readdir, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { runChecks } = await import('../scripts/check.mjs');
  const root = await mkdtemp(join(tmpdir(), 'keyhando-monitor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'data', 'daily'), { recursive: true });
  const component = { id: 'site', probe: 'http', urls: { prelaunch: 'https://example.test/' }, expectedStatuses: [200] };
  await writeFile(join(root, 'status.config.json'), JSON.stringify({ prelaunch: true, components: [component] }));
  await writeFile(join(root, 'data', 'daily', '2026-09.json'), JSON.stringify({ days: {
    '2026-09-17': { site: { checks: 1, failures: 0, worstLatencyMs: 1, state: 'operational' } },
    '2026-09-19': { site: { checks: 2, failures: 0, worstLatencyMs: 2, state: 'operational' } }
  } }));
  const fetch = async () => new Response('', { status: 200 });
  await runChecks(root, { now: new Date('2026-12-16T23:59:00Z'), fetch });
  await runChecks(root, { now: new Date('2026-12-17T00:01:00Z'), fetch });
  await runChecks(root, { now: new Date('2026-12-17T00:06:00Z'), fetch });
  const current = JSON.parse(await readFile(join(root, 'data', 'current.json'), 'utf8'));
  assert.deepEqual(current.raw.map(item => item.checkedAt), ['2026-12-17T00:01:00.000Z', '2026-12-17T00:06:00.000Z']);
  const files = await readdir(join(root, 'data', 'daily'));
  const days = Object.assign({}, ...await Promise.all(files.map(async file => JSON.parse(await readFile(join(root, 'data', 'daily', file), 'utf8')).days)));
  assert.equal(days['2026-09-17'], undefined);
  assert.equal(days['2026-09-19'].site.checks, 2);
  assert.equal(days['2026-12-16'].site.checks, 1);
  assert.equal(days['2026-12-17'].site.checks, 2);
});

test('every address of a component must answer as expected', async () => {
  const component = {probe:'http',urls:{production:'https://app.example.test/'},expectedStatuses:[200],also:[{url:'https://signin.example.test/',expectedStatuses:[200]}]};
  const seen = [];
  const ok = async url => { seen.push(url); return new Response('', {status:200}); };
  assert.equal((await probeComponent(component, {}, {fetch:ok, prelaunch:false})).success, true);
  assert.deepEqual(seen.sort(), ['https://app.example.test/','https://signin.example.test/']);
  const half = async url => new Response('', {status:url.includes('signin') ? 403 : 200});
  const result = await probeComponent(component, {consecutiveFailures:1}, {fetch:half, prelaunch:false});
  assert.equal(result.success, false); assert.equal(result.state, 'degraded');
});

test('hidden components are not probed and their stored days are kept', async (t) => {
  const { mkdtemp, mkdir, writeFile, readFile, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { runChecks } = await import('../scripts/check.mjs');
  const root = await mkdtemp(join(tmpdir(), 'keyhando-hidden-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'data', 'daily'), { recursive: true });
  const site = { id: 'site', probe: 'http', urls: { production: 'https://site.example.test/' }, expectedStatuses: [200] };
  const stay = { id: 'stay', probe: 'http', hidden: true, urls: { production: 'https://stay.example.test/' }, expectedStatuses: [200] };
  await writeFile(join(root, 'status.config.json'), JSON.stringify({ prelaunch: false, components: [site, stay] }));
  await writeFile(join(root, 'data', 'daily', '2026-12.json'), JSON.stringify({ days: { '2026-12-21': { stay: { checks: 4, failures: 0, worstLatencyMs: 9, state: 'operational' } } } }));
  const seen = [];
  await runChecks(root, { now: new Date('2026-12-22T14:00:00Z'), fetch: async url => { seen.push(url); return new Response('', { status: 200 }); } });
  assert.deepEqual(seen, ['https://site.example.test/']);
  const current = JSON.parse(await readFile(join(root, 'data', 'current.json'), 'utf8'));
  assert.deepEqual(Object.keys(current.components), ['site']);
  const days = JSON.parse(await readFile(join(root, 'data', 'daily', '2026-12.json'), 'utf8')).days;
  assert.equal(days['2026-12-21'].stay.checks, 4);
  assert.equal(days['2026-12-22'].stay, undefined);
  assert.equal(days['2026-12-22'].site.checks, 1);
});