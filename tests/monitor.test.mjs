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
