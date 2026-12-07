// Pogosh CDS MCP server: the tools. Transport-agnostic; src/index.mjs runs it over stdio.
import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

export const VERSION = '1.0.0';

const ADVISORY = 'Pogosh CDS - advisory. Decision support for a licensed clinician, who decides. Not a diagnosis, not an order, not FDA-cleared.';

export const INSTRUCTIONS = [
  'Pogosh CDS returns structured clinical decision support for clinicians: coded labs (LOINC), imaging (RadLex), specialist routing, escalation triggers, triage tiers and clinical calculators.',
  'Rules for using these tools:',
  '1. Everything returned is advisory for a licensed clinician. Present it as suggestions with the source "Pogosh CDS - advisory". Never present it as a diagnosis or an order, and never as advice to a patient.',
  '2. Do not send patient identifiers (names, dates of birth, record numbers, contact details). With an evaluation key, send synthetic or de-identified text only; PHI requires a signed BAA with Pogosh.',
  '3. Calculators are offered, never run automatically. Call pogosh_run_calculator only when the user asked for that calculator and supplied every input value. Never guess, estimate or default an input; ask for it.',
  '4. An emergency result of null means "no defining emergency found in this text". It does not mean the patient is safe.',
  '5. Urgency tiers describe a new or changed presentation. Show the caveat for a known, stable condition when one is returned.',
  '6. Text fields named verified_summary, unit_note, evidence, notice and assurance_note are to be shown unchanged.',
  '7. Triage-layer records are labelled model_enriched: say so when you use one. They carry no coded labs or imaging.',
].join('\n');

const SETTING = z.enum(['ed', 'urgent_care', 'primary_care', 'inpatient', 'specialty_clinic', 'telehealth'])
  .describe('Where the request comes from. Routing and disposition are adjusted to it: the requester is never sent back to itself.');
const ctxShape = {
  setting: SETTING.optional(),
  specialty: z.string().max(80).optional().describe("The requesting clinician's specialty, free text, for example \"family medicine\"."),
  age: z.number().min(0).max(125).optional().describe('Patient age in years. Routing is made age-appropriate.'),
  sex: z.enum(['female', 'male']).optional().describe('Patient sex. Routing is made sex-appropriate.'),
};

/** Minimal API caller. No retries on 4xx; one retry on a gateway 5xx. */
export function makeApi({ apiKey, baseUrl = 'https://api.pogosh.com', fetchImpl = globalThis.fetch, timeoutMs = 35000 } = {}) {
  const base = String(baseUrl).replace(/\/+$/, '');
  return async function api(method, path, { query, body, auth = true } = {}, retry = true) {
    if (auth && !apiKey) return { status: 401, json: { error: 'No API key configured. Set POGOSH_API_KEY. Request an evaluation key at https://pogosh.com/#access' } };
    const qs = query ? Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') : '';
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(base + path + (qs ? '?' + qs : ''), {
        method, signal: ctrl.signal,
        headers: { Accept: 'application/json', 'User-Agent': 'pogosh-cds-mcp/' + VERSION, ...(auth ? { Authorization: 'Bearer ' + apiKey } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (retry && [502, 503, 504].includes(res.status)) return api(method, path, { query, body, auth }, false);
      const text = await res.text(); let json; try { json = text ? JSON.parse(text) : null; } catch { json = { error: text.slice(0, 300) }; }
      return { status: res.status, json };
    } catch (e) {
      return { status: 0, json: { error: e && e.name === 'AbortError' ? 'The Pogosh API did not answer in time.' : 'Could not reach the Pogosh API: ' + (e && e.message) } };
    } finally { clearTimeout(timer); }
  };
}

const HINTS = {
  401: 'The key is missing, invalid or expired. Request an evaluation key at https://pogosh.com/#access',
  403: "This key's tier does not include this tool. The note and emergency tools need a premium-tier key: support@pogosh.com",
  413: 'The note is longer than 8,000 characters. Send the relevant part.',
  429: 'The hourly rate limit or the monthly model-call budget for this key is used up. Try again later.',
};
const strip = (o) => { if (o && typeof o === 'object' && !Array.isArray(o)) { const { _meta, ...rest } = o; return rest; } return o; };
function result(r, note) {
  if (r.status >= 200 && r.status < 300) {
    return { content: [{ type: 'text', text: ADVISORY + (note ? '\n' + note : '') + '\n\n' + JSON.stringify(strip(r.json), null, 1) }] };
  }
  const msg = (r.json && r.json.error) || 'HTTP ' + r.status;
  return { isError: true, content: [{ type: 'text', text: `Pogosh API error${r.status ? ' ' + r.status : ''}: ${msg}${HINTS[r.status] ? '\n' + HINTS[r.status] : ''}${r.json && r.json.fields ? '\n' + JSON.stringify(r.json.fields) : ''}` }] };
}
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

/**
 * @param {{apiKey?:string, baseUrl?:string, fetchImpl?:Function}} opts
 * @returns {McpServer}
 */
export function createServer(opts = {}) {
  const api = makeApi(opts);
  const server = new McpServer({ name: 'pogosh-cds', title: 'Pogosh CDS', version: VERSION, websiteUrl: 'https://pogosh.com/developers' }, { instructions: INSTRUCTIONS });

  server.registerTool('pogosh_lookup_condition', {
    title: 'Look up a condition',
    description: 'Resolve a word or phrase (a complaint, a diagnosis, a problem-list entry) to Pogosh condition ids. Run this first: the other tools take the ids it returns. Substring match over aliases; pick the group whose aliases fit the clinical meaning.',
    inputSchema: z.object({ q: z.string().min(2).max(80).describe('The term, for example "kidney infection" or "pulmonary embolism".') }),
    annotations: RO,
  }, async ({ q }) => result(await api('GET', '/cds/lookup', { query: { q } })));

  server.registerTool('pogosh_get_condition', {
    title: 'Get a condition profile',
    description: 'The full profile for one condition: labs with LOINC codes, imaging with RadLex codes, each with priority (high_yield or ancillary) and rationale; specialist routing; escalation triggers; disposition; and calculators to offer. Send setting, specialty, age and sex when known so routing is adjusted to the requester and the patient.',
    inputSchema: z.object({ condition_id: z.string().min(2).max(80).describe('A condition id from pogosh_lookup_condition, for example "pyelonephritis".'), ...ctxShape }),
    annotations: RO,
  }, async ({ condition_id, ...ctx }) => result(await api('GET', '/cds/condition/' + encodeURIComponent(condition_id), { query: ctx })));

  server.registerTool('pogosh_evaluate_symptoms', {
    title: 'Evaluate symptoms',
    description: 'Match symptom or condition terms to conditions and return each match with its full profile (at most 5). The detailed match is exact, so use terms or ids from pogosh_lookup_condition. Terms with no detailed profile may return triage-layer records (model_enriched) in triage_matches. Labs listed in existing_labs are removed from the recommendations.',
    inputSchema: z.object({
      symptoms: z.array(z.string().min(2).max(80)).min(1).max(12).describe('Symptom, alias or condition terms.'),
      existing_labs: z.array(z.string().max(80)).max(40).optional().describe('Lab names already resulted.'),
      ...ctxShape,
    }),
    annotations: RO,
  }, async ({ symptoms, existing_labs, setting, specialty, age, sex }) => result(await api('POST', '/cds/evaluate', { body: {
    symptoms, existing_labs,
    ...(age !== undefined || sex ? { demographics: { age, sex } } : {}),
    ...(setting || specialty ? { context: { setting, specialty } } : {}),
  } })));

  server.registerTool('pogosh_search_triage', {
    title: 'Search the triage layer',
    description: 'Urgency tier, disposition and age- and sex-appropriate routing for rare, pediatric and specialty conditions that have no detailed profile. Records are labelled model_enriched (drafted and checked by language models, approved by the Pogosh physician owner for triage use) and carry no coded labs or imaging. Tiers: E0 immediate threat to life, limb or sight; E1 emergency evaluation the same day; urgent 24-72 hours; routine. The tier is for a new or changed presentation; show the caveat for a known stable condition.',
    inputSchema: z.object({ q: z.string().min(3).max(80).describe('Condition name or words from it.'), limit: z.number().int().min(1).max(10).optional(), ...ctxShape }),
    annotations: RO,
  }, async ({ q, limit, ...ctx }) => result(await api('GET', '/cds/triage', { query: { q, limit: limit || 5, ...ctx } })));

  server.registerTool('pogosh_list_calculators', {
    title: 'List clinical calculators',
    description: 'The catalog of clinical calculators (for example CURB-65, Wells, HEART, CHA2DS2-VASc, MELD 3.0), current versions only. Optional filter on name, id or category. Use it to find a calculator id; then pogosh_get_calculator for the inputs.',
    inputSchema: z.object({ filter: z.string().max(60).optional().describe('Case-insensitive text to match in the name, id or category.') }),
    annotations: RO,
  }, async ({ filter }) => {
    const r = await api('GET', '/cds/calculators');
    if (r.status !== 200) return result(r);
    const f = (filter || '').toLowerCase();
    const rows = (r.json.calculators || []).filter(c => !f || [c.id, c.name, c.category].some(v => String(v || '').toLowerCase().includes(f)))
      .map(c => ({ id: c.id, name: c.name, category: c.category }));
    return result({ status: 200, json: { count: rows.length, calculators: rows } });
  });

  server.registerTool('pogosh_get_calculator', {
    title: 'Get a calculator definition',
    description: 'One calculator: every input with its type, unit, plausible range and options, plus references (PubMed or DOI) and clinical notes. Use it to ask the user for the input values.',
    inputSchema: z.object({ calculator_id: z.string().min(2).max(60).describe('For example "curb65".') }),
    annotations: RO,
  }, async ({ calculator_id }) => result(await api('GET', '/cds/calculators/' + encodeURIComponent(calculator_id))));

  server.registerTool('pogosh_run_calculator', {
    title: 'Run a calculator',
    description: 'Run a calculator on input values. ONLY call this when the user asked for this calculator and gave every value: never guess, estimate or default an input (booleans the user said are absent may be sent as false). Out-of-range values are rejected, never clamped; the error lists every field to fix. Inputs and results are not logged or stored by Pogosh. Show the interpretation and any notice unchanged.',
    inputSchema: z.object({
      calculator_id: z.string().min(2).max(60),
      inputs: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).describe('Input values keyed by the input ids from pogosh_get_calculator.'),
    }),
    annotations: RO,
  }, async ({ calculator_id, inputs }) => result(await api('POST', '/cds/calculators/' + encodeURIComponent(calculator_id), { body: { inputs } })));

  server.registerTool('pogosh_emergency_check', {
    title: 'Emergency safety check on a note',
    description: 'Premium tiers. Check clinical note text for a time-critical emergency. Deliberately strict: flags only when the defining acute findings are present, applies negation, never flags on risk factors alone. A null result means "no defining emergency found in this text", NOT "safe"; say exactly that. Any non-null result must be shown prominently with its tier (E0 or E1), action, and the evidence and unit_note fields unchanged when present. Remove patient identifiers first. 8,000 characters at most. Uses a language model on the Pogosh side; the note is not stored.',
    inputSchema: z.object({ note: z.string().min(10).max(8000).describe('De-identified clinical note text.') }),
    annotations: RO,
  }, async ({ note }) => result(await api('POST', '/cds/emergency', { body: { note } })));

  server.registerTool('pogosh_analyze_note', {
    title: 'Analyze a clinical note',
    description: 'Premium tiers. A note in, the whole picture out: the presenting condition and comorbidities mapped to Pogosh profiles (labs, imaging, routing, escalation), the emergency check, history flags, calculators to offer, and procedure decisions from encoded rules when the note calls for them (interventional radiology consult rules, pulmonary embolism triage, periprocedural anticoagulation holds). Show verified_summary unchanged when present. Remove patient identifiers first. 8,000 characters at most. Uses a language model on the Pogosh side; the note is not stored.',
    inputSchema: z.object({ note: z.string().min(10).max(8000).describe('De-identified clinical note text.'), ...ctxShape }),
    annotations: RO,
  }, async ({ note, setting, specialty, age, sex }) => result(await api('POST', '/cds/note/analyze', { body: {
    note,
    ...(age !== undefined || sex ? { patient: { age, sex } } : {}),
    ...(setting || specialty ? { context: { setting, specialty } } : {}),
  } })));

  return server;
}
