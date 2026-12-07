#!/usr/bin/env node
/**
 * Pogosh CDS Hooks adapter (reference implementation, Node 20+, no dependencies).
 *
 * Exposes Pogosh as a CDS Hooks 2.0 service so an EHR that speaks CDS Hooks can show Pogosh
 * cards without custom integration work:
 *
 *   GET  /cds-services                              discovery
 *   POST /cds-services/pogosh-patient-view          cards for the patient's active problems
 *   POST /cds-services/pogosh-patient-view/feedback accepted / overridden -> Pogosh ratings
 *
 * You run this next to your EHR. It holds your Pogosh key (the EHR never sees it) and sends
 * Pogosh only the condition code, the patient's age and sex, and the care setting. No names,
 * dates of birth or record numbers leave this process.
 *
 *   POGOSH_API_KEY=... node server.mjs            (PORT, POGOSH_BASE_URL, POGOSH_SETTING,
 *                                                  POGOSH_SPECIALTY, MAX_CARDS, ALLOW_ORIGIN)
 *
 * Before production: verify the EHR's JWT (CDS Hooks "Trusting CDS Clients"), restrict
 * ALLOW_ORIGIN, and have a signed BAA with Pogosh. This file does not verify the JWT.
 */
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const SERVICE_ID = 'pogosh-patient-view';
const SOURCE = { label: 'Pogosh CDS - advisory', url: 'https://pogosh.com' };
const ICD10_SYSTEMS = ['http://hl7.org/fhir/sid/icd-10-cm', 'http://hl7.org/fhir/sid/icd-10', 'urn:oid:2.16.840.1.113883.6.90'];

export const discovery = () => ({
  services: [{
    hook: 'patient-view',
    id: SERVICE_ID,
    title: 'Pogosh CDS: workup and routing for active problems',
    description: 'For each active problem that Pogosh has a profile for: the high-yield labs (LOINC) and imaging (RadLex), when to consult which specialist, and clinical calculators to offer. Advisory, for a licensed clinician.',
    prefetch: {
      patient: 'Patient/{{context.patientId}}',
      conditions: 'Condition?patient={{context.patientId}}&clinical-status=active&category=problem-list-item',
    },
    usageRequirements: 'Advisory decision support. Requires a Pogosh API key on the adapter; PHI requires a signed BAA with Pogosh.',
  }],
});

export function ageFromBirthDate(birthDate, now = new Date()) {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(birthDate || '');
  if (!m) return undefined;
  const y = +m[1], mo = +(m[2] || 1), d = +(m[3] || 1);
  let age = now.getUTCFullYear() - y;
  if (now.getUTCMonth() + 1 < mo || (now.getUTCMonth() + 1 === mo && now.getUTCDate() < d)) age--;
  return age >= 0 && age < 130 ? age : undefined;
}

const md = (s) => String(s == null ? '' : s).replace(/([\\`*_{}\[\]<>|])/g, '\\$1');

/** Build one CDS Hooks card from a Pogosh condition profile. */
export function cardFromProfile(p) {
  const hi = (rows) => (rows || []).filter(r => r.priority === 'high_yield');
  const lines = [];
  const labs = hi(p.labs), imaging = hi(p.imaging);
  if (labs.length) { lines.push('**High-yield labs**'); labs.slice(0, 8).forEach(l => lines.push(`- ${md(l.name)}${l.loinc ? ` (LOINC ${md(l.loinc)})` : ''}${l.rationale ? `: ${md(l.rationale)}` : ''}`)); }
  if (imaging.length) { lines.push('', '**High-yield imaging**'); imaging.slice(0, 5).forEach(i => lines.push(`- ${md(i.name)}${i.rationale ? `: ${md(i.rationale)}` : ''}`)); }
  const always = (p.routing || []).filter(r => r.finding === 'default'), ifFound = (p.routing || []).filter(r => r.finding && r.finding !== 'default');
  if (always.length) lines.push('', '**Consult**: ' + always.map(r => md((r.specialists_display || r.specialists || []).join(', '))).join('; '));
  if (ifFound.length) { lines.push('', '**Also consult if**'); ifFound.slice(0, 5).forEach(r => lines.push(`- ${md(r.finding)}: ${md((r.specialists_display || r.specialists || []).join(', '))}`)); }
  if ((p.escalation || []).length) { lines.push('', '**Escalate if**'); p.escalation.slice(0, 4).forEach(e => lines.push(`- ${md(e.if)}${e.to ? ` (to ${md(e.to)})` : ''}`)); }
  if (p.disposition && p.disposition.next) lines.push('', '**Next step**: ' + md(p.disposition.next));
  lines.push('', '_Urgency and workup describe a new or changed presentation; a known, stable problem needs less. Suggestions only: the treating clinician decides._');
  const name = p.display_name || p.condition || p.condition_id;
  const summary = `Pogosh CDS: workup and routing reference for ${name}`;
  return {
    uuid: p.response_id,                       // lets the feedback endpoint rate this response
    summary: summary.length > 139 ? summary.slice(0, 136) + '...' : summary,
    indicator: 'info',
    detail: lines.join('\n'),
    source: SOURCE,
    links: [
      ...(p.suggested_calculators || []).slice(0, 3).map(c => ({ label: `Open calculator: ${c.name}`, url: `https://pogosh.com/calculators/${encodeURIComponent(c.id)}`, type: 'absolute' })),
      { label: 'About these suggestions', url: 'https://pogosh.com/security', type: 'absolute' },
    ],
  };
}

export function createAdapter({ apiKey, baseUrl = 'https://api.pogosh.com', setting, specialty, maxCards = 3, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const base = String(baseUrl).replace(/\/+$/, '');
  let catalog = null, catalogAt = 0;
  const api = async (method, path, body) => {
    const res = await fetchImpl(base + path, { method, headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };
  // ICD-10 code -> Pogosh condition id, from the catalog (cached for a day).
  const icdIndex = async () => {
    if (catalog && now() - catalogAt < 864e5) return catalog;
    const r = await api('GET', '/cds/conditions');
    if (r.status !== 200) throw Object.assign(new Error('Pogosh catalog unavailable'), { status: r.status });
    catalog = new Map(); catalogAt = +now();
    for (const c of r.json.conditions || []) if (c.icd10) { const k = String(c.icd10).toUpperCase(); if (!catalog.has(k)) catalog.set(k, c.id); }
    return catalog;
  };

  /** Exact ICD-10 match only: a card for the wrong condition is worse than no card. */
  const conditionIdsFor = async (conditions) => {
    const idx = await icdIndex(); const ids = [];
    for (const c of conditions) {
      const status = c.clinicalStatus?.coding?.[0]?.code;
      if (status && status !== 'active' && status !== 'recurrence' && status !== 'relapse') continue;
      for (const coding of c.code?.coding || []) {
        if (!ICD10_SYSTEMS.includes(coding.system)) continue;
        const id = idx.get(String(coding.code || '').toUpperCase());
        if (id && !ids.includes(id)) ids.push(id);
      }
    }
    return ids;
  };

  async function patientView(reqBody) {
    if (!reqBody || reqBody.hook !== 'patient-view' || !reqBody.context?.patientId) return { status: 400, json: { error: 'Expected a patient-view request with context.patientId' } };
    const pf = reqBody.prefetch || {};
    // Prefetch is the only data source here. A production adapter would fall back to fhirServer + fhirAuthorization.
    if (!pf.patient || !pf.conditions) return { status: 412, json: { error: 'This service needs the patient and conditions prefetch.' } };
    const conditions = (pf.conditions.entry || []).map(e => e.resource).filter(r => r && r.resourceType === 'Condition');
    const ids = (await conditionIdsFor(conditions)).slice(0, maxCards);
    const age = ageFromBirthDate(pf.patient.birthDate, now());
    const sex = ['female', 'male'].includes(pf.patient.gender) ? pf.patient.gender : undefined;
    const q = Object.entries({ setting, specialty, age, sex }).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
    const cards = [];
    for (const id of ids) {
      const r = await api('GET', '/cds/condition/' + encodeURIComponent(id) + (q ? '?' + q : ''));
      if (r.status === 200) cards.push(cardFromProfile(r.json));
      else if (r.status === 401 || r.status === 429) throw Object.assign(new Error((r.json && r.json.error) || 'Pogosh API error'), { status: r.status });
    }
    return { status: 200, json: { cards } };
  }

  async function feedback(reqBody) {
    const list = Array.isArray(reqBody?.feedback) ? reqBody.feedback : null;
    if (!list) return { status: 400, json: { error: 'Expected { feedback: [...] }' } };
    for (const f of list) {
      if (!f || !/^[0-9a-f-]{36}$/i.test(f.card || '')) continue;
      const rating = f.outcome === 'accepted' ? 'up' : f.outcome === 'overridden' ? 'down' : null;
      if (!rating) continue;
      const comment = f.overrideReason?.userComment ? String(f.overrideReason.userComment).slice(0, 2000) : undefined;
      await api('POST', '/cds/rate', { response_id: f.card, rating, ...(comment ? { comment } : {}) }).catch(() => {});
    }
    return { status: 200, json: {} };
  }

  return { discovery, patientView, feedback };
}

export function createHttpServer(opts = {}) {
  const adapter = createAdapter(opts);
  const allowOrigin = opts.allowOrigin || '*';
  return http.createServer(async (req, res) => {
    const send = (status, json) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': allowOrigin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Expose-Headers': 'Origin, Accept, Content-Location, Location, X-Requested-With', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(json));
    };
    try {
      const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '');
      if (req.method === 'OPTIONS') return send(204, {});
      if (req.method === 'GET' && path === '/cds-services') return send(200, adapter.discovery());
      if (req.method === 'POST' && (path === `/cds-services/${SERVICE_ID}` || path === `/cds-services/${SERVICE_ID}/feedback`)) {
        let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 2e6) return send(413, { error: 'Request too large' }); }
        let body; try { body = JSON.parse(raw || '{}'); } catch { return send(400, { error: 'Invalid JSON' }); }
        const r = path.endsWith('/feedback') ? await adapter.feedback(body) : await adapter.patientView(body);
        return send(r.status, r.json);
      }
      return send(404, { error: 'Not found' });
    } catch (e) {
      // Never leak request content into logs or responses.
      return send(e.status === 401 || e.status === 429 ? 503 : 500, { error: 'Pogosh adapter error' });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!process.env.POGOSH_API_KEY) { console.error('Set POGOSH_API_KEY first.'); process.exit(2); }
  const port = Number(process.env.PORT || 8787);
  createHttpServer({
    apiKey: process.env.POGOSH_API_KEY, baseUrl: process.env.POGOSH_BASE_URL || 'https://api.pogosh.com',
    setting: process.env.POGOSH_SETTING || undefined, specialty: process.env.POGOSH_SPECIALTY || undefined,
    maxCards: Number(process.env.MAX_CARDS || 3), allowOrigin: process.env.ALLOW_ORIGIN || '*',
  }).listen(port, () => console.log(`Pogosh CDS Hooks adapter on http://localhost:${port}/cds-services`));
}
