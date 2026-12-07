# Pogosh CDS Hooks adapter

A small reference service that exposes Pogosh as a [CDS Hooks 2.0](https://cds-hooks.hl7.org/) service.
An EHR that speaks CDS Hooks can then show Pogosh cards without a custom integration.

| Route | What it does |
|---|---|
| `GET /cds-services` | Discovery: one service, `pogosh-patient-view`, on the `patient-view` hook |
| `POST /cds-services/pogosh-patient-view` | For each active problem that Pogosh has a profile for (exact ICD-10 match), one `info` card: high-yield labs with LOINC, high-yield imaging, when to consult which specialist, escalation triggers, calculators to offer |
| `POST /cds-services/pogosh-patient-view/feedback` | `accepted` becomes a thumbs-up and `overridden` a thumbs-down on that Pogosh response, with the clinician's override comment |

## Run it

Node 20 or later, no packages to install.

```bash
POGOSH_API_KEY=your-key node server.mjs
# Pogosh CDS Hooks adapter on http://localhost:8787/cds-services
```

Point the public CDS Hooks sandbox (https://sandbox.cds-hooks.org) or your EHR's CDS Hooks settings at
`http://localhost:8787/cds-services`.

| Variable | Default | Meaning |
|---|---|---|
| `POGOSH_API_KEY` | (required) | Stays in this process. The EHR never sees it. |
| `POGOSH_SETTING` | none | `ed`, `urgent_care`, `primary_care`, `inpatient`, `specialty_clinic` or `telehealth`. Routing is adjusted so the requester is not sent back to itself. |
| `POGOSH_SPECIALTY` | none | The requesting specialty, free text |
| `MAX_CARDS` | 3 | Cards per request |
| `ALLOW_ORIGIN` | `*` | CORS origin. Restrict it outside a sandbox. |
| `PORT` | 8787 | |

## What leaves your network

For each card, one request to `api.pogosh.com` with the Pogosh condition id, the patient's age in years,
the patient's sex, and the setting. No name, birth date, record number or FHIR id is sent; the test suite
checks that.

## Design choices

- **Silence over noise.** A problem is matched only on an exact ICD-10 code. No match, no card.
- **`info` cards only.** The problem list is not what the patient is here for today, so nothing here is
  shown as `warning` or `critical`. Urgency in Pogosh describes a new or changed presentation.
- **High-yield only.** Ancillary studies are conditional and are left out of the card.
- **No suggestions with actions.** The adapter never drafts an order. The clinician decides.

## Before production

- Verify the EHR's JWT on every request ("Trusting CDS Clients" in the specification). This reference does not.
- Fall back to `fhirServer` with `fhirAuthorization` when prefetch is missing (this reference returns `412`).
- Restrict `ALLOW_ORIGIN`, run behind TLS, and sign a BAA with Pogosh before real patients.

## Test

```bash
node test.mjs                        # offline, with a fake Pogosh API
POGOSH_API_KEY=your-key node test.mjs  # adds one live request with a fictional patient
```
