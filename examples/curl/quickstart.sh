#!/usr/bin/env bash
# Pogosh CDS API quickstart with curl.
#   export POGOSH_API_KEY=...        (evaluation keys: synthetic or de-identified notes only)
#   bash quickstart.sh
set -euo pipefail
BASE="${POGOSH_BASE_URL:-https://api.pogosh.com}"
AUTH="Authorization: Bearer ${POGOSH_API_KEY:?Set POGOSH_API_KEY first}"

echo "# 1. Health (no key needed)"
curl -s "$BASE/cds/health" | head -c 300; echo; echo

echo "# 2. Map a word to condition ids"
curl -s -H "$AUTH" "$BASE/cds/lookup?q=pyelonephritis" | head -c 400; echo; echo

echo "# 3. One condition's profile, adjusted to an emergency department request for a 45-year-old man"
curl -s -H "$AUTH" "$BASE/cds/condition/pyelonephritis?setting=ed&age=45&sex=male" | head -c 900; echo; echo

echo "# 4. Symptoms in, matched conditions out (labs with LOINC, imaging with RadLex, routing, escalation)"
curl -s -H "$AUTH" -H "Content-Type: application/json" "$BASE/cds/evaluate" -d '{
  "symptoms": ["dysuria", "flank pain", "fever"],
  "existing_labs": ["Urinalysis"],
  "demographics": { "age": 34, "sex": "female" },
  "context": { "setting": "urgent_care", "specialty": "family medicine" }
}' | head -c 900; echo; echo

echo "# 5. Run a calculator with values the clinician entered"
curl -s -H "$AUTH" -H "Content-Type: application/json" "$BASE/cds/calculators/curb65" \
  -d '{ "inputs": { "confusion": true, "rr": true, "age65": true } }'; echo; echo

echo "# 6. Premium tiers: emergency safety check on a note (a fictional patient)"
curl -s -H "$AUTH" -H "Content-Type: application/json" "$BASE/cds/emergency" -d '{
  "note": "34M motorcycle crash, right knee dislocated and reduced on scene; foot now cool and pale, DP pulse faint, ABI 0.7."
}'; echo
