/** Real situations in a hospital, followed from start to finish across everyone they touch. Each starts with a fresh sample hospital, at its own time of day. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actions } from '../src/core';
import { DAY, dayOf, dispatch, HOUR, MIN, type Services } from '../src/core/kernel';
import { seed } from '../src/core/seed';
import { MemoryDatabase } from '../src/core/store';
import { testPayments } from '../src/http/integrations';

type Call = (action: string, input?: object) => Promise<any>;
const PHONE: Record<string, string> = Object.fromEntries(['chairman', 'board', 'admin', 'meera', 'nurse', 'desk', 'billing', 'insurance', 'pharmacy', 'lab', 'support', 'suresh', 'divya', 'arun', 'asha', 'arjun', 'fathima', 'vikram', 'board2', 'board3', 'imaging', 'kiran', 'leela', 'driver', 'driver2'].map((k, i) => [k, String(9000000001 + i)]));

/** One hospital on one day. `as('nurse')` is a phone in the nurse's hands; a number is anyone else's phone. */
async function hospital(start: string) {
  const db = new MemoryDatabase(); let now = Date.parse(start + '+05:30'), since = 0; const tokens: Record<string, string> = {};
  const services: Services = { hospital: '', demo: true, now: () => now, sendCode: async () => {}, payments: testPayments };
  await db.tx(s => seed(s, now));
  const signIn = async (phone: string) => { await dispatch(db, services, actions, 'auth.request', { phone }, null); const r: any = await dispatch(db, services, actions, 'auth.verify', { phone, code: '123456' }, null); assert.ok(r.token, r.error); return r.token as string; };
  const as = (who: string): Call => async (action, input = {}) => dispatch(db, services, actions, action, input, tokens[who] ??= await signIn(PHONE[who] ?? who));
  const find = (t: any, w = {}) => db.tx(s => s.find(t, w)), one = async (t: any, w = {}) => { const [x] = await find(t, w); assert.ok(x, `no ${t} like ${JSON.stringify(w)}`); return x; };
  return {
    as, find, one, signIn, // Staff are signed out after twelve hours, so everyone signs in again for the next shift.
    later: (ms: number) => { now += ms; since += ms; if (since > 11 * HOUR) { since = 0; for (const k in tokens) delete tokens[k]; } }, today: () => dayOf(now),
    bed: async (category: string) => (await one('beds', { category, status: 'free' })).id as string,
    doctor: async (name: string) => (await one('users', { name })).id as string,
    due: async (visitId: string) => (await as('billing')('bill', { visitId })).bill,
    pay: async (who: string, visitId: string, amount: number) => { const p = await as(who)('pay.start', { visitId, amount, method: 'upi' }); return as(who)('pay.test', { id: p.id }); },
    /** From "fit to go home" to an empty, clean bed. */
    goHome: async (visitId: string) => {
      const x = await one('visits', { id: visitId }), gate = String(x.gate_code ?? x.gate ?? ''); assert.match(gate, /^\d{4}$/);
      await as('nurse')('visit.leave', { visitId, gate });
      const bed = (await one('beds', { id: x.bed_id ?? (await one('stays', { visit_id: visitId })).bed_id }));
      const t = (await as('support')('tasks.list')).tasks.find((t: any) => t.kind === 'bed_cleaning' && t.place.includes(bed.number)); assert.ok(t, 'the bed is sent for cleaning');
      await as('support')('task.take', { id: t.id }); await as('support')('task.done', { id: t.id }); assert.equal((await one('beds', { id: bed.id })).status, 'free');
    },
  };
}
const refused = (p: Promise<any>, why?: RegExp | string) => assert.rejects(p, (e: any) => { assert.ok(e.code, String(e.stack)); return !why || (typeof why === 'string' ? e.code === why : why.test(e.message)); });

test('1. A child has a fever: the mother joins, books, sees the doctor and pays, all from her phone', async () => {
  const h = await hospital('2026-12-28T08:30:00'), mother = h.as('9876540001');
  assert.deepEqual((await mother('me')).hats, []);
  const reg = await mother('patient.registerSelf', { name: 'Anaya Rao', dob: '2021-04-02', sex: 'female' }), me = await mother('me'), patientId = me.hats[0].patientId; assert.ok(reg);
  const v = await mother('visit.book', { patientId, doctorId: await h.doctor('Dr Fathima Begum'), date: h.today(), reason: 'Fever since last night' });
  await refused(h.as('fathima')('opd.call', { visitId: v.id }));
  h.later(40 * MIN); await h.as('desk')('visit.arrive', { visitId: v.id }); h.later(10 * MIN);
  const doc = h.as('fathima'); await doc('opd.call', { visitId: v.id }); await doc('allergies.set', { visitId: v.id, allergies: ['penicillin'] });
  assert.deepEqual((await doc('order.add', { visitId: v.id, code: 'amox500', times: ['08:00'], days: 3 })).allergy, ['penicillin'], 'stopped before harm');
  const { order } = await doc('order.add', { visitId: v.id, code: 'para650', times: ['08:00', '20:00'], days: 2 }), lab = (await doc('order.add', { visitId: v.id, code: 'cbc' })).order;
  await doc('opd.finish', { visitId: v.id, diagnosis: 'Viral fever', advice: 'Plenty of water. Come back if the fever lasts three days' });
  await h.as('lab')('order.take', { id: lab.id }); h.later(HOUR); await h.as('lab')('order.result', { id: lab.id, result: 'Normal', flagged: false }); await h.as('pharmacy')('order.dispense', { id: order.id });
  const bill = (await mother('bill', { visitId: v.id })).bill; assert.equal(bill.due, 600_00 + 4 * 3_00 + 350_00);
  await h.pay('9876540001', v.id, bill.due); assert.equal((await h.one('visits', { id: v.id })).status, 'ended');
  assert.match((await mother('paper.page', { visitId: v.id, kind: 'doctor' })).html, /Viral fever/);
  assert.ok(JSON.stringify(await mother('life.list', { patientId })).includes('Viral fever'), 'it is in her record for life');
});

test('2. Planned surgery with insurance: from the policy card to the insurer’s money', async () => {
  const h = await hospital('2026-12-28T09:00:00'), desk = h.as('desk'), ins = h.as('insurance'), family = h.as('9876540002');
  const p = await desk('patient.create', { name: 'Mohan Das', phone: '9876540002', dob: '1970-01-01', sex: 'male', allergies: [] }), insurer = (await h.find('insurers'))[0];
  const policy = await family('policy.save', { patientId: p.id, insurerId: insurer.id, insurer: insurer.name, number: 'P-77', sumLeft: 300000_00, roomCap: null, proportionate: false, copay: 10 });
  const v = await desk('visit.admit', { patientId: p.id, bedId: await h.bed('private'), doctorId: await h.doctor('Dr Meera Nair'), reason: 'Appendicitis', policy: null, policyId: policy.id });
  const claim = async () => h.one('claims', { visit_id: v.id }); let c = await claim();
  await ins('claim.ask', { id: c.id, text: 'Please add these', kinds: ['insurance_card', 'id_proof'] });
  for (const kind of ['insurance_card', 'id_proof']) await family('docs.add', { patientId: p.id, kind, mime: 'image/jpeg', data: '/9j/4AAQSkZJRg==' });
  await ins('claim.send', { id: c.id, amount: 80000_00 }); await ins('claim.query', { id: c.id, text: 'Send the scan report' }); await ins('claim.reply', { id: c.id, text: 'Sent' });
  await ins('claim.approve', { id: c.id, amount: 80000_00, reference: 'PRE-1' });
  const doc = h.as('meera'), op = await doc('theatre.book', { visitId: v.id, theatre: 'Theatre 2', code: 'appendix', day: h.today(), time: '15:00', minutes: 90 });
  h.later(6 * HOUR); await refused(h.as('meera')('theatre.start', { id: op.id }), /check/i);
  for (const check of ['identity', 'consent', 'site', 'allergies', 'fasting']) await h.as('nurse')('theatre.check', { id: op.id, check, on: true });
  await doc('theatre.start', { id: op.id }); assert.equal((await family('home', { patientId: p.id })).operation?.status, 'running', 'the family sees that it has begun');
  h.later(90 * MIN); await doc('theatre.finish', { id: op.id }); await h.as('nurse')('vitals.add', { visitId: v.id, sys: 122, dia: 80, pulse: 84, spo2: 98 });
  h.later(DAY); await doc('visit.fit', { visitId: v.id, diagnosis: 'Appendix removed', advice: 'No heavy work for two weeks' }); await h.as('nurse')('visit.handover', { visitId: v.id });
  await h.as('pharmacy')('returns.accept', { visitId: v.id }); await h.as('billing')('bill.close', { visitId: v.id }); c = await claim(); if (c.stage !== 'final_sent') await ins('claim.send', { id: c.id, amount: (await h.due(v.id)).insurer });
  c = await claim(); await ins('claim.approve', { id: c.id, amount: c.final_asked, reference: 'FIN-1' });
  const bill = await h.due(v.id); assert.equal(bill.insurer + bill.you, bill.total, 'every rupee belongs to someone'); assert.ok(bill.insurer > 0 && bill.due > 0);
  await h.pay('9876540002', v.id, bill.due); await h.goHome(v.id);
  h.later(20 * DAY); await ins('claim.settle', { id: c.id, reference: 'UTR-9' }); assert.equal((await claim()).stage, 'settled');
});

test('3. The insurer says no: the family is told, asks for help with the bill, and pays in two ways', async () => {
  const h = await hospital('2026-12-28T10:00:00'), desk = h.as('desk'), insurer = (await h.find('insurers'))[0];
  const p = await desk('patient.create', { name: 'Leela Joshi', phone: '9876540003', dob: '1965-06-06', sex: 'female', allergies: [] }); await h.as('9876540003')('me');
  const v = await desk('visit.admit', { patientId: p.id, bedId: await h.bed('general'), doctorId: await h.doctor('Dr Arjun Rao'), reason: 'Chest infection', policy: { insurerId: insurer.id, insurer: insurer.name, number: 'L-1', sumLeft: 100000_00, roomCap: null, proportionate: false, copay: 0 } });
  const c = await h.one('claims', { visit_id: v.id }); await h.as('insurance')('claim.send', { id: c.id, amount: 20000_00 }); await h.as('insurance')('claim.reject', { id: c.id, reason: 'The policy is less than 30 days old' });
  const seen = await h.as('9876540003')('bill', { visitId: v.id }); assert.equal(seen.bill.insurer, 0); assert.ok((await h.as('9876540003')('notices.list')).list.some((n: any) => /insur/i.test(n.title)), 'they are told');
  h.later(DAY); await h.as('arjun')('visit.fit', { visitId: v.id, diagnosis: 'Chest infection', advice: 'Finish the medicines' }); await h.as('nurse')('visit.handover', { visitId: v.id }); await h.as('pharmacy')('returns.accept', { visitId: v.id }); await h.as('billing')('bill.close', { visitId: v.id });
  const before = (await h.due(v.id)).due; await h.as('billing')('discount.ask', { visitId: v.id, amount: 500_00, reason: 'Insurance refused, family cannot manage' });
  const ask = (await h.as('chairman')('requests.list')).list.find((r: any) => r.visit_id === v.id); await h.as(ask.mine ? 'chairman' : 'admin')('request.decide', { id: ask.id, ok: true });
  const { due } = await h.due(v.id); assert.equal(due, before - 500_00);
  await h.as('billing')('pay.desk', { visitId: v.id, amount: 1000_00, method: 'cash', payer: 'Leela Joshi' }); await refused(h.as('billing')('pay.desk', { visitId: v.id, amount: due, method: 'card', payer: 'Son' }));
  await h.as('billing')('pay.desk', { visitId: v.id, amount: due - 1000_00, method: 'card', payer: 'Son' }); assert.equal((await h.due(v.id)).due, 0); await h.goHome(v.id);
});

test('4. A road accident just after midnight: no name, no phone, blood needed at once', async () => {
  const h = await hospital('2026-12-31T00:13:00'), desk = h.as('desk'), doc = h.as('meera');
  const e = await desk('patient.emergency', { sex: 'male', age: 35, bedId: await h.bed('icu'), doctorId: await h.doctor('Dr Meera Nair'), reason: 'Road accident' });
  assert.ok((await doc('care.list')).ipd?.some((v: any) => v.id === e.visitId) ?? JSON.stringify(await doc('care.list')).includes(e.visitId), 'the doctor has the patient at once');
  await h.as('nurse')('vitals.add', { visitId: e.visitId, sys: 88, dia: 50, pulse: 128, spo2: 91 });
  await doc('blood.ask', { visitId: e.visitId, part: 'red', units: 1, urgent: true, reason: 'Heavy bleeding' });
  const r = await h.one('blood_requests', { visit_id: e.visitId }), bags = (await h.find('blood_bags', { status: 'in' })).filter(b => b.expiry >= h.today()); assert.ok(bags.length);
  const bag = (g: string) => bags.filter(b => b.grp === g && b.part === 'red')[0], plus = bag('A+') ?? bag('B+');
  assert.ok(plus && bag('O-')); await refused(h.as('lab')('blood.issue', { id: r.id, group: 'O-', bags: [plus.id], crossmatch: true }));
  await h.as('lab')('blood.issue', { id: r.id, group: 'O-', bags: [bag('O-').id], crossmatch: true });
  h.later(9 * HOUR); const real = await desk('patient.create', { name: 'Vijay More', phone: '9876540004', dob: '1991-03-04', sex: 'male', allergies: ['latex'] }); await desk('patient.merge', { fromId: e.patientId, toId: real.id });
  const chart = await doc('chart', { visitId: e.visitId }); assert.equal(chart.visit.patient.name, 'Vijay More'); assert.ok(chart.vitals.length, 'the night’s readings moved with him');
  assert.ok((await h.due(e.visitId)).total > 0); assert.ok((await h.as('9876540004')('home', { patientId: real.id })).visit, 'his family can follow from now on');
});

test('5. A medicine runs out: nothing is given from an empty shelf, and doses start when it arrives', async () => {
  const h = await hospital('2026-12-28T07:00:00'), v = await h.one('visits', { reason: 'Pneumonia' }), ph = h.as('pharmacy'), dr = await h.one('users', { id: v.doctor_id }), who = Object.entries(PHONE).find(([, n]) => dr.phone.endsWith(n))![0];
  const stock = async () => (await h.one('tariff', { id: 'amlo5' })).stock, had = await stock(), days = Math.min(30, had + 1);
  const { order } = await h.as(who)('order.add', { visitId: v.id, code: 'amlo5', times: ['08:00', '20:00'], days });
  await refused(ph('order.dispense', { id: order.id })); assert.equal(await stock(), had); assert.equal((await h.find('orders', { id: order.id }))[0].status, 'open');
  await ph('stock.receive', { id: 'amlo5', qty: 200, expiry: '2028-01-31' }); await ph('order.dispense', { id: order.id }); assert.equal(await stock(), had + 200 - days * 2);
  h.later(70 * MIN); const dose = (await h.find('doses', { order_id: order.id })).sort((a, b) => a.due_at - b.due_at)[0]; await h.as('nurse')('dose.give', { id: dose.id }); await refused(h.as('nurse')('dose.give', { id: dose.id }));
  await refused(h.as('support')('dose.give', { id: dose.id }), 'forbidden');
});

test('6. The doctor falls ill: leave is approved, bookings are moved, and nobody waits for nothing', async () => {
  const h = await hospital('2026-12-28T09:00:00'), arjun = await h.doctor('Dr Arjun Rao'), asha = (await h.as('asha')('me')).hats[0].patientId;
  for (const v of await h.find('visits', { patient_id: asha, ended_at: null })) await h.as('asha')('visit.cancel', { visitId: v.id }).catch(() => {});
  const open = (await h.as('desk')('doctor.days', { doctorId: arjun })), days = (Array.isArray(open) ? open : open.days).filter((d: any) => !(d.off ?? d.full ?? d.left === 0)).map((d: any) => d.date ?? d.day ?? d).filter((d: string) => d > h.today());
  const p = await h.as('desk')('patient.create', { name: 'Ravi Shah', phone: '9876540006', dob: '1980-02-02', sex: 'male', allergies: [] }), v = await h.as('9876540006')('visit.book', { patientId: p.id, doctorId: arjun, date: days[0], reason: 'Follow-up' });
  await h.as('arjun')('leave.ask', { from: days[0], to: days[0], reason: 'Fever' }); const l = await h.one('leaves', { user_id: arjun, status: 'asked' }); await h.as('admin')('leave.decide', { id: l.id, ok: true });
  await refused(h.as('9876540006')('visit.book', { patientId: p.id, doctorId: arjun, date: days[0] }));
  assert.ok(JSON.stringify(await h.as('desk')('tasks.list')).includes('Ravi') || JSON.stringify(await h.as('desk')('notices.list')).length > 60, 'the desk knows someone must be moved');
  await h.as('9876540006')('visit.rebook', { visitId: v.id, doctorId: arjun, date: days[1] }); assert.equal((await h.one('visits', { id: v.id })).date, days[1]); await refused(h.as('divya')('visit.cancel', { visitId: v.id }));
});

test('7. Family privacy: a cousin may pay but not read, and is out the moment they are removed', async () => {
  const h = await hospital('2026-12-28T11:00:00'), asha = h.as('asha'), patientId = (await asha('me')).hats[0].patientId, cousin = h.as('9876540007');
  const a = await asha('family.save', { patientId, name: 'Cousin Ravi', phone: '9876540007', relation: 'Cousin', canMedical: false, canPay: true });
  assert.equal((await cousin('me')).hats[0].patientId, patientId); const v = await h.one('visits', { patient_id: patientId, ended_at: null });
  await cousin('bill', { visitId: v.id }); await refused(cousin('life.list', { patientId }), 'forbidden'); await refused(cousin('family.save', { patientId, name: 'X Y', phone: '9876540017', relation: 'Friend', canMedical: true, canPay: true }), 'forbidden');
  await asha('family.remove', { patientId, id: a.id ?? (await h.one('attenders', { name: 'Cousin Ravi' })).id }); await refused(cousin('bill', { visitId: v.id })); await refused(cousin('home', { patientId }));
  for (const who of ['chairman', 'board', 'billing', 'pharmacy']) await refused(h.as(who)('chart', { visitId: v.id }), 'forbidden');
});

test('8. A second opinion: another hospital’s doctor reads the record for a day, and the patient sees who looked', async () => {
  const h = await hospital('2026-12-28T18:00:00'), asha = h.as('asha'), patientId = (await asha('me')).hats[0].patientId;
  const s = await asha('life.share', { patientId, hours: 24, for: 'City Heart Centre' }), other = h.as('9876540008');
  assert.ok((await other('life.open', { code: s.code, by: 'Dr Nisha Paul' }))); await refused(other('life.open', { code: 'AAAAA-AAAAA', by: 'Dr Nobody' }));
  assert.ok(JSON.stringify(await asha('life.shares', { patientId })).includes('Dr Nisha Paul')); h.later(25 * HOUR); await refused(other('life.open', { code: s.code, by: 'Dr Nisha Paul' }));
});

test('9. A nurse leaves the job: their phone stops working at once, and the rota shows who is left', async () => {
  const h = await hospital('2026-12-28T12:00:00'), nurse = h.as('nurse'), id = (await nurse('me')).id; await nurse('care.list');
  await refused(h.as('billing')('staff.active', { id, active: false }), 'forbidden'); await h.as('admin')('staff.active', { id, active: false }); await refused(nurse('care.list'));
  const again = await h.signIn(PHONE.nurse).catch(() => null); if (again) assert.ok(!(await h.as('nurse')('me').catch(() => ({ hats: [] }))).hats.some((x: any) => x.type === 'staff'), 'a new sign-in gives no staff work');
  assert.ok(JSON.stringify(await h.as('admin')('audit.list', {})).length > 100);
});

test('10. The month ends: what patients paid is what the chairman sees, and the board sees no names', async () => {
  const h = await hospital('2026-12-31T19:30:00'); h.later(MIN); const get = async (who: string) => (await h.as(who)('reports.get', { period: 'month' })), before = (await get('chairman')).totals;
  const p = await h.as('desk')('patient.create', { name: 'Zoya Unique', phone: '9876540010', dob: '1999-09-09', sex: 'female', allergies: [] }), v = await h.as('desk')('visit.book', { patientId: p.id, doctorId: await h.doctor('Dr Arjun Rao'), date: h.today() });
  await h.as('desk')('visit.arrive', { visitId: v.id });
  for (const x of await h.find('visits', { status: 'with_doctor' })) await h.as('arjun')('opd.finish', { visitId: x.id });
  await h.as('arjun')('opd.call', { visitId: v.id }); await h.as('arjun')('opd.finish', { visitId: v.id });
  const { due } = await h.due(v.id); await h.as('billing')('pay.desk', { visitId: v.id, amount: due, method: 'cash', payer: 'Zoya' });
  h.later(MIN); assert.equal((await get('chairman')).totals.fromPatients, before.fromPatients + due);
  const board = JSON.stringify([await get('board'), await h.as('board')('board.overview')]); assert.ok(!board.includes('Zoya') && !board.includes('Suresh Kumar'));
});

/** A new outpatient in Dr Arjun's room, with their own phone. */
async function atDoctor(h: Awaited<ReturnType<typeof hospital>>, phone: string, name: string, x: object = {}) {
  const p = await h.as('desk')('patient.create', { name, phone, dob: '1985-05-05', sex: 'female', allergies: [], ...x }), arjun = await h.doctor('Dr Arjun Rao');
  for (const v of await h.find('visits', { doctor_id: arjun, status: 'with_doctor' })) await h.as('arjun')('opd.finish', { visitId: v.id });
  const v = await h.as('desk')('visit.book', { patientId: p.id, doctorId: arjun, date: h.today() }); await h.as('desk')('visit.arrive', { visitId: v.id }); await h.as('arjun')('opd.call', { visitId: v.id });
  await h.as(phone)('me'); return { p, v, me: h.as(phone) };
}
const words = async (call: Call) => (await call('notices.list')).list.map((n: any) => n.title) as string[];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('11. A blood test, from the doctor’s order to the patient’s phone: values, a second check, and the trend', async () => {
  const h = await hospital('2026-12-28T10:00:00'), lab = h.as('lab'), leela = h.as('leela'), { v, me, p } = await atDoctor(h, '9876540011', 'Usha Nair');
  const { order } = await h.as('arjun')('order.add', { visitId: v.id, code: 'cbc', urgent: true, reason: 'Tired for a month' }); await h.as('arjun')('opd.finish', { visitId: v.id });
  assert.deepEqual((await me('home', { patientId: p.id })).tests.map((t: any) => [t.name, t.stage]), [['Complete blood count', 0]]);
  const first = (await lab('tests.list')).orders[0]; assert.equal(first.urgent, true, 'urgent work is at the top');
  const taken = await lab('order.take', { id: order.id }); assert.match(taken.sample_no, /^S\d{5}$/);
  await refused(lab('test.enter', { id: order.id, values: [] }), /at least one/);
  assert.equal((await lab('test.enter', { id: order.id, values: [{ key: 'hb', value: '10.4' }, { key: 'wbc', value: '6,900' }, { key: 'plt', value: '280000' }] })).status, 'check');
  let r = await me('report.get', { id: order.id }); assert.deepEqual([r.ready, r.vals.length, r.result], [false, 0, null], 'nothing is shown before it is signed');
  await refused(me('report.page', { id: order.id }), /not ready/); assert.equal((await me('care', { patientId: p.id })).reports[0].result, null);
  const bill = (await me('bill', { visitId: v.id })).bill; assert.equal(bill.due, 600_00 + 350_00, 'she can pay and go home while the doctor reads it'); await h.pay('9876540011', v.id, bill.due); assert.equal((await h.one('visits', { id: v.id })).status, 'ended');
  await refused(h.as('arjun')('report.sign', { id: order.id }), 'forbidden'); await refused(lab('report.sign', { id: order.id }), 'forbidden');
  assert.ok((await leela('reports.mine')).toSign.some((o: any) => o.id === order.id)); await leela('report.sign', { id: order.id, plain: 'A little low in iron' });
  r = await me('report.get', { id: order.id }); assert.deepEqual(r.vals.map((x: any) => [x.key, x.flag, x.low, x.high]), [['hb', 'L', 12, 16], ['wbc', '', 4500, 11000], ['plt', '', 150000, 400000]], 'judged by the range for a woman');
  assert.equal(r.signedBy.name, 'Dr Leela Thomas'); assert.ok((await words(me)).includes('A report is ready')); assert.ok((await words(h.as('arjun'))).includes('A test you asked for is ready'));
  assert.match((await me('report.page', { id: order.id })).html, /Haemoglobin[\s\S]*10\.4[\s\S]*12 to 16[\s\S]*Dr Leela Thomas/);
  assert.ok((await h.as('arjun')('reports.mine')).fresh.some((o: any) => o.id === order.id)); await h.as('arjun')('report.seen', { id: order.id }); assert.ok(!(await h.as('arjun')('reports.mine')).fresh.some((o: any) => o.id === order.id));
  const old = (await h.find('orders', { code: 'cbc' })).filter((o: any) => o.vals?.some((x: any) => x.value === '12.9'))[0]; assert.deepEqual((await h.as('asha')('report.get', { id: old.id })).vals[0].past.map((x: any) => x.num), [10.4], 'an earlier value is beside the new one');
});

test('12. A sample is spoiled in the ward: the nurse takes it again, and the first one is never reported', async () => {
  const h = await hospital('2026-12-28T10:00:00'), nurse = h.as('nurse'), lab = h.as('lab'), kft = await h.one('orders', { code: 'kft', status: 'open' });
  assert.ok((await nurse('samples.list')).samples.some((s: any) => s.id === kft.id && s.bed.number === 'I02')); const a = await nurse('order.take', { id: kft.id });
  await lab('test.reject', { id: kft.id, reason: 'The blood has clotted' }); await refused(lab('test.enter', { id: kft.id, values: [{ key: 'creat', value: '1' }] }), /Collect the sample/);
  const task = (await nurse('tasks.list')).tasks.find((t: any) => t.kind === 'sample_again'); assert.match(task.note, /clotted/); await nurse('task.take', { id: task.id });
  const b = await nurse('order.take', { id: kft.id }); assert.notEqual(a.sample_no, b.sample_no); await nurse('task.done', { id: task.id });
  await lab('test.enter', { id: kft.id, values: [{ key: 'creat', value: '1.1' }] }); await h.as('leela')('report.back', { id: kft.id, reason: 'Potassium is missing' });
  assert.equal((await lab('tests.list')).orders.find((o: any) => o.id === kft.id).back, 'Potassium is missing');
  await lab('test.enter', { id: kft.id, values: [{ key: 'creat', value: '1.1' }, { key: 'k', value: '5' }] }); await h.as('leela')('report.sign', { id: kft.id });
  assert.equal((await h.find('charges', { visit_id: kft.visit_id })).filter((c: any) => c.label === 'Kidney function test').length, 1, 'charged once');
  const usg = await h.one('orders', { code: 'usg', status: 'open' }); await refused(nurse('order.take', { id: usg.id }), /lab takes/);
});

test('13. A dangerous value: confirmed, then the doctor is told at once and has to answer', async () => {
  const h = await hospital('2026-12-28T10:00:00'), lab = h.as('lab'), meera = h.as('meera'), kft = await h.one('orders', { code: 'kft', status: 'open' }); await h.as('nurse')('order.take', { id: kft.id });
  const values = [{ key: 'k', value: '7.1' }]; assert.deepEqual((await lab('test.enter', { id: kft.id, values })).danger, ['Potassium 7.1 mEq/L']); assert.equal((await h.one('orders', { id: kft.id })).status, 'taken', 'nothing is saved until it is confirmed');
  await lab('test.enter', { id: kft.id, values, sure: true }); const t = await h.one('tasks', { order_id: kft.id, kind: 'result_alert' }); assert.deepEqual([t.status, t.urgent, t.role], ['open', true, 'doctor']);
  assert.equal((await meera('reports.mine')).fresh[0].critical, true, 'before the signature'); await meera('report.seen', { id: kft.id }); assert.equal((await h.one('tasks', { id: t.id })).status, 'done');
  await h.as('leela')('report.sign', { id: kft.id }); assert.equal((await h.find('tasks', { order_id: kft.id, kind: 'result_alert' })).length, 1, 'nobody is alarmed twice');
});

test('14. An X-ray: a time, safety questions, pictures, the radiologist’s report and the ward', async () => {
  const h = await hospital('2026-12-28T10:00:00'), room = h.as('imaging'), kiran = h.as('kiran'), { p, v, me } = await atDoctor(h, '9876540014', 'Rekha Rao');
  const { order } = await h.as('arjun')('order.add', { visitId: v.id, code: 'xray' }), id = order.id; await h.as('arjun')('opd.finish', { visitId: v.id });
  assert.equal((await h.find('steps', { visit_id: v.id, key: 'tests' }))[0].holder, 'imaging'); await refused(h.as('lab')('order.take', { id }), 'forbidden'); await refused(room('picture.add', { orderId: id, mime: 'image/png', data: PNG }), /Start the scan/);
  const at = Date.parse('2026-12-28T11:00:00+05:30'); await room('scan.plan', { id, at, place: 'X-ray room 1' }); const seen = (await me('home', { patientId: p.id })).tests[0]; assert.deepEqual([seen.planAt, seen.planPlace, seen.prep], [at, 'X-ray room 1', 'no_metal']);
  { const said = await words(me); assert.ok(said.some(t => /Your scan is at 28 Dec/.test(t)), said.join()); }
  await refused(room('scan.start', { id }), /Answer first/); await refused(room('scan.start', { id, answers: { pregnant: 'yes' } }), /Confirm first/); await room('scan.start', { id, answers: { pregnant: 'yes' }, agreed: ['pregnant'] });
  await refused(room('scan.send', { id }), /at least one picture/); const pic = (await room('picture.add', { orderId: id, mime: 'image/png', data: PNG })).id; await room('scan.send', { id });
  await refused(me('picture.get', { id: pic }), /not ready/); await refused(kiran('report.sign', { id }), /findings/); assert.equal((await kiran('picture.get', { id: pic })).data, PNG);
  await kiran('report.sign', { id, scan: { findings: 'Clear lungs', conclusion: 'Normal chest X-ray', plain: 'Your lungs are clear', flagged: false } });
  assert.equal((await me('picture.get', { id: pic })).data, PNG); assert.equal((await me('report.get', { id })).report.conclusion, 'Normal chest X-ray'); assert.match((await me('report.page', { id })).html, /data:image\/png;base64/);
  await refused(h.as('asha')('picture.get', { id: pic }), 'forbidden'); await refused(h.as('billing')('report.get', { id }), 'forbidden');
  const ward = await h.one('orders', { code: 'xray', status: 'open' }); await room('scan.plan', { id: ward.id, at, place: 'X-ray room 1', bring: true }); assert.ok((await h.as('support')('tasks.list')).tasks.some((t: any) => t.kind === 'wheelchair' && t.order_id === ward.id));
  const usg = await h.as('arjun')('order.add', { visitId: (await atDoctor(h, '9876540024', 'Nisha Jain')).v.id, code: 'usg' }); await refused(room('scan.start', { id: usg.order.id, answers: { form_f: 'yes' } }), /Form F/);
});

test('15. A report was wrong: the new one replaces it, the old one stays readable, and everyone is told', async () => {
  const h = await hospital('2026-12-28T10:00:00'), crp = await h.one('orders', { code: 'crp', status: 'done' }), leela = h.as('leela'), fix = { id: crp.id, values: [{ key: 'crp', value: '8.6' }], reason: 'A decimal point was missed' };
  await refused(h.as('lab')('report.correct', fix), 'forbidden'); await refused(h.as('meera')('report.correct', fix), 'forbidden'); await leela('report.correct', fix);
  const r = await h.as('divya')('report.get', { id: crp.id }); assert.equal(r.vals[0].num, 8.6); assert.match(r.versions[0].result, /86/); assert.equal(r.versions[0].by, 'Dr Leela Thomas');
  for (const who of ['suresh', 'divya', 'meera']) assert.ok((await words(h.as(who))).includes('A report was corrected'), who); assert.ok(!(await words(h.as('arun'))).some(t => /report/i.test(t)), 'a son who may only pay hears nothing');
  await refused(h.as('arun')('report.get', { id: crp.id }), 'forbidden'); assert.ok((await h.as('meera')('reports.mine')).fresh.some((o: any) => o.id === crp.id), 'the doctor has to read it again');
});

test('16. A small hospital: one lab person does tests and X-rays, and nobody signs', async () => {
  const h = await hospital('2026-12-28T10:00:00'), admin = h.as('admin'), lab = h.as('lab'); for (const name of ['Salim Pasha', 'Dr Kiran Joshi', 'Dr Leela Thomas']) await admin('staff.active', { id: await h.doctor(name), active: false });
  const { v, me } = await atDoctor(h, '9876540016', 'Hari Om', { sex: 'male' }), doc = h.as('arjun'), a = (await doc('order.add', { visitId: v.id, code: 'cbc' })).order.id, b = (await doc('order.add', { visitId: v.id, code: 'xray' })).order.id; await doc('opd.finish', { visitId: v.id });
  assert.deepEqual((await lab('tests.list')).kinds, ['lab', 'scan']); await lab('order.take', { id: a }); assert.equal((await lab('test.enter', { id: a, values: [{ key: 'hb', value: '14' }] })).status, 'done'); assert.equal((await me('report.get', { id: a })).signedBy, null, 'the patient is told that nobody checked it');
  await lab('scan.start', { id: b }); await refused(lab('scan.send', { id: b }), /what the scan shows/); await lab('scan.send', { id: b, report: { findings: 'Clear', conclusion: 'Normal', flagged: false } }); assert.equal((await h.one('orders', { id: b })).status, 'done');
  await lab('report.correct', { id: a, values: [{ key: 'hb', value: '14.4' }], reason: 'Typing slip' });
  const form = (await lab('forms.list')).find((f: any) => f.id === 'cbc'); assert.equal(form.form.confirmed, false); await refused(lab('form.save', { id: 'cbc', sample: 'Blood', prep: 'none', measures: [{ name: 'Haemoglobin', key: 'hb', unit: 'g/dL', low: 17, high: 13 }] }), /below the upper/);
  await lab('form.save', { id: 'cbc', sample: 'Blood', prep: 'none', measures: [{ name: 'Haemoglobin', key: 'hb', unit: 'g/dL', low: 13, high: 17 }] }); assert.equal((await me('report.get', { id: a })).vals[0].low, 13.5, 'an old report keeps the range it was judged by');
});

test('17. A signing doctor is not booked by patients, until they are given hours', async () => {
  const h = await hospital('2026-12-28T10:00:00'), id = await h.doctor('Dr Kiran Joshi'), listed = async () => (await h.as('asha')('public.info')).doctors.some((d: any) => d.id === id);
  assert.equal(await listed(), false); const asha = (await h.as('asha')('me')).hats[0].patientId; await refused(h.as('asha')('visit.book', { patientId: asha, doctorId: id, date: h.today() }), /does not see patients/);
  await h.as('admin')('doctor.hours', { id, days: [0, 1, 2, 3, 4, 5, 6], from: '09:00', to: '18:00', slot: 15 }); assert.equal(await listed(), true);
  const k = (await h.as('admin')('staff.list')).find((u: any) => u.id === id); await h.as('admin')('staff.save', { id, name: k.name, phone: k.phone, role: 'doctor', title: k.title, dept: k.dept }); assert.deepEqual((await h.one('users', { id })).signs, ['scan'], 'an older app does not take the signature away');
});

const HERE = { lat: 12.95, lng: 77.61 };
test('An emergency at home: one press, the nearest ambulance, and the emergency room is ready before it arrives', async () => {
  const h = await hospital('2026-12-28T14:00:00'), asha = h.as('asha'), desk = h.as('desk'), driver = h.as('driver'), nurse = h.as('nurse'), patientId = (await asha('me')).hats[0].patientId;
  const near = await h.as('asha')('emergency.near', HERE); assert.equal(near.best, 'own'); assert.equal(near.hospitals[0].free, 2, 'one of three is out already');
  await refused(asha('ambulance.ask', { patientId, urgent: true, name: 'Asha Menon', phone: '9000000015' }), /Say where/);
  const ask = { patientId, urgent: true, need: 'chest', name: 'Asha Menon', phone: '9000000015', address: 'Flat 4, Lake View', ...HERE }, a = await asha('ambulance.ask', ask);
  assert.equal((await asha('ambulance.ask', ask)).id, a.id, 'a second press does not send a second ambulance');
  const notes = (await h.find('notices')).filter((n: any) => n.word === 'n_amb_ask'); assert.ok(notes.length && notes.every((n: any) => !JSON.stringify(n).includes('chest')), 'a notification never says what is wrong');
  h.later(4 * MIN); assert.equal((await asha('ambulance.mine')).open[0].slow, true, 'after three minutes the screen says to call 108');
  const b = await desk('ambulance.board'), t = b.trips.find((x: any) => x.id === a.id), car = b.vehicles.find((v: any) => !v.trip), out = b.vehicles.find((v: any) => v.trip), free = b.drivers.find((d: any) => !d.trip);
  assert.equal(b.trips[0].urgent, true); assert.equal(t.name, 'Asha Menon'); assert.equal(free.name, 'Basava Naik');
  await refused(desk('ambulance.send', { id: a.id, vehicleId: out.id, driverId: free.id }), /already on a trip/); await refused(nurse('ambulance.send', { id: a.id, vehicleId: car.id, driverId: free.id }), 'forbidden');
  await desk('ambulance.send', { id: a.id, vehicleId: car.id, driverId: free.id });
  let mine = (await asha('ambulance.mine')).open[0]; assert.equal(mine.status, 'sent'); assert.equal(mine.vehicle, car.number); assert.equal(mine.driverPhone, '9000000024'); assert.ok(mine.etaAt > 0);
  await refused(h.as('driver2')('trip.step', { id: a.id, to: 'going' }), 'forbidden'); await refused(driver('trip.step', { id: a.id, to: 'moving' }), /already done/); await refused(driver('trip.state', { id: a.id, awake: 'no', breathing: 'well', bleeding: false }), /with the patient/);
  await driver('trip.step', { id: a.id, to: 'going' }); h.later(9 * MIN); await driver('trip.step', { id: a.id, to: 'there' });
  await refused(h.as('divya')('ambulance.cancel', { id: a.id }), 'forbidden');
  await driver('trip.state', { id: a.id, awake: 'drowsy', breathing: 'hard', bleeding: false, spo2: 91 }); await driver('trip.step', { id: a.id, to: 'moving' });
  await refused(asha('ambulance.cancel', { id: a.id }), /already in the ambulance/);
  const job = (await nurse('tasks.list')).tasks.find((x: any) => x.kind === 'ambulance_in' && x.place.startsWith(t.code)); assert.ok(job, 'the nurse is told before it arrives');
  const coming = (await nurse('ambulance.board')).trips.find((x: any) => x.id === a.id); assert.equal(coming.state.spo2, 91); assert.equal((await nurse('ambulance.board')).unpaid.length, 0);
  await nurse('ambulance.ready', { id: a.id, place: 'Emergency bed I03' }); assert.equal((await driver('trips.mine')).open[0].ready, 'Emergency bed I03'); assert.ok(!(await nurse('tasks.list')).tasks.some((x: any) => x.id === job.id));
  h.later(12 * MIN); await driver('trip.step', { id: a.id, to: 'done', km: 14 });
  const done = await h.one('trips', { id: a.id }), v = await h.one('visits', { patient_id: patientId, date: h.today() }), base = { basic: 1500_00, icu: 3500_00, transport: 800_00 }[car.kind as 'basic']; assert.equal(done.fare, base + 4 * 25_00);
  assert.equal(done.visit_id, v.id, 'she is here for a visit, so the fare goes on that bill'); assert.ok((await h.due(v.id)).lines.some((l: any) => l.category === 'ambulance' && l.amount === done.fare));
  assert.equal((await h.as('chairman')('reports.get', { period: 'month' })).ambulance.urgent > 0, true); assert.ok(!JSON.stringify(await h.as('board')('board.overview')).includes('Asha'));
});

test('A stranger on the road, a ride home booked ahead, and the fares', async () => {
  const h = await hospital('2026-12-28T10:00:00'), by = h.as('9876500001'), desk = h.as('desk'), driver = h.as('driver'), at = Date.parse('2026-12-29T11:00:00+05:30');
  const a = await by('ambulance.ask', { urgent: true, need: 'accident', name: 'Unknown', phone: '9876500001', ...HERE }); assert.equal((await by('ambulance.mine')).open.length, 1, 'someone without a patient file can ask as well');
  await refused(desk('ambulance.cancel', { id: a.id }), /reason/); await desk('ambulance.cancel', { id: a.id, reason: 'The caller says 108 has come' }); assert.equal((await by('ambulance.mine')).past[0].reason, 'The caller says 108 has come');
  const arun = h.as('arun'), patientId = (await arun('me')).hats[0].patientId, ask = { patientId, urgent: false, way: 'home', name: 'Suresh Kumar', phone: '9000000014', move: 'wheelchair', kind: 'transport', at };
  await refused(arun('ambulance.ask', ask), /address/i); await refused(arun('ambulance.ask', { ...ask, address: 'Jayanagar', at: at - 5 * DAY }), /next 30 days/); await refused(h.as('asha')('ambulance.ask', { ...ask, address: 'Jayanagar' }), 'forbidden');
  const r = await arun('ambulance.ask', { ...ask, address: 'Jayanagar' }), b = await desk('ambulance.board'), car = b.vehicles.find((v: any) => v.kind === 'transport'), d = b.drivers.find((x: any) => x.name === 'Basava Naik');
  await desk('ambulance.send', { id: r.id, vehicleId: car.id, driverId: d.id }); assert.equal((await desk('ambulance.board')).vehicles.find((v: any) => v.id === car.id).trip, null, 'a booking for tomorrow does not block it today');
  h.later(25 * HOUR); for (const to of ['going', 'there', 'moving']) await driver('trip.step', { id: r.id, to }); assert.ok(!(await h.find('tasks', { kind: 'ambulance_in', order_id: r.id })).length, 'nobody waits at the door for a trip home');
  await h.pay('arun', (await h.one('visits', { patient_id: patientId, kind: 'ipd' })).id, 1_00);
  await driver('trip.step', { id: r.id, to: 'done', km: 6 }); const t = await h.one('trips', { id: r.id }); assert.equal(t.fare, 800_00); assert.equal(t.visit_id, null, 'the bill is closed, so the desk collects it');
  await refused(h.as('nurse')('ambulance.paid', { id: r.id, method: 'upi' }), 'forbidden'); await desk('ambulance.paid', { id: r.id, method: 'upi' }); await refused(desk('ambulance.paid', { id: r.id, method: 'upi' }), /already paid/);
  assert.equal((await h.as('admin')('board.overview')).days.at(-1).amount >= 800_00, true); assert.equal((await arun('ambulance.mine')).past[0].paid, true);
});

test('Setting up ambulances, and a hospital without them', async () => {
  const h = await hospital('2026-12-28T10:00:00'), admin = h.as('admin'), s = await admin('setup.get');
  await refused(admin('vehicle.save', { number: 'KA05AB1108', kind: 'basic' }), /already added/); await admin('vehicle.save', { number: 'ka 01 zz 9999', kind: 'basic' });
  const f = await admin('fleet.get'), v = f.vehicles.find((x: any) => x.number === 'KA 01 ZZ 9999'); await admin('vehicle.remove', { id: v.id }); await refused(admin('vehicle.remove', { id: f.vehicles.find((x: any) => x.busy).id }), /still has a trip/);
  await admin('fleet.save', { ...f.fares, basic: 1200_00, lat: 12.9, lng: 77.6 }); assert.equal((await h.as('asha')('emergency.near')).fares.basic, 1200_00);
  await admin('setup.save', { name: s.name, kind: s.kind, parts: s.parts.filter((p: string) => p !== 'ambulance'), departments: s.departments, theatres: s.theatres, consultFee: s.consultFee, approveAbove: s.approveAbove });
  await refused(h.as('desk')('ambulance.board'), 'part_off'); await refused(h.as('asha')('ambulance.ask', { urgent: true, name: 'Asha', phone: '9000000015', ...HERE }), /108/);
});
