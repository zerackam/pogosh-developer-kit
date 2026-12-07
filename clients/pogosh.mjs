/**
 * Pogosh CDS API - single-file JavaScript client (Node 18+, no dependencies).
 *
 *   import { Pogosh } from './pogosh.mjs';
 *   const pogosh = new Pogosh({ apiKey: process.env.POGOSH_API_KEY });
 *   const profile = await pogosh.condition('pyelonephritis', { setting: 'ed', age: 45, sex: 'male' });
 *
 * Rules that come with the API:
 *  - Server-side only. Never ship the key in browser code, a mobile app or a public repository.
 *  - Advisory only. Show recommendations as suggestions for a licensed clinician; never auto-order.
 *  - No PHI without a signed BAA. An evaluation key is for synthetic or de-identified notes.
 *  - Ignore fields you do not know: fields are added without a version change.
 *
 * Reference: https://pogosh.com/developers  -  OpenAPI: https://pogosh.com/openapi.json
 */

export class PogoshError extends Error {
  constructor(status, body) {
    super((body && body.error) || `Pogosh API returned HTTP ${status}`);
    this.name = 'PogoshError';
    this.status = status;   // 400 bad input, 401 key, 403 tier, 404, 413 note too long, 429 limit, 5xx
    this.body = body;       // the JSON error body; calculator errors carry `fields`
  }
}

export class Pogosh {
  /**
   * @param {object} o
   * @param {string} o.apiKey      Your key. Required for everything except health().
   * @param {string} [o.baseUrl]   Default https://api.pogosh.com
   * @param {number} [o.timeoutMs] Default 35000. The gateway's own limit is 30 s.
   * @param {object} [o.context]   Default { setting, specialty } sent with calls that accept it.
   * @param {Function} [o.fetch]   A fetch implementation (defaults to the global one).
   */
  constructor({ apiKey, baseUrl = 'https://api.pogosh.com', timeoutMs = 35000, context = null, fetch: f } = {}) {
    this.apiKey = apiKey || null;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.context = context;
    this._fetch = f || globalThis.fetch;
    if (!this._fetch) throw new Error('No fetch available: use Node 18+ or pass { fetch }.');
  }

  async _call(method, path, { query, body, auth = true, retry = true } = {}) {
    if (auth && !this.apiKey) throw new Error('Pogosh: apiKey is required for ' + path);
    const qs = query ? Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') : '';
    const url = this.baseUrl + path + (qs ? '?' + qs : '');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res;
    try {
      res = await this._fetch(url, {
        method,
        headers: { ...(auth ? { Authorization: 'Bearer ' + this.apiKey } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), Accept: 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
    } finally { clearTimeout(timer); }
    // The guide's advice: retry once on a gateway 5xx.
    if (retry && (res.status === 502 || res.status === 503 || res.status === 504)) return this._call(method, path, { query, body, auth, retry: false });
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = { error: text.slice(0, 300) }; }
    if (!res.ok) throw new PogoshError(res.status, json);
    return json;
  }

  _ctxQuery(o = {}) {
    const c = { ...(this.context || {}), ...o };
    return { setting: c.setting, specialty: c.specialty, age: c.age, sex: c.sex };
  }
  _ctxBody(o = {}) {
    const c = { ...(this.context || {}), ...(o.context || {}) };
    return (c.setting || c.specialty) ? { setting: c.setting, specialty: c.specialty } : undefined;
  }

  // ---- service
  health() { return this._call('GET', '/cds/health', { auth: false }); }
  me() { return this._call('GET', '/cds/me'); }

  // ---- corpus (no language model, every tier)
  conditions() { return this._call('GET', '/cds/conditions'); }
  lookup(q) { return this._call('GET', '/cds/lookup', { query: { q } }); }
  /** @param {{symptoms:string[], existing_labs?:string[], demographics?:{age?:number,sex?:string}, context?:{setting?:string,specialty?:string}}} req */
  evaluate(req) { return this._call('POST', '/cds/evaluate', { body: { ...req, context: this._ctxBody(req) } }); }
  condition(id, opts) { return this._call('GET', '/cds/condition/' + encodeURIComponent(id), { query: this._ctxQuery(opts) }); }
  procedures({ category, q } = {}) { return this._call('GET', '/cds/procedures', { query: { category, q } }); }

  // ---- triage layer (every tier)
  triageSearch(q, opts = {}) { return this._call('GET', '/cds/triage', { query: { q, limit: opts.limit, ...this._ctxQuery(opts) } }); }
  triage(id, opts) { return this._call('GET', '/cds/triage/' + encodeURIComponent(id), { query: this._ctxQuery(opts) }); }

  // ---- calculators (offered, never run automatically; every tier)
  calculators({ includeSuperseded = false } = {}) { return this._call('GET', '/cds/calculators', { query: { include_superseded: includeSuperseded ? 1 : undefined } }); }
  calculator(id) { return this._call('GET', '/cds/calculators/' + encodeURIComponent(id)); }
  /** Run only with values the clinician entered. Out-of-range values are an error, never clamped. */
  runCalculator(id, inputs) { return this._call('POST', '/cds/calculators/' + encodeURIComponent(id), { body: { inputs } }); }

  // ---- model-backed (premium tiers; count against the monthly model-call budget)
  /** `emergency: null` means "no defining emergency found in this text", not "safe". */
  emergency(note) { return this._call('POST', '/cds/emergency', { body: { note } }); }
  analyze(req) { return this._call('POST', '/cds/analyze', { body: req }); }
  noteAnalyze(note, { patient, context } = {}) { return this._call('POST', '/cds/note/analyze', { body: { note, patient, context: this._ctxBody({ context }) } }); }
  /** @param {'encounter'|'followup'|'disposition'} noteType */
  noteWrite(note, analysis, noteType = 'encounter') { return this._call('POST', '/cds/note/write', { body: { note, analysis, note_type: noteType } }); }
  chartAnalyze(req) { return this._call('POST', '/cds/chart/analyze', { body: req }); }
  chartFollowup(req) { return this._call('POST', '/cds/chart/followup', { body: req }); }
  chartDisposition(req) { return this._call('POST', '/cds/chart/disposition', { body: req }); }
  chartSummary(chart) { return this._call('POST', '/cds/chart/summary', { body: { chart } }); }
  peTriage(req) { return this._call('POST', '/cds/pe/triage', { body: typeof req === 'string' ? { note: req } : req }); }
  peChat(req) { return this._call('POST', '/cds/pe/chat', { body: req }); }
  anticoagChat(req) { return this._call('POST', '/cds/anticoag/chat', { body: req }); }

  // ---- feedback (every tier, no patient data)
  rate({ response_id, item_id, rating, comment }) { return this._call('POST', '/cds/rate', { body: { response_id, item_id, rating, comment } }); }
  /** @param {{response_id:string,item_id:string,action:'accepted'|'dismissed'|'ordered'|'referred'}} req */
  usage(req) { return this._call('POST', '/cds/usage', { body: req }); }
  feedback(req) { return this._call('POST', '/cds/feedback', { body: req }); }
}

export default Pogosh;
