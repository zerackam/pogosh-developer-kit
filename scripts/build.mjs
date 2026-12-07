// Builds the generated parts of the kit from openapi.yaml:
//   openapi.json, postman/pogosh-cds.postman_collection.json, postman/pogosh-cds.postman_environment.json
// Usage: node scripts/build.mjs      (needs Python with PyYAML for the YAML -> JSON step)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => path.join(root, ...a);
execFileSync('python', ['-c', "import yaml,json,sys;d=yaml.safe_load(open(sys.argv[1],encoding='utf-8'));json.dump(d,open(sys.argv[2],'w',encoding='utf-8',newline='\\n'),indent=2,ensure_ascii=False)", P('openapi.yaml'), P('openapi.json')]);
const spec = JSON.parse(fs.readFileSync(P('openapi.json'), 'utf8'));

// Request bodies that have no example in the spec (fictional patients only).
const NOTE = '58F with CKD 3b presents with 3 days of dysuria, left flank pain, fever 38.9 and rigors. On apixaban for AF. HR 112, BP 104/62. Left CVA tenderness. UA: pyuria, nitrite positive.';
const CHART = { demographics: { age: 58, gender: 'female' }, problems: [{ name: 'Chronic kidney disease stage 3b', icd10: 'N18.32', status: 'active', onset: '2022-03-01' }], medications: [{ name: 'Apixaban 5 mg twice daily' }], allergies: ['Sulfa (rash)'], labs: { Creatinine: [{ value: 1.7, unit: 'mg/dL', date: '2026-09-02', interpretation: 'high' }] }, imaging_reports: [{ modality: 'US', name: 'Renal ultrasound', date: '2026-03-15', impression: 'No hydronephrosis.' }], notes: [{ date: '2026-09-02', title: 'Nephrology clinic', content: 'CKD 3b stable.' }], extracted_facts: null };
const BODIES = {
  analyzeAgainstProfile: { condition_id: 'pyelonephritis', analysis_type: 'labs', ordered_labs: ['Urinalysis', 'CBC'], patient_data: { vitals: { temp_c: 38.6 } } },
  writeNote: { note: NOTE, analysis: { '...': 'paste the /cds/note/analyze response here' }, note_type: 'encounter' },
  analyzeChart: { clinician_input: 'c/o dysuria and L flank pain x3d, fever, rigors. +CVA tenderness. On apixaban.', note_type: 'h-and-p', chart: CHART },
  chartFollowup: { chart: CHART, prior_note: { date: '2026-09-02', title: 'Nephrology clinic', content: 'CKD 3b stable.' }, interval_update: 'Fever resolved on day 2 of antibiotics.' },
  chartDisposition: { chart: CHART, note_type: 'discharge', baseline_note: { date: '2026-10-01', content: 'Admitted with pyelonephritis.' }, subsequent_notes: [{ date: '2026-10-03', content: 'Afebrile, tolerating oral intake.' }] },
  chartSummary: { chart: CHART },
  peTriage: { note: '67M with CTPA-confirmed bilateral pulmonary emboli, BP 84/50, HR 124, SpO2 88% on 6 L, troponin elevated, RV dilated on echo.' },
  peChat: { messages: [{ role: 'user', content: '67M with CTPA-confirmed bilateral PE, BP 84/50, HR 124.' }] },
  anticoagChat: { messages: [{ role: 'user', content: 'Patient on apixaban 5 mg twice daily, eGFR 60, scheduled for a percutaneous liver biopsy. When to hold and restart?' }] },
  sendFeedback: { condition_id: 'pyelonephritis', condition: 'Pyelonephritis', type: 'missing_lab', text: 'Should include lactate when hypotensive', source: 'your-app' },
};

const deref = (o) => (o && o.$ref ? o.$ref.split('/').slice(1).reduce((a, k) => a[k], spec) : o);
const folders = new Map(spec.tags.map(t => [t.name, { name: t.name, description: t.description, item: [] }]));
for (const [p, ops] of Object.entries(spec.paths)) {
  for (const method of ['get', 'post']) {
    const op = ops[method]; if (!op) continue;
    const params = (op.parameters || []).map(deref);
    const pathVars = params.filter(x => x.in === 'path');
    const query = params.filter(x => x.in === 'query').map(x => ({ key: x.name, value: String(x.example ?? x.schema?.example ?? ''), description: x.description || '', disabled: !x.required }));
    const pmPath = p.replace(/\{(\w+)\}/g, ':$1').split('/').filter(Boolean);
    const body = method === 'post' ? (op.requestBody?.content?.['application/json']?.example ?? BODIES[op.operationId]) : undefined;
    if (method === 'post' && body === undefined) throw new Error('no example body for ' + op.operationId);
    const raw = '{{baseUrl}}/' + pmPath.join('/') + (query.filter(q => !q.disabled).length ? '?' + query.filter(q => !q.disabled).map(q => q.key + '=' + encodeURIComponent(q.value)).join('&') : '');
    folders.get(op.tags[0]).item.push({
      name: op.summary,
      request: {
        method: method.toUpperCase(),
        description: (op.description || '').trim() + `\n\n\`${method.toUpperCase()} ${p}\``,
        header: body ? [{ key: 'Content-Type', value: 'application/json' }] : [],
        ...(Array.isArray(op.security) && op.security.length === 0 ? { auth: { type: 'noauth' } } : {}),
        ...(body ? { body: { mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } } } : {}),
        url: { raw, host: ['{{baseUrl}}'], path: pmPath, ...(query.length ? { query } : {}),
          ...(pathVars.length ? { variable: pathVars.map(v => ({ key: v.name, value: String(v.example ?? v.schema?.example ?? ''), description: v.description || '' })) } : {}) },
      },
      response: [],
    });
  }
}
const collection = {
  info: {
    name: 'Pogosh CDS API',
    description: [
      'Clinical decision support as a JSON API: coded labs (LOINC), imaging (RadLex), specialist routing, escalation, an emergency safety check, note tools and clinical calculators.',
      '',
      '**Start here**',
      '1. Set the `apiKey` collection variable (Variables tab). Get an evaluation key at https://pogosh.com/#access.',
      '2. Send **Service health** (no key), then **The condition catalog**.',
      '3. Send **Symptoms to matched conditions with full profiles**.',
      '',
      '**Rules that come with the API**',
      '- Advisory only: show results as suggestions for a licensed clinician; never auto-order.',
      '- No PHI without a signed BAA. An evaluation key is for synthetic or de-identified notes only. Every example here is a fictional patient.',
      '- Call the API from your server; never put the key in browser or mobile code.',
      '',
      'Docs: https://pogosh.com/developers - Integration guide: https://api.pogosh.com/docs/api - OpenAPI: https://pogosh.com/openapi.json - Support: support@pogosh.com',
    ].join('\n'),
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    version: spec.info.version,
  },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{apiKey}}', type: 'string' }] },
  variable: [{ key: 'baseUrl', value: 'https://api.pogosh.com' }, { key: 'apiKey', value: '' }],
  item: [...folders.values()].filter(f => f.item.length),
};
fs.writeFileSync(P('postman', 'pogosh-cds.postman_collection.json'), JSON.stringify(collection, null, 2) + '\n');
fs.writeFileSync(P('postman', 'pogosh-cds.postman_environment.json'), JSON.stringify({
  name: 'Pogosh CDS - production', values: [
    { key: 'baseUrl', value: 'https://api.pogosh.com', type: 'default', enabled: true },
    { key: 'apiKey', value: '', type: 'secret', enabled: true }],
  _postman_variable_scope: 'environment' }, null, 2) + '\n');
console.log('openapi.json:', Object.keys(spec.paths).length, 'paths;', 'postman:', collection.item.reduce((n, f) => n + f.item.length, 0), 'requests in', collection.item.length, 'folders');
