/** Cashless claims from both sides: the hospital, the family and the insurance company in the sample. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, HOUR, MIN } from '../src/core/kernel';
import { hospital, PHONE, refused } from './hospital';

const PHOTO = { mime: 'image/jpeg', data: '/9j/4AAQSkZJRg==' };
type H = Awaited<ReturnType<typeof hospital>>;
/** Admits a new patient of a company, with the family on their own phone. */
async function admitted(h: H, company: string, phone: string, x: object = {}) {
  const desk = h.as('desk'), firm = await h.one('insurers', { name: company }), p = await desk('patient.create', { name: 'Test Person', phone, dob: '1975-05-05', sex: 'male', allergies: [] });
  const v = await desk('visit.admit', { patientId: p.id, bedId: await h.bed('general'), doctorId: await h.doctor('Dr Arjun Rao'), reason: 'Chest infection', policy: { insurerId: firm.id, insurer: firm.name, number: 'T-1', sumLeft: 300000_00, roomCap: null, proportionate: false, copay: 0, ...x } });
  return { p, v, id: (await h.one('claims', { visit_id: v.id })).id as string, claim: () => h.one('claims', { visit_id: v.id }) };
}
/** Everything between the first approval and the final request. */
async function closed(h: H, visitId: string, id: string) {
  await h.as('billing')('charge.add', { visitId, code: 'nursing_day', qty: 10 });
  await h.as('arjun')('visit.fit', { visitId, advice: 'Rest at home' }); await h.as('nurse')('visit.handover', { visitId }); await h.as('pharmacy')('returns.accept', { visitId }); await h.as('billing')('bill.close', { visitId });
  const c = await h.one('claims', { id }); if (c.stage === 'final_to_send') await h.as('insurance')('claim.send', { id, amount: (await h.due(visitId)).expected });
}
const STAR = 'Star Health and Allied Insurance', HDFC = 'HDFC ERGO General Insurance', HAND = 'New India Assurance';
const says = async (h: H, who: string, words: RegExp) => assert.ok((await h.as(who)('notices.list')).list.some((n: any) => words.test(n.title)), `${who} is told: ${words}`);

test('1. A connected company: the claim, a question, both approvals and the money, with nobody typing the answers in', async () => {
  const h = await hospital('2026-12-28T10:00:00'), ins = h.as('insurance'), co = h.as('insurer'), a = await admitted(h, STAR, '9876500001');
  await h.as('9876500001')('docs.add', { patientId: a.p.id, kind: 'id_proof', ...PHOTO });
  assert.ok(!(await co('insurer.claims')).claims.some((c: any) => c.id === a.id), 'the company sees nothing before the hospital sends it');
  await ins('claim.send', { id: a.id, amount: 40000_00 }); await says(h, 'insurer', /new claim/i);
  const seen = (await co('insurer.claims')).claims.find((c: any) => c.id === a.id); assert.equal(seen.asked, 40000_00); assert.equal(seen.docs.length, 1);
  assert.equal((await co('insurer.paper', { claimId: a.id, id: seen.docs[0].id })).data, PHOTO.data);
  await co('insurer.ask', { id: a.id, text: 'Since when does he have a cough?' }); await says(h, 'insurance', /asks a question/i);
  await refused(co('insurer.approve', { id: a.id, amount: 40000_00 }), /reply/); await ins('claim.reply', { id: a.id, text: 'Five days' }); await says(h, 'insurer', /has replied/i);
  await refused(co('insurer.approve', { id: a.id, amount: 30000_00 }), /why the amount is lower/); await co('insurer.approve', { id: a.id, amount: 30000_00, note: 'Enough for three days' }); assert.equal((await a.claim()).pre_ok, 30000_00);
  await closed(h, a.v.id, a.id); const asked = (await a.claim()).final_asked; await co('insurer.approve', { id: a.id, amount: asked });
  const bill = await h.due(a.v.id); assert.equal(bill.insurer, asked); assert.equal(bill.insurer + bill.you, bill.total);
  const other = (await co('insurer.claims')).claims.filter((c: any) => c.stage === 'final_ok').map((c: any) => c.id); assert.ok(other.length > 1, 'more than one claim is waiting for money');
  const paid = await co('insurer.pay', { ids: other, tds: 10 }), c = await a.claim();
  assert.equal(c.stage, 'settled'); assert.equal(c.received + c.tds, c.final_ok); assert.equal(c.short_state, null); assert.ok(c.log.at(-1).note.startsWith(paid.reference), 'one reference for the whole transfer'); await says(h, 'billing', /paid the hospital/i);
  await refused(co('insurer.pay', { ids: [a.id], tds: 10 }), /no final approval/);
});

test('2. Who may do what: every kind of login against every insurance step', async () => {
  const h = await hospital('2026-12-28T10:00:00'), a = await admitted(h, STAR, '9876500002'), id = a.id; await h.as('insurance')('claim.send', { id, amount: 40000_00 });
  const desk: [string, object][] = [['claims.list', {}], ['claim.send', { id, amount: 1 }], ['claim.query', { id, text: 'x' }], ['claim.reply', { id, text: 'x' }], ['claim.approve', { id, amount: 1, reference: 'x' }], ['claim.reject', { id, reason: 'x' }], ['claim.more', { id, amount: 1, reason: 'x' }], ['claim.ask', { id, text: 'x', kinds: [] }], ['claim.settle', { id, reference: 'x' }], ['claim.remind', { id }], ['claim.short', { id, end: 'left', note: 'x' }]];
  const firm: [string, object][] = [['insurer.claims', {}], ['insurer.paper', { claimId: id, id }], ['insurer.ask', { id, text: 'x' }], ['insurer.approve', { id, amount: 1, note: 'x' }], ['insurer.reject', { id, reason: 'x' }], ['insurer.pay', { ids: [id], tds: 0 }], ['insurer.rest', { id }]];
  for (const who of Object.keys(PHONE)) {
    if (who !== 'insurance') for (const [name, input] of desk) await refused(h.as(who)(name, input), 'forbidden');
    if (!who.startsWith('insurer')) for (const [name, input] of firm) await refused(h.as(who)(name, input), 'forbidden');
  }
  // The other company cannot see or touch a claim that is not its own, and a company sees nothing else of the hospital.
  for (const [name, input] of firm.slice(1)) await refused(h.as('insurer2')(name, input), 'not_found');
  for (const [name, input] of [['patients.search', { q: 'a' }], ['bill', { visitId: a.v.id }], ['home', { patientId: a.p.id }], ['care', { patientId: a.p.id }], ['staff.list', {}], ['pay.month', { month: '2026-12' }], ['board.overview', {}]] as const) await refused(h.as('insurer')(name, input));
  assert.equal((await a.claim()).stage, 'pre_sent', 'nothing above changed the claim');
});

test('3. The company says no: the family sees why, pays, and can still ask for the money back', async () => {
  const h = await hospital('2026-12-28T10:00:00'), a = await admitted(h, HDFC, '9876500003'), family = h.as('9876500003'); await family('me');
  await h.as('insurance')('claim.send', { id: a.id, amount: 20000_00 }); await h.as('insurer2')('insurer.reject', { id: a.id, reason: 'The policy is less than 30 days old' });
  const b = await family('bill', { visitId: a.v.id }); assert.equal(b.bill.insurerStatus, 'rejected'); assert.equal(b.bill.insurer, 0); assert.match(b.claim.log.at(-1).note, /30 days/); await says(h, '9876500003', /insurer has answered/i); await says(h, 'insurance', /insurer has answered/i);
  await closed(h, a.v.id, a.id); const due = (await h.due(a.v.id)).due; await h.pay('9876500003', a.v.id, due); await h.goHome(a.v.id);
  for (const kind of ['bill', 'doctor']) assert.ok((await family('paper.page', { visitId: a.v.id, kind })).html.length > 500, `the ${kind} paper is there for the claim`);
});

test('4. Treatment costs more than was approved: the hospital asks for more before the bill is closed', async () => {
  const h = await hospital('2026-12-28T10:00:00'), ins = h.as('insurance'), co = h.as('insurer2'), a = await admitted(h, HDFC, '9876500004');
  await refused(ins('claim.more', { id: a.id, amount: 60000_00, reason: 'Two more days' }), /after the first approval/);
  await ins('claim.send', { id: a.id, amount: 30000_00 }); await co('insurer.approve', { id: a.id, amount: 30000_00 });
  await refused(ins('claim.more', { id: a.id, amount: 30000_00, reason: 'Two more days' }), /more than the approved/);
  await ins('claim.more', { id: a.id, amount: 60000_00, reason: 'Two more days in intensive care' }); await refused(co('insurer.approve', { id: a.id, amount: 20000_00, note: 'Less' }), /already approved/);
  await co('insurer.reject', { id: a.id, reason: 'Send this with the final bill' }); let c = await a.claim(); assert.deepEqual([c.stage, c.pre_ok], ['pre_ok', 30000_00], 'the first approval still stands');
  await ins('claim.more', { id: a.id, amount: 55000_00, reason: 'The scan report is added' }); await co('insurer.approve', { id: a.id, amount: 55000_00 }); c = await a.claim(); assert.equal(c.pre_ok, 55000_00);
});

test('5. The company pays less than it approved: the rest stays open until it is paid or given up', async () => {
  const h = await hospital('2026-12-28T10:00:00'), ins = h.as('insurance'), co = h.as('insurer'), a = await admitted(h, STAR, '9876500005');
  await ins('claim.send', { id: a.id, amount: 30000_00 }); await co('insurer.approve', { id: a.id, amount: 30000_00 }); await closed(h, a.v.id, a.id); const asked = (await a.claim()).final_asked; await co('insurer.approve', { id: a.id, amount: asked });
  const before = (await h.due(a.v.id)).due;
  await refused(co('insurer.pay', { ids: [a.id], tds: 10, less: { amount: asked + 1, note: 'x' } }), /more than the approved/);
  await co('insurer.pay', { ids: [a.id], tds: 10, less: { amount: asked - 2000_00, note: 'Nursing charge above the agreed rate' } });
  let c = await a.claim(); assert.equal(c.short, 2000_00); assert.equal(c.short_state, 'open'); assert.equal((await h.due(a.v.id)).due, before, 'the family is not asked for what the company held back');
  assert.ok((await ins('claims.list')).money.find((m: any) => m.insurer === STAR).amount >= 2000_00);
  await ins('claim.remind', { id: a.id }); await refused(ins('claim.remind', { id: a.id }), /today/); await says(h, 'insurer', /waiting for this money/i);
  await co('insurer.rest', { id: a.id }); c = await a.claim(); assert.deepEqual([c.short_state, c.received + c.tds], ['paid', c.final_ok]); await refused(ins('claim.short', { id: a.id, end: 'left', note: 'x' }), /Nothing is missing/);
});

test('6. A company by hand: tax at source, a short payment given up, and money that is weeks late', async () => {
  const h = await hospital('2026-12-01T10:00:00'), ins = h.as('insurance'), a = await admitted(h, HAND, '9876500006');
  await ins('claim.send', { id: a.id, amount: 30000_00 }); await ins('claim.approve', { id: a.id, amount: 30000_00, reference: 'PA-1' }); await closed(h, a.v.id, a.id); const asked = (await a.claim()).final_asked; await ins('claim.approve', { id: a.id, amount: asked, reference: 'FA-1' });
  h.later(40 * DAY); const row = (await ins('claims.list')).money.find((m: any) => m.insurer === HAND); assert.ok(row.days >= 40); assert.ok(row.ages[2] >= asked, 'it is in the 31 to 60 days column'); await ins('claim.remind', { id: a.id });
  const tds = asked / 10; await refused(ins('claim.settle', { id: a.id, reference: 'UTR-1', received: asked - tds - 500_00, tds }), /why the insurer paid less/);
  await ins('claim.settle', { id: a.id, reference: 'UTR-1', received: asked - tds - 500_00, tds, note: 'Gloves' }); await ins('claim.short', { id: a.id, end: 'left', note: 'Too small to argue' });
  const c = await a.claim(); assert.deepEqual([c.short_state, c.received, c.tds], ['left', asked - tds - 500_00, tds]); assert.equal((await ins('claims.list')).money.find((m: any) => m.insurer === HAND)?.ages[2] ?? 0, row.ages[2] - asked);
});

test('7. The final answer is late: the clock shows it and the wait adds nothing to the bill', async () => {
  const h = await hospital('2026-12-28T10:00:00'), a = await admitted(h, STAR, '9876500007'); await h.as('insurance')('claim.send', { id: a.id, amount: 30000_00 }); await h.as('insurer')('insurer.approve', { id: a.id, amount: 30000_00 }); await closed(h, a.v.id, a.id);
  const c = await a.claim(), total = (await h.due(a.v.id)).total; assert.equal(c.clock_min, 180); h.later(30 * HOUR); assert.equal((await h.due(a.v.id)).total, total, 'no extra room day while waiting');
});

test('8. A real hospital has no claims desk of a company in it', async () => {
  const { actions } = await import('../src/core'), { dispatch } = await import('../src/core/kernel'), { MemoryDatabase } = await import('../src/core/store'), { seed } = await import('../src/core/seed');
  const db = new MemoryDatabase(), now = Date.parse('2026-12-28T10:00:00+05:30'); await db.tx(s => seed(s, now)); const u = (await db.tx(s => s.find('users', { role: 'insurer' })))[0]!;
  const base = { hospital: '', now: () => now + MIN, sendCode: async () => {}, payments: null }, { token } = await dispatch(db, { ...base, demo: true }, actions, 'demo.enter', { userId: u.id }, null) as any;
  await refused(dispatch(db, { ...base, demo: false }, actions, 'insurer.claims', {}, token), 'not_found');
});
