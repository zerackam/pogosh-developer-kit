/**
 * Medplum Bot: when a Condition is created or updated, ask Pogosh for that condition's
 * workup and routing profile and attach it to the chart as a draft Communication for the
 * care team. A reference example; adapt the output to your own workflow.
 *
 * Setup
 *   1. Project Admin -> Secrets -> add POGOSH_API_KEY (your Pogosh key).
 *      Optional secrets: POGOSH_SETTING (for example primary_care), POGOSH_BASE_URL.
 *   2. Create a Bot with this code, Save, Deploy.
 *   3. Create a Subscription with criteria "Condition" whose channel endpoint is "Bot/<bot id>".
 *
 * What is sent to Pogosh: the Pogosh condition id (found by exact ICD-10 match), the
 * patient's age in years, sex, and the setting. No name, birth date or record number.
 * Advisory only: the note is a draft suggestion for a licensed clinician, never an order.
 * PHI requires a signed BAA with Pogosh; with an evaluation key use synthetic patients only.
 */
import { BotEvent, MedplumClient } from '@medplum/core';
import { Communication, Condition, Patient } from '@medplum/fhirtypes';

const ICD10 = ['http://hl7.org/fhir/sid/icd-10-cm', 'http://hl7.org/fhir/sid/icd-10'];

function ageInYears(birthDate?: string): number | undefined {
  if (!birthDate) return undefined;
  const b = new Date(birthDate), now = new Date();
  let age = now.getUTCFullYear() - b.getUTCFullYear();
  if (now.getUTCMonth() < b.getUTCMonth() || (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())) age--;
  return age >= 0 && age < 130 ? age : undefined;
}

export async function handler(medplum: MedplumClient, event: BotEvent<Condition>): Promise<Communication | undefined> {
  const condition = event.input;
  const apiKey = event.secrets['POGOSH_API_KEY']?.valueString;
  if (!apiKey) throw new Error('Add the POGOSH_API_KEY secret in Project Admin -> Secrets.');
  const base = (event.secrets['POGOSH_BASE_URL']?.valueString || 'https://api.pogosh.com').replace(/\/+$/, '');
  const setting = event.secrets['POGOSH_SETTING']?.valueString;
  const headers = { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' };

  if (condition.clinicalStatus?.coding?.[0]?.code && condition.clinicalStatus.coding[0].code !== 'active') return undefined;
  const code = condition.code?.coding?.find((c) => c.system && ICD10.includes(c.system))?.code?.toUpperCase();
  if (!code || !condition.subject?.reference) return undefined;

  // Exact ICD-10 match against the Pogosh catalog. No match, no note. (Cache the catalog in production.)
  const catalog = await (await fetch(base + '/cds/conditions', { headers })).json();
  const match = (catalog.conditions || []).find((c: { id: string; icd10?: string }) => (c.icd10 || '').toUpperCase() === code);
  if (!match) return undefined;

  const patient = await medplum.readReference(condition.subject as { reference: string }) as Patient;
  const q = new URLSearchParams();
  const age = ageInYears(patient.birthDate);
  if (age !== undefined) q.set('age', String(age));
  if (patient.gender === 'female' || patient.gender === 'male') q.set('sex', patient.gender);
  if (setting) q.set('setting', setting);

  const res = await fetch(`${base}/cds/condition/${encodeURIComponent(match.id)}?${q}`, { headers });
  if (!res.ok) throw new Error('Pogosh API returned ' + res.status);
  const p = await res.json();

  const hi = (rows: { priority?: string }[]) => (rows || []).filter((r) => r.priority === 'high_yield');
  const lines = [
    `Pogosh CDS - advisory. Workup and routing reference for ${p.display_name || p.condition}.`,
    'High-yield labs: ' + (hi(p.labs).map((l: any) => `${l.name} (LOINC ${l.loinc})`).join('; ') || 'none listed'),
    'High-yield imaging: ' + (hi(p.imaging).map((i: any) => i.name).join('; ') || 'none listed'),
    ...(p.routing || []).filter((r: any) => r.finding && r.finding !== 'default')
      .map((r: any) => `Consult ${(r.specialists_display || r.specialists).join(', ')} if: ${r.finding}`),
    ...(p.escalation || []).map((e: any) => `Escalate if: ${e.if}`),
    'Suggestions only. Urgency describes a new or changed presentation. The treating clinician decides.',
  ];

  return medplum.createResource<Communication>({
    resourceType: 'Communication',
    status: 'preparation',                       // a draft for the care team, not a completed message
    subject: condition.subject,
    about: [{ reference: `Condition/${condition.id}` }],
    category: [{ text: 'Clinical decision support' }],
    payload: [{ contentString: lines.join('\n') }],
    note: [{ text: `Pogosh response_id ${p.response_id}` }],   // send ratings to POST /cds/rate with this id
  });
}
