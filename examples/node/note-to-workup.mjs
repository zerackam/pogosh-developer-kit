// Premium tiers: a note in, the whole picture out, then a drafted note.
//   POGOSH_API_KEY=... node note-to-workup.mjs
// Fictional patient. With an evaluation key send synthetic or de-identified notes only.
import { Pogosh } from '../../clients/pogosh.mjs';

const pogosh = new Pogosh({ apiKey: process.env.POGOSH_API_KEY, baseUrl: process.env.POGOSH_BASE_URL || 'https://api.pogosh.com' });

const note = '58F with CKD 3b presents with 3 days of dysuria, left flank pain, fever 38.9 and rigors. ' +
  'On apixaban for AF. HR 112, BP 104/62. Left CVA tenderness. UA: pyuria, nitrite positive.';

const a = await pogosh.noteAnalyze(note, { context: { setting: 'ed' }, patient: { age: 58, sex: 'female' } });

// 1. The banner comes first. null means "no defining emergency found in this text", not "safe".
if (a.emergency) console.log(`!! ${a.emergency.tier} ${a.emergency.name}\n   ${a.emergency.action}`);

// 2. The presenting condition and its workup.
if (a.matched) {
  const p = a.primary;
  console.log(`\nChief complaint: ${a.chief_complaint}`);
  console.log(`Presenting: ${p.condition} (${p.icd10.code}) - ${p.disposition.next || p.disposition.setting}`);
  p.labs.forEach(l => console.log(`  [${l.priority}] ${l.name}  LOINC ${l.loinc}`));
  p.imaging.forEach(i => console.log(`  [${i.priority}] ${i.name}  RadLex ${i.radlex}${i.acr_guidance ? '  (' + i.acr_guidance + ')' : ''}`));
  (a.others || []).forEach(o => console.log(`Also on the chart: ${o.condition} (${o.status})`));
} else {
  console.log(a.message);
}

// 3. Procedure decisions come from encoded rules. Show verified_summary unchanged.
if (a.verified_summary) console.log('\n' + a.verified_summary);

// 4. Draft the note. A draft for a clinician to edit and sign.
const draft = await pogosh.noteWrite(note, a, 'encounter');
console.log('\n----- draft -----\n' + draft.note);
