// node test.mjs                       offline (fake Pogosh API)
// POGOSH_API_KEY=... node test.mjs    also runs one request through the live API (fictional patient)
import { createAdapter, createHttpServer, cardFromProfile, ageFromBirthDate, discovery } from './server.mjs';
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  <-- ' + String(typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400))); };

const PROFILE = { response_id: '11111111-2222-4333-8444-555555555555', condition: 'Pyelonephritis', condition_id: 'pyelonephritis',
  labs: [{ name: 'Urine culture', loinc: '630-4', priority: 'high_yield', rationale: 'organism ID' }, { name: 'Lactate', loinc: '2524-7', priority: 'ancillary' }],
  imaging: [{ name: 'CT abdomen/pelvis', radlex: 'RPID145', priority: 'high_yield', rationale: 'if obstruction suspected' }],
  routing: [{ specialists: ['Urology'], specialists_display: ['Urology'], finding: 'obstruction or abscess' }],
  escalation: [{ to: 'ED', if: 'sepsis criteria' }], disposition: { setting: 'ED', urgency: 'urgent', next: 'Complete the workup.' },
  suggested_calculators: [{ id: 'qsofa', name: 'qSOFA', why: 'matched condition' }] };
const calls = [];
const fakeFetch = async (url, init) => {
  calls.push({ url, init });
  const u = new URL(url);
  const j = (status, body) => ({ status, json: async () => body });
  if (u.pathname === '/cds/conditions') return j(200, { conditions: [{ id: 'pyelonephritis', icd10: 'N10' }, { id: 'community_acquired_pneumonia', icd10: 'J18.9' }] });
  if (u.pathname === '/cds/condition/pyelonephritis') return j(200, PROFILE);
  if (u.pathname === '/cds/rate') return j(200, { ok: true });
  return j(404, { error: 'Condition not found' });
};
const cond = (code, status = 'active', system = 'http://hl7.org/fhir/sid/icd-10-cm') => ({ resource: { resourceType: 'Condition', clinicalStatus: { coding: [{ code: status }] }, code: { coding: [{ system, code }], text: 'x' } } });
const hookReq = (entries) => ({ hook: 'patient-view', hookInstance: 'd1577c69-dfbe-44ad-ba6d-3e05e953b2ea', context: { userId: 'Practitioner/1', patientId: 'p1' },
  prefetch: { patient: { resourceType: 'Patient', id: 'p1', name: [{ family: 'Example', given: ['Pat'] }], gender: 'female', birthDate: '1968-03-02' }, conditions: { resourceType: 'Bundle', entry: entries } } });

// ---- pure functions
const d = discovery().services[0];
ok('discovery has the required fields', d.hook === 'patient-view' && d.id && d.description && d.prefetch.patient && d.prefetch.conditions, d);
ok('age from birth date', ageFromBirthDate('1968-03-02', new Date('2026-12-04T00:00:00Z')) === 58 && ageFromBirthDate('1968-12-25', new Date('2026-12-04T00:00:00Z')) === 57 && ageFromBirthDate('bad') === undefined);
const card = cardFromProfile(PROFILE);
ok('card has summary < 140, indicator, source.label', card.summary.length < 140 && card.indicator === 'info' && card.source.label === 'Pogosh CDS - advisory', card);
ok('card detail lists high-yield only and says the clinician decides', /Urine culture \(LOINC 630-4\)/.test(card.detail) && !/Lactate/.test(card.detail) && /clinician decides/.test(card.detail), card.detail);
ok('card links have label, url, type', card.links.every(l => l.label && /^https:/.test(l.url) && l.type === 'absolute'), card.links);

// ---- adapter with a fake API
const a = createAdapter({ apiKey: 'k', fetchImpl: fakeFetch, setting: 'primary_care', now: () => new Date('2026-12-04T00:00:00Z') });
let r = await a.patientView(hookReq([cond('N10'), cond('J18.9', 'resolved'), cond('N10'), cond('Z99.9')]));
ok('one card for the one active, known problem', r.status === 200 && r.json.cards.length === 1 && r.json.cards[0].uuid === PROFILE.response_id, r);
const profCall = calls.find(c => c.url.includes('/cds/condition/'));
ok('sends age, sex and setting, and nothing else about the patient', /age=58/.test(profCall.url) && /sex=female/.test(profCall.url) && /setting=primary_care/.test(profCall.url) && !/Example|Pat|1968|p1/.test(profCall.url + JSON.stringify(profCall.init.body || '')), profCall.url);
ok('no request to Pogosh carries a name, birth date or patient id', calls.every(c => !/Example|1968-03-02|"p1"/.test(c.url + String(c.init.body || ''))), calls.map(c => c.url));
r = await a.patientView(hookReq([cond('Z99.9'), cond('12345', 'active', 'http://snomed.info/sct')]));
ok('unknown or non-ICD-10 problems -> no cards (silence, not noise)', r.status === 200 && r.json.cards.length === 0, r);
r = await a.patientView({ hook: 'patient-view', context: { patientId: 'p1' }, prefetch: {} });
ok('missing prefetch -> 412', r.status === 412, r);
r = await a.patientView({ hook: 'order-sign', context: { patientId: 'p1' } });
ok('wrong hook -> 400', r.status === 400, r);
calls.length = 0;
r = await a.feedback({ feedback: [{ card: PROFILE.response_id, outcome: 'overridden', overrideReason: { userComment: 'Not relevant today' }, outcomeTimestamp: '2026-12-04T10:00:00Z' }, { card: 'not-a-uuid', outcome: 'accepted' }] });
const rate = calls.find(c => c.url.endsWith('/cds/rate'));
ok('feedback: overridden -> one thumbs-down with the comment', r.status === 200 && calls.length === 1 && /"rating":"down"/.test(rate.init.body) && /Not relevant today/.test(rate.init.body), calls);

// ---- over HTTP
const server = createHttpServer({ apiKey: 'k', fetchImpl: fakeFetch }).listen(0);
const base = 'http://127.0.0.1:' + server.address().port;
let h = await fetch(base + '/cds-services'); let j = await h.json();
ok('GET /cds-services over HTTP with CORS', h.status === 200 && j.services.length === 1 && h.headers.get('access-control-allow-origin') === '*', j);
h = await fetch(base + '/cds-services/pogosh-patient-view', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(hookReq([cond('N10')])) }); j = await h.json();
ok('POST service over HTTP returns { cards }', h.status === 200 && Array.isArray(j.cards) && j.cards.length === 1, j);
h = await fetch(base + '/cds-services/pogosh-patient-view', { method: 'POST', body: '{not json' });
ok('bad JSON -> 400', h.status === 400, h.status);
h = await fetch(base + '/nope'); ok('unknown path -> 404', h.status === 404, h.status);
server.close();

// ---- live
if (process.env.POGOSH_API_KEY) {
  const live = createAdapter({ apiKey: process.env.POGOSH_API_KEY, baseUrl: process.env.POGOSH_BASE_URL || 'https://api.pogosh.com', setting: 'primary_care' });
  r = await live.patientView(hookReq([cond('N10')]));
  ok('live: a card for pyelonephritis with coded labs', r.status === 200 && r.json.cards.length === 1 && /LOINC/.test(r.json.cards[0].detail) && /^[0-9a-f-]{36}$/.test(r.json.cards[0].uuid), r);
  if (r.json.cards[0]) console.log('\n--- live card ---\n' + r.json.cards[0].summary + '\n' + r.json.cards[0].detail.slice(0, 700));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
