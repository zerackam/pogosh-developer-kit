// Calls the live API and validates every 200 response against the OpenAPI schema.
//   POGOSH_API_KEY=<premium-tier key> [POGOSH_DEMO_KEY=<demo-tier key>] [POGOSH_BASE_URL=...] node tests/conformance.mjs
// Fictional patients only. Model-backed calls count against the key's monthly budget (about 10 calls).
import fs from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const spec = JSON.parse(fs.readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'));
const BASE = process.env.POGOSH_BASE_URL || 'https://api.pogosh.com';
const KEY = process.env.POGOSH_API_KEY, DEMO = process.env.POGOSH_DEMO_KEY;
if (!KEY) { console.error('POGOSH_API_KEY required'); process.exit(2); }

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ $id: 'https://pogosh.com/openapi.json', ...spec });
const validatorFor = (p, method, status) => {
  let r = spec.paths[p][method].responses[String(status)];
  if (!r) return null;
  let ptr = `#/paths/${p.replace(/~/g, '~0').replace(/\//g, '~1')}/${method}/responses/${status}`;
  if (r.$ref) ptr = r.$ref;
  return ajv.compile({ $ref: 'https://pogosh.com/openapi.json' + ptr + '/content/application~1json/schema' });
};

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  <-- ' + String(extra).slice(0, 400))); };
const call = async (p, method, { pathParams = {}, query = '', body, key = KEY, expect = 200 } = {}) => {
  const url = BASE + p.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(pathParams[k])) + query;
  const res = await fetch(url, { method: method.toUpperCase(), headers: { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => null);
  const name = `${method.toUpperCase()} ${p}${query} -> ${expect}`;
  if (res.status !== expect) { ok(name, false, `got ${res.status} ${JSON.stringify(json)}`); return json; }
  const v = validatorFor(p, method, expect);
  if (!v) { ok(name + ' (status documented)', false, 'status not in the spec'); return json; }
  ok(name, v(json), JSON.stringify(v.errors && v.errors.slice(0, 3)));
  return json;
};

const NOTE = '58F with CKD 3b presents with 3 days of dysuria, left flank pain, fever 38.9 and rigors. On apixaban for AF. HR 112, BP 104/62. Left CVA tenderness. UA: pyuria, nitrite positive.';
const CHART = { demographics: { age: 58, gender: 'female' }, problems: [{ name: 'Chronic kidney disease stage 3b', icd10: 'N18.32', status: 'active' }], medications: [{ name: 'Apixaban 5 mg twice daily' }], allergies: ['Sulfa (rash)'], labs: { Creatinine: [{ value: 1.7, unit: 'mg/dL', date: '2026-09-02', interpretation: 'high' }] }, notes: [{ date: '2026-09-02', title: 'Nephrology clinic', content: 'CKD 3b stable.' }] };

await call('/cds/health', 'get', { key: null });
await call('/cds/me', 'get');
await call('/cds/conditions', 'get');
await call('/cds/conditions', 'get', { key: null, expect: 401 });
await call('/cds/lookup', 'get', { query: '?q=kidney%20infection' });
await call('/cds/lookup', 'get', { query: '?q=u', expect: 400 });
const ev = await call('/cds/evaluate', 'post', { body: { symptoms: ['dysuria', 'flank pain', 'fever'], existing_labs: ['Urinalysis'], demographics: { age: 34, sex: 'female' }, context: { setting: 'urgent_care', specialty: 'family medicine' } } });
await call('/cds/condition/{id}', 'get', { pathParams: { id: 'pyelonephritis' }, query: '?setting=ed&age=45&sex=male' });
await call('/cds/condition/{id}', 'get', { pathParams: { id: 'not_a_condition' }, expect: 404 });
await call('/cds/procedures', 'get', { query: '?q=nephrostomy' });
await call('/cds/triage', 'get', { query: '?q=diaphragmatic%20hernia&limit=2' });
await call('/cds/triage/{id}', 'get', { pathParams: { id: 'diaphragmatic_hernias' }, query: '?setting=ed&age=52&sex=male' });
await call('/cds/calculators', 'get');
await call('/cds/calculators/{id}', 'get', { pathParams: { id: 'curb65' } });
await call('/cds/calculators/{id}', 'post', { pathParams: { id: 'curb65' }, body: { inputs: { confusion: true, rr: true, age65: true } } });
await call('/cds/calculators/{id}', 'post', { pathParams: { id: 'psi' }, body: { inputs: {} }, expect: 400 });
await call('/cds/emergency', 'post', { body: { note: '34M motorcycle crash, right knee dislocated and reduced on scene; foot now cool and pale, DP pulse faint, ABI 0.7.' } });
await call('/cds/emergency', 'post', { body: { note: 'Routine follow-up for well-controlled hypertension, no complaints.' } });
await call('/cds/analyze', 'post', { body: { condition_id: 'pyelonephritis', analysis_type: 'labs', ordered_labs: ['Urinalysis'], patient_data: { vitals: { temp_c: 38.6 } } } });
const an = await call('/cds/note/analyze', 'post', { body: { note: NOTE, context: { setting: 'ed' }, patient: { age: 58, sex: 'female' } } });
await call('/cds/note/write', 'post', { body: { note: NOTE, analysis: an, note_type: 'encounter' } });
await call('/cds/chart/analyze', 'post', { body: { clinician_input: 'c/o dysuria and L flank pain x3d, fever, rigors. +CVA tenderness. On apixaban.', note_type: 'h-and-p', chart: CHART } });
await call('/cds/chart/summary', 'post', { body: { chart: CHART } });
await call('/cds/chart/followup', 'post', { body: { chart: CHART, prior_note: { date: '2026-09-02', title: 'Nephrology clinic', content: 'CKD 3b stable.' }, interval_update: 'Fever resolved on day 2 of antibiotics.' } });
await call('/cds/chart/disposition', 'post', { body: { chart: CHART, note_type: 'discharge', baseline_note: { date: '2026-10-01', content: 'Admitted with pyelonephritis.' }, subsequent_notes: [{ date: '2026-10-03', content: 'Afebrile, tolerating oral intake.' }] } });
await call('/cds/pe/triage', 'post', { body: { note: '67M with CTPA-confirmed bilateral pulmonary emboli, BP 84/50, HR 124, SpO2 88% on 6 L, troponin elevated, RV dilated on echo.' } });
await call('/cds/pe/chat', 'post', { body: { messages: [{ role: 'user', content: '67M with CTPA-confirmed bilateral PE, BP 84/50, HR 124.' }] } });
await call('/cds/anticoag/chat', 'post', { body: { messages: [{ role: 'user', content: 'Patient on apixaban 5 mg twice daily, eGFR 60, scheduled for a percutaneous liver biopsy. When to hold?' }] } });
const item = ev?.matches?.[0]?.labs?.[0]?.item_id;
await call('/cds/rate', 'post', { body: { response_id: ev?.response_id, item_id: item, rating: 'up' } });
await call('/cds/usage', 'post', { body: { response_id: ev?.response_id, item_id: item, action: 'accepted' } });
await call('/cds/rate', 'post', { body: { response_id: '00000000-0000-4000-8000-000000000000', rating: 'up' }, expect: 404 });
await call('/cds/feedback', 'post', { body: { condition_id: 'pyelonephritis', condition: 'Pyelonephritis', type: 'other', text: 'developer-kit conformance test, please ignore', source: 'developer-kit' } });
if (DEMO) {
  await call('/cds/evaluate', 'post', { key: DEMO, body: { symptoms: ['kidney infection'] } });
  await call('/cds/calculators/{id}', 'post', { key: DEMO, pathParams: { id: 'curb65' }, body: { inputs: { confusion: true } } });
  await call('/cds/triage', 'get', { key: DEMO, query: '?q=diaphragmatic%20hernia&limit=1' });
  await call('/cds/emergency', 'post', { key: DEMO, body: { note: 'x' }, expect: 403 });
  await call('/cds/note/analyze', 'post', { key: DEMO, body: { note: NOTE }, expect: 403 });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
