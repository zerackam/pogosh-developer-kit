// Pogosh CDS API quickstart (Node 18+).   POGOSH_API_KEY=... node quickstart.mjs
// Corpus endpoints only, so it runs on every tier. Fictional patient.
import { Pogosh, PogoshError } from '../../clients/pogosh.mjs';

const pogosh = new Pogosh({
  apiKey: process.env.POGOSH_API_KEY,
  baseUrl: process.env.POGOSH_BASE_URL || 'https://api.pogosh.com',
  context: { setting: 'urgent_care', specialty: 'family medicine' },   // where your requests come from
});

try {
  // 1. Free text -> condition ids. The detailed match in /cds/evaluate is exact, so resolve words first.
  const found = await pogosh.lookup('kidney infection');
  const ids = [...new Set(Object.values(found.groups).flatMap(g => g.conditions))];
  console.log('lookup "kidney infection" ->', ids.slice(0, 5));

  // 2. Symptoms -> matched conditions with full profiles.
  const res = await pogosh.evaluate({
    symptoms: ['dysuria', 'flank pain', 'fever'],
    existing_labs: ['Urinalysis'],                  // already resulted: removed from the lab list
    demographics: { age: 34, sex: 'female' },
  });
  for (const m of res.matches) {
    console.log(`\n${m.condition}  (${m.icd10?.code ?? ''})  ${m.disposition?.setting} / ${m.disposition?.urgency}`);
    for (const lab of m.labs.filter(l => l.priority === 'high_yield').slice(0, 4))
      console.log(`  lab     ${lab.name}  LOINC ${lab.loinc}  - ${lab.rationale ?? ''}`);
    for (const img of m.imaging.slice(0, 2))
      console.log(`  imaging ${img.name}  RadLex ${img.radlex?.code ?? img.radlex}  [${img.priority}]`);
    for (const r of m.routing.slice(0, 2))
      console.log(`  consult ${(r.specialists_display || r.specialists).join(', ')}  ${r.finding === 'default' ? '' : 'if: ' + r.finding}`);
    for (const c of m.suggested_calculators || [])
      console.log(`  offer   calculator ${c.name} (${c.why})`);   // an offer, never a result
  }

  // 3. Report what the clinician did (no patient data): thumbs and accept/dismiss.
  const first = res.matches[0]?.labs[0];
  if (first) {
    await pogosh.usage({ response_id: res.response_id, item_id: first.item_id, action: 'accepted' });
    console.log('\nusage signal sent for', first.item_id);
  }
} catch (e) {
  if (e instanceof PogoshError) console.error(`Pogosh API error ${e.status}: ${e.message}`);
  else throw e;
  process.exitCode = 1;
}
