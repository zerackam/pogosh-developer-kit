"""Pogosh CDS API - single-file Python client (Python 3.8+, standard library only).

    from pogosh import Pogosh
    pogosh = Pogosh(api_key=os.environ["POGOSH_API_KEY"])
    profile = pogosh.condition("pyelonephritis", setting="ed", age=45, sex="male")

Rules that come with the API:
  - Server-side only. Never ship the key in browser code, a mobile app or a public repository.
  - Advisory only. Show recommendations as suggestions for a licensed clinician; never auto-order.
  - No PHI without a signed BAA. An evaluation key is for synthetic or de-identified notes.
  - Ignore fields you do not know: fields are added without a version change.

Reference: https://pogosh.com/developers  -  OpenAPI: https://pogosh.com/openapi.json
"""
import json
import urllib.error
import urllib.parse
import urllib.request

__all__ = ["Pogosh", "PogoshError"]


class PogoshError(Exception):
    """HTTP error from the API. `status` is the HTTP code, `body` the JSON error body."""

    def __init__(self, status, body):
        self.status = status
        self.body = body
        super().__init__((body or {}).get("error") or "Pogosh API returned HTTP %s" % status)


class Pogosh:
    def __init__(self, api_key=None, base_url="https://api.pogosh.com", timeout=35, context=None):
        """context: default {"setting": ..., "specialty": ...} sent with calls that accept it."""
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout  # the gateway's own limit is 30 s
        self.context = context or {}

    # ---- plumbing
    def _call(self, method, path, query=None, body=None, auth=True, retry=True):
        if auth and not self.api_key:
            raise ValueError("Pogosh: api_key is required for " + path)
        url = self.base_url + path
        if query:
            q = {k: v for k, v in query.items() if v not in (None, "")}
            if q:
                url += "?" + urllib.parse.urlencode(q)
        headers = {"Accept": "application/json", "User-Agent": "pogosh-python/1.0"}
        if auth:
            headers["Authorization"] = "Bearer " + self.api_key
        data = None
        if body is not None:
            data = json.dumps({k: v for k, v in body.items() if v is not None}).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                return json.loads(res.read().decode("utf-8") or "null")
        except urllib.error.HTTPError as e:
            if retry and e.code in (502, 503, 504):  # the guide's advice: retry once on a gateway 5xx
                return self._call(method, path, query, body, auth, retry=False)
            raw = e.read().decode("utf-8", "replace")
            try:
                parsed = json.loads(raw)
            except ValueError:
                parsed = {"error": raw[:300]}
            raise PogoshError(e.code, parsed) from None

    def _ctx_query(self, setting=None, specialty=None, age=None, sex=None):
        return {"setting": setting or self.context.get("setting"),
                "specialty": specialty or self.context.get("specialty"), "age": age, "sex": sex}

    def _ctx_body(self, context=None):
        c = dict(self.context)
        c.update(context or {})
        return {k: c[k] for k in ("setting", "specialty") if c.get(k)} or None

    # ---- service
    def health(self):
        return self._call("GET", "/cds/health", auth=False)

    def me(self):
        return self._call("GET", "/cds/me")

    # ---- corpus (no language model, every tier)
    def conditions(self):
        return self._call("GET", "/cds/conditions")

    def lookup(self, q):
        return self._call("GET", "/cds/lookup", query={"q": q})

    def evaluate(self, symptoms, existing_labs=None, demographics=None, context=None):
        return self._call("POST", "/cds/evaluate", body={
            "symptoms": symptoms, "existing_labs": existing_labs,
            "demographics": demographics, "context": self._ctx_body(context)})

    def condition(self, condition_id, **ctx):
        return self._call("GET", "/cds/condition/" + urllib.parse.quote(condition_id, safe=""),
                          query=self._ctx_query(**ctx))

    def procedures(self, category=None, q=None):
        return self._call("GET", "/cds/procedures", query={"category": category, "q": q})

    # ---- triage layer (every tier)
    def triage_search(self, q, limit=None, **ctx):
        query = self._ctx_query(**ctx)
        query.update({"q": q, "limit": limit})
        return self._call("GET", "/cds/triage", query=query)

    def triage(self, triage_id, **ctx):
        return self._call("GET", "/cds/triage/" + urllib.parse.quote(triage_id, safe=""),
                          query=self._ctx_query(**ctx))

    # ---- calculators (offered, never run automatically; every tier)
    def calculators(self, include_superseded=False):
        return self._call("GET", "/cds/calculators",
                          query={"include_superseded": 1 if include_superseded else None})

    def calculator(self, calculator_id):
        return self._call("GET", "/cds/calculators/" + urllib.parse.quote(calculator_id, safe=""))

    def run_calculator(self, calculator_id, inputs):
        """Run only with values the clinician entered. Out-of-range values are an error, never clamped."""
        return self._call("POST", "/cds/calculators/" + urllib.parse.quote(calculator_id, safe=""),
                          body={"inputs": inputs})

    # ---- model-backed (premium tiers; count against the monthly model-call budget)
    def emergency(self, note):
        """`emergency: None` means "no defining emergency found in this text", not "safe"."""
        return self._call("POST", "/cds/emergency", body={"note": note})

    def analyze(self, condition_id, analysis_type="full", **fields):
        body = {"condition_id": condition_id, "analysis_type": analysis_type}
        body.update(fields)
        return self._call("POST", "/cds/analyze", body=body)

    def note_analyze(self, note, patient=None, context=None):
        return self._call("POST", "/cds/note/analyze",
                          body={"note": note, "patient": patient, "context": self._ctx_body(context)})

    def note_write(self, note, analysis, note_type="encounter"):
        """note_type: encounter | followup | disposition"""
        return self._call("POST", "/cds/note/write",
                          body={"note": note, "analysis": analysis, "note_type": note_type})

    def chart_analyze(self, chart, clinician_input=None, note_type=None, context=None):
        return self._call("POST", "/cds/chart/analyze", body={
            "chart": chart, "clinician_input": clinician_input, "note_type": note_type,
            "context": self._ctx_body(context)})

    def chart_followup(self, chart, prior_note, interval_update=None):
        return self._call("POST", "/cds/chart/followup",
                          body={"chart": chart, "prior_note": prior_note, "interval_update": interval_update})

    def chart_disposition(self, chart, note_type, **fields):
        body = {"chart": chart, "note_type": note_type}
        body.update(fields)
        return self._call("POST", "/cds/chart/disposition", body=body)

    def chart_summary(self, chart):
        return self._call("POST", "/cds/chart/summary", body={"chart": chart})

    def pe_triage(self, note=None, inputs=None):
        return self._call("POST", "/cds/pe/triage", body={"note": note, "inputs": inputs})

    def pe_chat(self, messages, note=None, form=None):
        return self._call("POST", "/cds/pe/chat", body={"messages": messages, "note": note, "form": form})

    def anticoag_chat(self, messages, chart=None):
        return self._call("POST", "/cds/anticoag/chat", body={"messages": messages, "chart": chart})

    # ---- feedback (every tier, no patient data)
    def rate(self, response_id, item_id=None, rating=None, comment=None):
        body = {"response_id": response_id, "item_id": item_id, "comment": comment}
        if rating is not None:
            body["rating"] = rating
        return self._call("POST", "/cds/rate", body=body)

    def usage(self, response_id, item_id, action):
        """action: accepted | dismissed | ordered | referred"""
        return self._call("POST", "/cds/usage",
                          body={"response_id": response_id, "item_id": item_id, "action": action})

    def feedback(self, condition_id, text, type="other", condition=None, source=None):
        return self._call("POST", "/cds/feedback", body={
            "condition_id": condition_id, "condition": condition, "type": type, "text": text, "source": source})
