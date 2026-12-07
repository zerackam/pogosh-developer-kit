"""Pogosh CDS API quickstart (Python 3.8+, no packages to install).

    POGOSH_API_KEY=... python quickstart.py

Corpus endpoints only, so it runs on every tier. Fictional patient.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "clients"))
from pogosh import Pogosh, PogoshError  # noqa: E402

pogosh = Pogosh(
    api_key=os.environ.get("POGOSH_API_KEY"),
    base_url=os.environ.get("POGOSH_BASE_URL", "https://api.pogosh.com"),
    context={"setting": "urgent_care", "specialty": "family medicine"},  # where your requests come from
)

try:
    # 1. Free text -> condition ids. The detailed match in /cds/evaluate is exact, so resolve words first.
    found = pogosh.lookup("kidney infection")
    ids = sorted({c for g in found["groups"].values() for c in g["conditions"]})
    print('lookup "kidney infection" ->', ids[:5])

    # 2. Symptoms -> matched conditions with full profiles.
    res = pogosh.evaluate(
        ["dysuria", "flank pain", "fever"],
        existing_labs=["Urinalysis"],  # already resulted: removed from the lab list
        demographics={"age": 34, "sex": "female"},
    )
    for m in res["matches"]:
        d = m.get("disposition", {})
        print("\n%s  (%s)  %s / %s" % (m["condition"], (m.get("icd10") or {}).get("code", ""), d.get("setting"), d.get("urgency")))
        for lab in [l for l in m["labs"] if l.get("priority") == "high_yield"][:4]:
            print("  lab     %s  LOINC %s  - %s" % (lab["name"], lab.get("loinc"), lab.get("rationale", "")))
        for img in m["imaging"][:2]:
            radlex = img.get("radlex")
            print("  imaging %s  RadLex %s  [%s]" % (img["name"], radlex.get("code") if isinstance(radlex, dict) else radlex, img.get("priority")))
        for c in m.get("suggested_calculators", []):
            print("  offer   calculator %s (%s)" % (c["name"], c["why"]))  # an offer, never a result

    # 3. A calculator, run with values the clinician entered.
    curb = pogosh.run_calculator("curb65", {"confusion": True, "rr": True, "age65": True})
    print("\n%s = %s%s -> %s" % (curb["outputs"][0]["label"], curb["outputs"][0]["value"], curb["outputs"][0].get("unit", ""), curb["interpretation"]))
except PogoshError as e:
    print("Pogosh API error %s: %s" % (e.status, e), file=sys.stderr)
    sys.exit(1)
