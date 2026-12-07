// Starts the server over stdio and drives it with the official MCP client.
//   node test/mcp.test.mjs                      offline: tool list, key error, input validation
//   POGOSH_API_KEY=... node test/mcp.test.mjs   also calls the live API (fictional patient)
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  <-- ' + String(x).slice(0, 400))); };
const entry = fileURLToPath(new URL('../src/index.mjs', import.meta.url));
const connect = async (env) => {
  const client = new Client({ name: 'pogosh-mcp-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env: { ...process.env, ...env }, stderr: 'ignore' }));
  return client;
};
const text = (r) => (r.content || []).map(c => c.text || '').join('\n');

// ---- offline
let c = await connect({ POGOSH_API_KEY: '' });
const tools = (await c.listTools()).tools;
const names = tools.map(t => t.name).sort();
ok('9 tools listed', names.length === 9, names);
ok('every tool has a description and an object input schema', tools.every(t => t.description && t.description.length > 40 && t.inputSchema && t.inputSchema.type === 'object'), '');
ok('every tool is marked read-only', tools.every(t => t.annotations && t.annotations.readOnlyHint === true), JSON.stringify(tools.map(t => t.annotations)));
ok('server sends instructions with the advisory rule', /advisory/i.test(c.getInstructions?.() || ''), c.getInstructions?.());
let r = await c.callTool({ name: 'pogosh_lookup_condition', arguments: { q: 'kidney infection' } });
ok('no key -> clear error, not a crash', r.isError === true && /POGOSH_API_KEY/.test(text(r)), text(r));
r = await c.callTool({ name: 'pogosh_lookup_condition', arguments: { q: 'x' } }).catch(e => ({ isError: true, content: [{ text: String(e.message) }] }));
ok('too-short term is rejected by the input schema', r.isError === true, text(r));
await c.close();

// ---- live
if (process.env.POGOSH_API_KEY) {
  c = await connect({});
  r = await c.callTool({ name: 'pogosh_lookup_condition', arguments: { q: 'kidney infection' } });
  ok('lookup returns pyelonephritis', !r.isError && /pyelonephritis/.test(text(r)) && /advisory/i.test(text(r)), text(r));
  r = await c.callTool({ name: 'pogosh_get_condition', arguments: { condition_id: 'pyelonephritis', setting: 'ed', age: 45, sex: 'male' } });
  ok('condition profile has LOINC labs and context', !r.isError && /"loinc"/.test(text(r)) && /context_applied/.test(text(r)), text(r));
  r = await c.callTool({ name: 'pogosh_evaluate_symptoms', arguments: { symptoms: ['dysuria', 'flank pain', 'fever'], age: 34, sex: 'female', setting: 'urgent_care' } });
  ok('evaluate returns matches', !r.isError && /"match_count"/.test(text(r)), text(r));
  r = await c.callTool({ name: 'pogosh_search_triage', arguments: { q: 'diaphragmatic hernia', limit: 1 } });
  ok('triage search returns a model_enriched record', !r.isError && /model_enriched/.test(text(r)), text(r));
  r = await c.callTool({ name: 'pogosh_list_calculators', arguments: { filter: 'curb' } });
  ok('calculator list filters', !r.isError && /curb65/.test(text(r)) && !/"heart"/.test(text(r)), text(r));
  r = await c.callTool({ name: 'pogosh_get_calculator', arguments: { calculator_id: 'curb65' } });
  ok('calculator definition has inputs and references', !r.isError && /"inputs"/.test(text(r)) && /"references"/.test(text(r)), text(r));
  r = await c.callTool({ name: 'pogosh_run_calculator', arguments: { calculator_id: 'curb65', inputs: { confusion: true, rr: true, age65: true } } });
  ok('CURB-65 runs: score 3', !r.isError && /"value": 3/.test(text(r)), text(r));
  r = await c.callTool({ name: 'pogosh_run_calculator', arguments: { calculator_id: 'psi', inputs: {} } });
  ok('missing inputs -> error that lists the fields', r.isError === true && /field/.test(text(r)), text(r));
  r = await c.callTool({ name: 'pogosh_emergency_check', arguments: { note: '34M motorcycle crash, right knee dislocated and reduced on scene; foot now cool and pale, DP pulse faint, ABI 0.7.' } });
  ok('emergency check: fires on a threatened limb, or reports the tier limit', (!r.isError && /knee_dislocation_vascular/.test(text(r))) || (r.isError && /403/.test(text(r))), text(r));
  r = await c.callTool({ name: 'pogosh_analyze_note', arguments: { note: '58F with CKD 3b presents with 3 days of dysuria, left flank pain, fever 38.9 and rigors. Left CVA tenderness. UA: pyuria, nitrite positive.', setting: 'ed', age: 58, sex: 'female' } });
  ok('note analysis: matched condition, or the tier limit', (!r.isError && /"matched": true/.test(text(r))) || (r.isError && /403/.test(text(r))), text(r));
  await c.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
