import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { computeBill, projectRoom } from '../src/core/bill';
import { actions } from '../src/core';
import { compatible, GROUPS } from '../src/core/groups';
import { dispatch, HOUR, type Services } from '../src/core/kernel';
import { sampleOthers } from '../src/core/others';
import { seed } from '../src/core/seed';
import { MemoryDatabase, type Database } from '../src/core/store';
import { buildApp } from '../src/http/app';
import { othersFrom, testPayments } from '../src/http/integrations';
import { embedded, postgres } from '../src/http/sql';

const T0 = Date.parse('2026-12-27T06:30:00Z'); // noon in India
let clock = T0;
const services: Services = { hospital: 'Test', demo: true, now: () => clock, sendCode: async () => {}, payments: testPayments };

describe('bill', () => {
  const stay = (rate: number, category = 'private') => [{ id: 's', rate, category, from_at: 0, to_at: null }];
  const charge = (amount: number, category: string, payable = true) => ({ id: category, label: category, category, qty: 1, amount, payable, created_at: 1 });
  const policy = { room_cap: 5000, proportionate: true, copay_pct: 0, sum_left: 1e9 };
  const now = 2 * 24 * HOUR;
  const run = (o: any) => computeBill({ charges: [], stays: [], policy: null, claim: null, payments: [], now, ...o });

  test('without insurance the patient pays everything', () => assert.equal(run({ stays: stay(6000), charges: [charge(1000, 'lab')] }).you, 13000));
  test('room above the limit reduces room-linked charges but not medicines or tests', () => {
    const b = run({ stays: stay(10000), policy, claim: { stage: 'pre_ok' }, charges: [charge(1000, 'nursing'), charge(1000, 'medicine'), charge(1000, 'lab')] });
    assert.deepEqual(b.lines.map((l: any) => l.insurer), [10000, 500, 1000, 1000]);
  });
  test('ICU is not reduced', () => assert.equal(run({ stays: stay(12000, 'icu'), policy, claim: { stage: 'pre_ok' } }).insurer, 24000));
  test('items not covered, co-pay and cover left', () => {
    const b = run({ policy: { ...policy, copay_pct: 10, sum_left: 1500 }, claim: { stage: 'pre_ok' }, charges: [charge(2000, 'lab'), charge(300, 'supplies', false)] });
    assert.deepEqual([b.copay, b.overLimit, b.insurer, b.you], [200, 300, 1500, 800]);
  });
  test('the insurer’s final answer replaces the estimate', () => {
    const b = run({ policy, claim: { stage: 'final_ok', final_ok: 700 }, charges: [charge(1000, 'lab')], payments: [{ status: 'paid', amount: 100 }, { status: 'pending', amount: 50 }] });
    assert.deepEqual([b.insurerStatus, b.cut, b.you, b.due], ['confirmed', 300, 300, 200]);
  });
  test('a room change is charged by the room occupied each day', () => {
    const b = run({ now: 3 * 24 * HOUR, stays: [{ id: 'a', rate: 1000, category: 'general', from_at: 0, to_at: 30 * HOUR }, { id: 'b', rate: 5000, category: 'private', from_at: 30 * HOUR, to_at: null }] });
    assert.deepEqual(b.lines.map((l: any) => l.qty), [2, 1]);
  });
  test('room comparison shows the family cost of a room above the limit', () => assert.deepEqual(projectRoom({ rate: 10000, category: 'private', days: 2, linkedPerDay: 1000, policy }), { total: 22000, insurer: 11000, you: 11000 }));
});

const engines: [string, () => Promise<Database & { close?(): Promise<void> }>][] = [
  ['memory', async () => new MemoryDatabase()], ['embedded', () => embedded()],
  ...(process.env.TEST_DATABASE_URL ? [['postgres', () => postgres(process.env.TEST_DATABASE_URL!)] as [string, () => Promise<any>]] : []),
];
for (const [engine, open] of engines) describe(`hospital on ${engine}`, () => {
  let db: Database & { close?(): Promise<void> };
  const tokens: Record<string, string> = {}, who: Record<string, any> = {};
  const as = (name: string) => (action: string, input: object = {}): Promise<any> => dispatch(db, services, actions, action, input, tokens[name]);
  const denied = (p: Promise<any>, code = 'forbidden') => assert.rejects(p, (e: any) => e.code === code);
  const find = (t: any, w = {}) => db.tx(s => s.find(t, w));
  const freeBed = async (category: string) => (await find('beds', { category, status: 'free' }))[0].id;

  before(async () => {
    clock = T0; db = await open(); await db.tx(s => seed(s, T0));
    for (const p of await dispatch(db, services, actions, 'demo.people', {}, null) as any[]) {
      const key = p.hats[0].role ?? p.name.split(' ')[0].toLowerCase(), k = p.hats[0].role === 'doctor' ? p.name.split(' ')[1].toLowerCase() : key;
      who[k] = p; tokens[k] = (await dispatch(db, services, actions, 'demo.enter', { userId: p.id }, null) as any).token;
    }
  });
  after(() => db.close?.());

  test('login codes: wrong codes run out, right code works once', async () => {
    // As a real hospital runs: the code is random, goes out by SMS and is never shown.
    let sms = ''; const live: Services = { ...services, demo: false, sendCode: async (_, code) => { sms = code; } };
    const call = (a: string, i: object) => dispatch(db, live, actions, a, i, null) as Promise<any>;
    const phone = '9811111111'; assert.equal((await call('auth.request', { phone })).demoCode, null);
    const first = sms, not = (code: string) => (code === '123456' ? '111111' : '123456');
    await denied(call('auth.request', { phone }), 'slow_down');
    assert.ok((await call('auth.verify', { phone, code: not(first) })).error, 'the sample code opens nothing at a real hospital');
    assert.ok((await call('auth.verify', { phone: '+91 98111 11111', code: first })).token);
    assert.ok((await call('auth.verify', { phone, code: first })).error);
    clock += 31_000; await call('auth.request', { phone });
    for (let i = 0; i < 5; i++) await call('auth.verify', { phone, code: not(sms) });
    assert.ok((await call('auth.verify', { phone, code: sms })).error);
    await denied(call('demo.people', {}), 'not_found');
  });

  test('every kind of person has a sample login with 123456', async () => {
    const call = (a: string, i: object) => dispatch(db, services, actions, a, i, null) as Promise<any>, kinds = new Set<string>();
    for (let n = 1; n <= 20; n++) {
      const phone = String(9000000000 + n); await call('auth.request', { phone }); const { token } = await call('auth.verify', { phone, code: '123456' });
      for (const h of ((await dispatch(db, services, actions, 'me', {}, token)) as any).hats) kinds.add(h.role ?? h.type);
    }
    assert.deepEqual([...kinds].sort(), ['admin', 'attender', 'billing', 'board', 'chairman', 'doctor', 'insurance', 'lab', 'nurse', 'patient', 'pharmacy', 'reception', 'support']);
  });

  test('passwords: the sample one opens every sample login, never a real hospital, and five wrong tries lock it', async () => {
    const real: Services = { ...services, demo: false }, call = (s: Services, name: string, input: object, token: string | null = null): Promise<any> => dispatch(db, s, actions, name, input, token);
    for (let i = 1; i <= 20; i++) assert.ok((await call(services, 'auth.password', { phone: String(9000000000 + i), password: 'Seva@123' })).token);
    assert.ok((await call(real, 'auth.password', { phone: '9000000004', password: 'Seva@123' })).error);
    const { token } = await call(services, 'auth.password', { phone: '9000000018', password: 'Seva@123' });
    await assert.rejects(call(services, 'me.password', { password: '11111111' }, token));
    await call(services, 'me.password', { password: 'blue river 42' }, token);
    await denied(call(real, 'me.password', { password: 'green river 42' }, token), 'old_password');
    assert.ok((await call(services, 'auth.password', { phone: '9000000018', password: 'Seva@123' })).error);
    assert.ok((await call(real, 'auth.password', { phone: '9000000018', password: 'blue river 42' })).token);
    for (let i = 0; i < 5; i++) assert.ok((await call(real, 'auth.password', { phone: '9000000018', password: 'no' + i })).error);
    assert.match((await call(real, 'auth.password', { phone: '9000000018', password: 'blue river 42' })).error, /15 minutes/);
    clock += 16 * 60_000; assert.ok((await call(real, 'auth.password', { phone: '9000000018', password: 'blue river 42' })).token); clock = T0;
    assert.ok(!JSON.stringify(await find('users')).includes('blue river'));
    tokens.vikram = (await call(services, 'demo.enter', { userId: who.vikram.id })).token;
  });
  test('health record for life: birth to today, and only the patient lets another hospital in', async () => {
    const asha = who.asha.hats[0].patientId, l = await as('asha')('life.list', { patientId: asha });
    assert.equal(l.items.at(-1).kind, 'birth'); assert.ok(l.items.some((i: any) => i.here && i.kind === 'test')); assert.ok(l.places >= 4);
    assert.deepEqual(l.items.map((i: any) => i.day), l.items.map((i: any) => i.day).sort().reverse());
    const suresh = who.suresh.hats[0].patientId;
    await denied(as('arun')('life.list', { patientId: suresh })); await denied(as('asha')('life.list', { patientId: suresh })); await denied(as('reception')('life.list', { patientId: suresh }));
    await denied(as('divya')('life.share', { patientId: suresh, hours: 24, for: 'x' }));
    await assert.rejects(as('asha')('life.add', { patientId: asha, day: '1980-01-01', kind: 'test', title: 'x', place: 'y' }));
    const { id } = await as('asha')('life.add', { patientId: asha, day: '2020-02-02', kind: 'paper', title: 'Eye test', place: 'Drishti' });
    await as('asha')('life.remove', { id }); assert.ok(!(await as('asha')('life.list', { patientId: asha })).items.some((i: any) => i.id === id));
    const s = await as('asha')('life.share', { patientId: asha, hours: 24, for: 'Lakeside Clinic' }), open = (code: string) => dispatch(db, services, actions, 'life.open', { code, by: 'Dr Das' }, null) as Promise<any>;
    const seen = await open(s.code.toLowerCase()); assert.equal(seen.patient.name, 'Asha Menon'); assert.ok(seen.items.every((i: any) => !i.visitId));
    await denied(open('AAAAA-AAAAA'), 'not_found');
    assert.equal((await as('asha')('life.shares', { patientId: asha }))[0].opens[0].by, 'Dr Das');
    clock += 25 * HOUR; await denied(open(s.code), 'not_found'); clock = T0; await open(s.code);
    await as('asha')('life.stop', { id: s.id }); await denied(open(s.code), 'not_found');
    assert.ok(!JSON.stringify(await find('consents')).includes(s.code.replace('-', '')));
  });
  test('a record moves between two hospitals that each keep their own data', async () => {
    const asha = who.asha.hats[0].patientId, far = new MemoryDatabase(), there: Services = { ...services, hospital: 'City Care' };
    await far.tx(s => seed(s, T0));
    await far.tx(async s => { await s.update('settings', (await s.find('settings'))[0].id, { name: 'City Care' }); const p = (await s.find('patients', { name: 'Asha Menon' }))[0]; await s.update('patients', p.id, { allergies: ['latex'] }); });
    const login = async (name: string) => { const u = (await far.tx(s => s.find('users', { name })))[0]; return (await dispatch(far, there, actions, 'demo.enter', { userId: u.id }, null) as any).token; };
    const code = async (name: string) => { const p = (await far.tx(s => s.find('patients', { name })))[0]; return (await dispatch(far, there, actions, 'life.share', { patientId: p.id, hours: 1, for: 'Test' }, await login(name)) as any).code; };
    const app = await buildApp({ db: far, services: there }), url = await app.listen({ port: 0, host: '127.0.0.1' }), others = othersFrom(`City Care=${url}`), me = { ...services, others };
    const bring = (c: string, by = 'asha') => dispatch(db, me, actions, 'life.bring', { patientId: asha, hospitalId: 'h1', code: c }, tokens[by]) as Promise<any>;
    const good = await code('Asha Menon'), r = await bring(good);
    assert.ok(r.added >= 3); assert.deepEqual(r.allergies, ['latex']);
    const l = await as('asha')('life.list', { patientId: asha }); assert.ok(l.items.some((i: any) => i.sentBy === 'City Care' && i.place === 'City Care')); assert.ok(l.patient.allergies.includes('latex'));
    assert.equal((await bring(good)).added, 0);
    await denied(bring(await code('Suresh Kumar')), 'other_person'); await denied(bring('AAAAA-AAAAA'), 'not_found'); await denied(bring(good, 'divya'));
    await app.close(); await denied(bring(good), 'other');
    assert.throws(() => othersFrom('City=http://care.example'));
    const s = { ...services, others: sampleOthers }; assert.equal((await dispatch(db, s, actions, 'life.bring', { patientId: asha, hospitalId: 'eye', code: '11111-11111' }, tokens.asha) as any).added, 2);
  });
  test('an emergency goes to the nearest connected hospital with a free ambulance', async () => {
    const key = 'k'.repeat(32), far = new MemoryDatabase(); let t = T0;
    const there: Services = { ...services, demo: false, hospital: 'City Care', now: () => t, linkKey: key }; await far.tx(s => seed(s, T0));
    await far.tx(async s => { await s.update('settings', 'hospital', { name: 'City Care', lat: 12.951, lng: 77.611 }); });
    const app = await buildApp({ db: far, services: there }), url = await app.listen({ port: 0, host: '127.0.0.1' }), home = new MemoryDatabase(); await home.tx(s => seed(s, T0));
    const me = (k: string | null, base = url): Services => ({ ...services, demo: false, now: () => t, linkKey: k, others: othersFrom(`City Care=${base}`, k) }), s1 = me(key);
    const enter = async (d: MemoryDatabase, name: string) => { const u = (await d.tx(s => s.find('users', { name })))[0]; return (await dispatch(d, services, actions, 'demo.enter', { userId: u.id }, null) as any).token as string; }, asha = await enter(home, 'Asha Menon'), desk = await enter(far, 'Kavya Reddy'), driver = await enter(far, 'Basava Naik');
    const here = { lat: 12.95, lng: 77.61 }, ask = { urgent: true, need: 'chest', name: 'Asha Menon', phone: '9000000015', ...here }, call = (n: string, i: object, s = s1) => dispatch(home, s, actions, n, i, asha) as Promise<any>;
    const near = await call('emergency.near', here); assert.equal(near.best, 'h1'); assert.equal(near.hospitals.length, 2); assert.ok(near.hospitals[0].km < near.hospitals[1].km);
    const a = await call('ambulance.ask', ask); assert.equal(a.hospital, 'City Care'); assert.equal(a.away, true);
    const b: any = await dispatch(far, there, actions, 'ambulance.board', {}, desk), got = b.trips.find((x: any) => x.name === 'Asha Menon'); assert.equal(got.from, 'Rekha Hospital'); assert.equal(got.need, 'chest');
    await dispatch(far, there, actions, 'ambulance.send', { id: got.id, vehicleId: b.vehicles.find((v: any) => !v.trip).id, driverId: b.drivers.find((d: any) => !d.trip).id }, desk); await dispatch(far, there, actions, 'trip.step', { id: got.id, to: 'going', ...here }, driver); t += 10_000;
    const m = (await call('ambulance.mine', {})).open[0]; assert.equal(m.status, 'going'); assert.equal(m.driver, 'Basava Naik'); assert.equal(m.hospital, 'City Care'); assert.ok(m.etaAt > t);
    await call('ambulance.cancel', { id: a.id }); assert.equal((await far.tx(s => s.get('trips', got.id)))!.status, 'cancelled', 'the other hospital stops its ambulance');
    for (const [action, i] of [['status', {}], ['receive', { from: 'x', ...ask }], ['follow', { ref: 'a'.repeat(32) }], ['cancel', { ref: 'a'.repeat(32) }]] as const) await denied(dispatch(far, there, actions, 'emergency.' + action, { ...i, key: 'wrong' }, null), 'forbidden');
    await denied(dispatch(far, { ...there, linkKey: null }, actions, 'emergency.status', { key: '' }, null), 'forbidden');
    await app.close(); const s2 = me(key); t += 60_000; const alone = await call('emergency.near', here, s2); assert.equal(alone.best, 'own'); assert.equal(alone.hospitals.at(-1).quiet, true);
    assert.equal((await call('ambulance.ask', ask, s2)).away, false, 'when the other hospital is silent, this one takes it');
  });
  test('each person sees only what they are allowed to', async () => {
    const patientId = who.suresh.hats[0].patientId, visitId = (await find('visits', { patient_id: patientId, kind: 'ipd' }))[0].id;
    await denied(as('suresh')('nothing.here'), 'not_found');
    await denied(as('suresh')('constructor'), 'not_found');
    await denied(dispatch(db, services, actions, 'home', { patientId }, null), 'signed_out');
    await denied(as('asha')('home', { patientId }));
    await denied(as('asha')('bill', { visitId }));
    await denied(as('asha')('claims.list'));
    assert.equal((await as('divya')('care', { patientId })).medicines.length, 3);
    await denied(as('arun')('care', { patientId })); // Arun may see bills but not health records
    const named = (b: any) => b.bill.lines.filter((l: any) => l.category === 'lab').map((l: any) => l.label);
    const arunBill = await as('arun')('bill', { visitId });
    assert.ok(arunBill.bill.total > 0);
    assert.ok(named(arunBill).length && named(arunBill).every((l: string) => l === 'Lab test')); // amounts, without naming the tests
    assert.ok(named(await as('suresh')('bill', { visitId })).some((l: string) => l !== 'Lab test'));
    await denied(as('divya')('family.save', { patientId, name: 'X', phone: '9822222222', relation: 'Friend', canMedical: true, canPay: true }));
    await denied(as('billing')('chart', { visitId }));
    await denied(as('board')('chart', { visitId }));
    await denied(as('support')('home', { patientId }));
    assert.ok(!JSON.stringify(await as('board')('board.overview')).includes('Suresh'));
    const arun = (await find('attenders', { name: 'Arun Suresh' }))[0];
    await as('suresh')('family.remove', { patientId, id: arun.id });
    await denied(as('arun')('home', { patientId }));
  });

  test('discharge: insurer answers, family splits the bill, gate opens, bed returns', async () => {
    const patientId = who.suresh.hats[0].patientId, visitId = (await find('visits', { patient_id: patientId, kind: 'ipd' }))[0].id;
    const [claim] = await find('claims', { visit_id: visitId });
    let home = await as('divya')('home', { patientId });
    assert.deepEqual(home.steps.filter((s: any) => s.status === 'active').map((s: any) => s.holder), ['insurer']);
    await as('divya')('help.nudge', { stepId: home.steps.find((s: any) => s.key === 'insurer').id });
    await denied(as('divya')('help.nudge', { stepId: home.steps.find((s: any) => s.key === 'insurer').id }), 'slow_down');
    await assert.rejects(as('insurance')('claim.approve', { id: claim.id, amount: claim.final_asked + 1, reference: 'x' }));
    await assert.rejects(as('billing')('charge.add', { visitId, code: 'dressing', qty: 1 }), /closed/);
    await as('insurance')('claim.approve', { id: claim.id, amount: claim.final_asked - 100000, reference: 'FA-1' });
    const { bill } = await as('divya')('bill', { visitId });
    assert.equal(bill.insurerStatus, 'confirmed'); assert.equal(bill.cut, 100000); assert.ok(bill.due > 0);
    const divya = (await find('attenders', { name: 'Divya Suresh' }))[0], half = Math.floor(bill.due / 2);
    await as('suresh')('share.set', { visitId, shares: [{ attenderId: divya.id, amount: half }, { attenderId: null, amount: bill.due - half }] });
    const shares = await find('shares', { visit_id: visitId, status: 'open' });
    for (const [name, share] of [['divya', shares.find(s => s.phone === '9000000013')], ['suresh', shares.find(s => s.phone === '9000000012')]] as const) {
      const p = await as(name)('pay.start', { visitId, amount: share!.amount, method: 'upi', shareId: share!.id });
      const once = await as(name)('pay.test', { id: p.id }), twice = await as(name)('pay.test', { id: p.id });
      assert.equal(once.receipt, twice.receipt);
    }
    home = await as('divya')('home', { patientId });
    assert.equal(home.money.due, 0); assert.match(home.visit.gate, /^\d{4}$/);
    const gate = home.visit.gate === '0000' ? '0001' : '0000';
    await assert.rejects(as('nurse')('visit.leave', { visitId, gate }), /does not match/);
    await as('nurse')('visit.leave', { visitId, gate: home.visit.gate });
    const task = (await as('support')('tasks.list')).tasks.find((t: any) => t.kind === 'bed_cleaning' && t.place.includes('P02'));
    await assert.rejects(as('support')('task.done', { id: task.id }));
    await as('support')('task.take', { id: task.id }); await as('support')('task.done', { id: task.id });
    assert.equal((await find('beds', { number: 'P02' }))[0].status, 'free');
  });

  test('outpatient visit: queue, allergy warning, stock, payment', async () => {
    const doc = as('arjun'), patientId = who.asha.hats[0].patientId;
    assert.equal((await as('asha')('home', { patientId })).queue.ahead, 3);
    for (const v of (await doc('care.list')).opd.slice(0, 3)) { if (v.status === 'arrived') await doc('opd.call', { visitId: v.id }); await doc('opd.finish', { visitId: v.id }); }
    const visitId = (await as('asha')('home', { patientId })).visit.id;
    await db.tx(s => s.update('patients', patientId, { allergies: ['penicillin'] }));
    await doc('opd.call', { visitId });
    assert.deepEqual((await doc('order.add', { visitId, code: 'amox500', times: ['08:00', '20:00'], days: 5 })).allergy, ['penicillin']);
    const { order } = await doc('order.add', { visitId, code: 'para650', times: ['08:00', '20:00'], days: 3 });
    const test = (await doc('order.add', { visitId, code: 'cbc' })).order;
    await doc('opd.finish', { visitId });
    const before = (await find('tariff', { id: 'para650' }))[0].stock;
    await as('pharmacy')('order.dispense', { id: order.id });
    await assert.rejects(as('pharmacy')('order.dispense', { id: order.id }));
    assert.equal((await find('tariff', { id: 'para650' }))[0].stock, before - 6);
    await as('lab')('order.take', { id: test.id }); await as('lab')('order.result', { id: test.id, result: 'Normal', flagged: false });
    const { bill } = await as('asha')('bill', { visitId });
    assert.equal(bill.due, 60000 + 6 * 300 + 35000);
    await assert.rejects(as('billing')('pay.desk', { visitId, amount: bill.due + 1, method: 'cash', payer: 'Asha' }));
    await as('billing')('pay.desk', { visitId, amount: bill.due, method: 'cash', payer: 'Asha' });
    assert.equal((await find('visits', { id: visitId }))[0].status, 'ended');
  });

  test('search matches text safely, and nothing can be ordered once a visit is finishing', async () => {
    assert.equal((await as('reception')('patients.search', { q: 'suresh' })).length, 1);
    assert.equal((await as('reception')('patients.search', { q: '%%%' })).length, 0);
    assert.equal((await as('reception')('patients.search', { q: "' or '1'='1" })).length, 0);
    const ended = (await find('visits', { status: 'ended', kind: 'opd' }))[0];
    await assert.rejects(as('arjun')('order.add', { visitId: ended.id, code: 'cbc' }));
    await assert.rejects(as('nurse')('charge.add', { visitId: ended.id, code: 'dressing', qty: 1 }), /closed/);
    const logs = async () => (await find('audit', { action: 'chart_opened', patient_id: ended.patient_id })).length;
    await as('arjun')('chart', { visitId: ended.id }); const n = await logs(); await as('arjun')('chart', { visitId: ended.id });
    assert.equal(await logs(), n);
  });

  test('two people cannot take the same bed', async () => {
    const bedId = await freeBed('private'), doctorId = who.arjun.id, base = { bedId, doctorId, reason: 'Fever', policy: null };
    const ps = await Promise.all(['9833333331', '9833333332'].map(phone => as('reception')('patient.create', { name: 'New ' + phone, phone, dob: '1990-01-01', sex: 'female', allergies: [] })));
    const r = await Promise.allSettled(ps.map(p => as('reception')('visit.admit', { ...base, patientId: p.id })));
    assert.deepEqual(r.map(x => x.status).sort(), ['fulfilled', 'rejected']);
    assert.match(String((r.find(x => x.status === 'rejected') as any).reason.message), /not free/);
  });

  test('advance money is refunded and unused medicine goes back', async () => {
    const [p] = await find('patients', { phone: '9811111111' }).then(async r => r.length ? r : [await as('reception')('patient.create', { name: 'Ref Und', phone: '9844444444', dob: '1980-01-01', sex: 'male', allergies: [] })]);
    const v = await as('reception')('visit.admit', { patientId: p.id, bedId: await freeBed('general'), doctorId: who.meera.id, reason: 'Observation', policy: null });
    const { order } = await as('meera')('order.add', { visitId: v.id, code: 'panto40', times: ['07:00'], days: 4 });
    await as('pharmacy')('order.dispense', { id: order.id });
    await as('billing')('pay.desk', { visitId: v.id, amount: 1000000, method: 'cash', payer: 'Self' });
    await as('meera')('visit.fit', { visitId: v.id, advice: 'Rest at home' });
    await assert.rejects(as('billing')('bill.close', { visitId: v.id }), /pharmacy/);
    await as('pharmacy')('returns.accept', { visitId: v.id }); await as('billing')('bill.close', { visitId: v.id });
    assert.equal((await as('billing')('bill', { visitId: v.id })).bill.due, 180000 - 1000000);
    await as('billing')('pay.refund', { visitId: v.id, method: 'cash' }); await as('nurse')('visit.handover', { visitId: v.id });
    assert.equal((await find('visits', { id: v.id }))[0].status, 'cleared');
  });

  test('chairman and board: totals and votes, never a patient’s file', async () => {
    const chair = as('chairman'), board = as('board'), [v] = await find('visits', { reason: 'Acute appendicitis' }), [p] = await find('patients', { id: v.patient_id });
    for (const role of ['chairman', 'board']) { await denied(as(role)('chart', { visitId: v.id })); const r = await as(role)('reports.get', { period: 'month' }); assert.ok(r.totals.billed > 0); assert.doesNotMatch(JSON.stringify(r), new RegExp(p.name)); }
    await denied(as('nurse')('reports.get', { period: 'month' })); await denied(board('requests.list')); await denied(as('admin')('motions.list'));
    const m = await board('motion.add', { title: 'New lift', text: 'The old one stops often' });
    await denied(board('motion.close', { id: m.id })); await assert.rejects(chair('motion.close', { id: m.id }), /More than half/);
    assert.equal((await chair('motions.list')).list[0].result, null);
    const seats = await find('users', { role: 'board' });
    for (const u of seats) { const t = (await dispatch(db, services, actions, 'demo.enter', { userId: u.id }, null) as any).token; await dispatch(db, services, actions, 'motion.vote', { id: m.id, choice: u === seats[0] ? 'yes' : 'no' }, t); }
    await chair('motion.vote', { id: m.id, choice: 'yes' }); await assert.rejects(chair('motion.vote', { id: m.id, choice: 'no' }), /already voted/);
    assert.equal((await chair('motion.close', { id: m.id })).status, 'passed', 'a tie goes with the chairman');
    // Only the chairman chooses who sits on the board.
    await denied(as('admin')('staff.save', { name: 'Someone', phone: '9812345670', role: 'board' }));
    await chair('staff.save', { name: 'Someone', phone: '9812345670', role: 'board' });
  });

  test('approvals: the limit decides who may say yes, and a discount reaches the bill', async () => {
    const { list } = await as('admin')('requests.list'), big = list.find((r: any) => r.kind === 'expense'), small = list.find((r: any) => r.kind === 'discount');
    assert.deepEqual([big.mine, small.mine], [false, true]); await denied(as('admin')('request.decide', { id: big.id, ok: true }));
    await as('chairman')('request.decide', { id: big.id, ok: true }); assert.equal((await find('expenses', { id: big.expense_id }))[0].status, 'recorded');
    const due = async () => (await as('billing')('bill', { visitId: small.visit_id })).bill.due, before = await due();
    await as('admin')('request.decide', { id: small.id, ok: true }); assert.equal(await due(), before - small.amount);
    await assert.rejects(as('admin')('request.decide', { id: small.id, ok: true }), /already decided/);
    await denied(as('admin')('limit.set', { amount: null }));
  });

  test('insurance: a policy saved at home is used at the desk, and the family answers the insurance desk', async () => {
    const pid = who.asha.hats[0].patientId, insurer = (await find('insurers', { name: 'Star Health and Allied Insurance' }))[0];
    await denied(as('nurse')('policy.save', { patientId: pid, insurer: 'X', number: '1', sumLeft: 1, roomCap: null, proportionate: false, copay: 0 }));
    const saved = await as('asha')('policy.save', { patientId: pid, insurerId: insurer.id, insurer: 'ignored', number: 'SG-9', sumLeft: 20000000, roomCap: null, proportionate: false, copay: 0 });
    assert.equal(saved.insurer, insurer.name);
    await denied(as('divya')('policy.list', { patientId: pid }));
    for (const v of await find('visits', { patient_id: pid, ended_at: null })) await db.tx(s => s.update('visits', v.id, { ended_at: T0, status: 'ended' }));
    const v = await as('reception')('visit.admit', { patientId: pid, bedId: await freeBed('general'), doctorId: who.meera.id, reason: 'Observation', policy: null, policyId: saved.id });
    const claim = async () => (await as('insurance')('claims.list')).claims.find((x: any) => x.visit.id === v.id);
    let cl = await claim(); assert.deepEqual(cl.missing, ['insurance_card', 'id_proof', 'doctor_letter']);
    await as('insurance')('claim.ask', { id: cl.id, text: '', kinds: ['insurance_card', 'id_proof'] });
    assert.deepEqual((await as('asha')('home', { patientId: pid })).claim.askKinds, ['insurance_card', 'id_proof']);
    const add = (kind: string) => as('asha')('docs.add', { patientId: pid, kind, mime: 'image/jpeg', data: '/9j/4AAQSkZJRg==' });
    await add('insurance_card'); assert.deepEqual((await as('asha')('home', { patientId: pid })).claim.askKinds, ['id_proof']);
    await add('id_proof'); cl = await claim(); assert.deepEqual([cl.ask, cl.missing], [null, ['doctor_letter']]);
    assert.ok((await find('tasks', { kind: 'papers_added', visit_id: v.id })).length);
  });

  test('doctor hours and leave: bookings follow them, and the desk is told to move people', async () => {
    const day = (n: number) => new Date(T0 + n * 86_400_000).toISOString().slice(0, 10), pid = who.suresh.hats[0].patientId, days = await as('suresh')('doctor.days', { doctorId: who.vikram.id });
    assert.deepEqual(days.slice(0, 4).map((d: any) => d.open), [false, true, false, true], 'Sunday off, then Monday and Wednesday');
    await assert.rejects(as('reception')('visit.book', { patientId: pid, doctorId: who.vikram.id, date: day(2), reason: '' }), /does not see patients/);
    await as('reception')('visit.book', { patientId: pid, doctorId: who.vikram.id, date: day(3), reason: '' });
    const l = await as('vikram')('leave.ask', { from: day(3), to: day(3) });
    await denied(as('vikram')('leave.decide', { id: l.id, ok: true }));
    await as('admin')('leave.decide', { id: l.id, ok: true });
    assert.equal((await find('tasks', { kind: 'rebook' })).length, 1);
    await assert.rejects(as('reception')('visit.book', { patientId: who.asha.hats[0].patientId, doctorId: who.vikram.id, date: day(3), reason: '' }), /away/);
    await denied(as('nurse')('rota.set', { userId: who.nurse.id, days: [day(1)], shift: 'night' }));
    await as('admin')('rota.set', { userId: who.nurse.id, days: [day(1)], shift: 'evening', area: 'Intensive care' });
    assert.equal((await as('nurse')('my.work')).shifts.find((x: any) => x.day === day(1)).area, 'Intensive care');
  });

  test('theatre: no overlap, all safety checks first, then the bill', async () => {
    const [v] = await find('visits', { reason: 'Pneumonia' }), day = new Date(T0).toISOString().slice(0, 10), book = (time: string, theatre = 'Theatre 2') => as('meera')('theatre.book', { visitId: v.id, theatre, code: 'dressing', day, time, minutes: 60 });
    await book('15:00'); const [op] = await find('operations', { visit_id: v.id });
    await assert.rejects(book('15:30')); await denied(as('reception')('theatre.day', { day }));
    await assert.rejects(as('nurse')('theatre.start', { id: op.id }));
    for (const check of ['identity', 'consent', 'site', 'allergies', 'fasting']) await as('nurse')('theatre.check', { id: op.id, check, on: true });
    const count = async () => (await find('charges', { visit_id: v.id })).length, n = await count();
    await as('nurse')('theatre.start', { id: op.id }); assert.equal(await count(), n); await as('nurse')('theatre.finish', { id: op.id }); assert.equal(await count(), n + 1);
  });

  test('a new hospital: from nothing to its first paid visit, with no wards or pharmacy', async () => {
    const fresh = new MemoryDatabase(), run = (a: string, i: object = {}, t: string | null = null) => dispatch(fresh, services, actions, a, i, t) as Promise<any>;
    await fresh.tx(s => s.insert('users', { id: 'boss', phone: '9000000001', name: 'Owner', role: 'admin', created_at: T0 }));
    const enter = async (phone: string) => (await run('demo.enter', { userId: (await fresh.tx(s => s.find('users', { phone })))[0].id })).token, admin = await enter('9000000001');
    assert.equal((await run('public.info')).ready, false);
    await assert.rejects(run('setup.finish', {}, admin), /hospital details/);
    await run('setup.save', { name: 'Green Clinic', kind: 'clinic', parts: ['lab'], departments: ['Children'], theatres: [], consultFee: 30000, approveAbove: null }, admin);
    await assert.rejects(run('setup.finish', {}, admin), /doctor/);
    assert.deepEqual(await run('tariff.add', { items: [{ label: 'Blood count', category: 'lab', price: 25000 }, { label: 'Amoxicillin 500 mg', category: 'medicine', price: 1000 }] }, admin), { added: 2, updated: 0 });
    const r = await run('staff.add', { people: [{ name: 'Dr A', phone: '9000000002', role: 'doctor', dept: 'Children' }, { name: 'Desk', phone: '9000000003', role: 'reception' }, { name: 'Bills', phone: '9000000004', role: 'billing' }, { name: 'Sneaky', phone: '9000000005', role: 'chairman' }] }, admin);
    assert.deepEqual(r, { added: 3, skipped: ['Sneaky'] });
    await run('setup.finish', {}, admin); const info = await run('public.info'); assert.deepEqual([info.hospital, info.ready, info.rooms.length], ['Green Clinic', true, 0]);
    const desk = await enter('9000000003'), doctor = await enter('9000000002'), bills = await enter('9000000004'), day = new Date(T0).toISOString().slice(0, 10);
    const p = await run('patient.create', { name: 'Baby K', phone: '9811111119', dob: '2024-01-01', sex: 'female', allergies: ['penicillin'] }, desk), v = await run('visit.book', { patientId: p.id, doctorId: info.doctors[0].id, date: day, reason: 'Fever' }, desk);
    await run('visit.arrive', { visitId: v.id }, desk); await run('opd.call', { visitId: v.id }, doctor);
    const med = (await run('catalog', {}, doctor)).find((x: any) => x.category === 'medicine'), order = { visitId: v.id, code: med.id, times: ['08:00'], days: 3 };
    assert.ok((await run('order.add', order, doctor)).allergy, 'the allergy is caught from the name alone');
    const { order: o } = await run('order.add', { ...order, allergyReason: 'Tolerated before' }, doctor); assert.deepEqual([o.status, o.details.outside], ['done', true], 'bought outside, so nobody waits for a pharmacy');
    assert.equal((await run('bill', { visitId: v.id }, bills)).bill.total, 30000);
    await run('pay.desk', { visitId: v.id, amount: 30000, method: 'cash', payer: 'Parent' }, bills);
    // Once there is a chairman, the limit is theirs.
    await run('staff.save', { name: 'Chair', phone: '9000000006', role: 'chairman' }, admin);
    await denied(run('setup.save', { name: 'Green Clinic', kind: 'clinic', parts: ['lab'], departments: [], theatres: [], consultFee: 30000, approveAbove: 100 }, admin));
  });

  test('blood bank: the wrong group, an old bag and a missing crossmatch are all refused', async () => {
    const [r] = await find('blood_requests', { status: 'open' }), p = (await find('patients', { id: r.patient_id }))[0], bags = await find('blood_bags', { status: 'in', part: r.part }), today = new Date(T0).toISOString().slice(0, 10);
    const good = bags.filter((b: any) => compatible(p.blood ?? 'B+', b.grp, r.part) && b.expiry > today), bad = bags.find((b: any) => !compatible(p.blood ?? 'B+', b.grp, r.part)), group = p.blood ?? 'B+', give = { id: r.id, group, bags: good.slice(0, r.units).map((b: any) => b.id), crossmatch: true };
    await denied(as('nurse')('blood.issue', give));
    await assert.rejects(as('lab')('blood.issue', { ...give, crossmatch: false }), /crossmatch/);
    await assert.rejects(as('lab')('blood.issue', { ...give, bags: [bad!.id] }), /does not suit/);
    await assert.rejects(as('lab')('blood.issue', { ...give, bags: good.slice(0, r.units + 1).map((b: any) => b.id) }), /asked for/);
    await db.tx(s => s.update('blood_bags', good[0]!.id, { expiry: '2026-12-01' }));
    await assert.rejects(as('lab')('blood.issue', give), /has expired/);
    await db.tx(s => s.update('blood_bags', good[0]!.id, { expiry: good[0]!.expiry }));
    assert.equal((await as('lab')('blood.issue', give)).billed, true);
    await assert.rejects(as('lab')('blood.issue', give), /already closed/);
    const other = group === 'O-' ? 'O+' : 'O-';
    const again = await db.tx(s => s.insert('blood_requests', { ...r, id: 'again', status: 'open', issued: null, done_at: null }));
    await assert.rejects(as('lab')('blood.issue', { ...give, id: again.id, group: other }), /The file says/);
  });

  test('salaries: the chairman decides, a decline opens the month, and people see only their own', async () => {
    const month = '2026-12', at = as('admin'), chair = as('chairman'), nurse = (await at('pay.month', { month })).list.find((x: any) => x.role === 'nurse');
    await denied(as('nurse')('pay.month', { month })); await denied(as('board')('pay.month', { month }));
    await at('pay.edit', { month, userId: nurse.userId, unpaidDays: 2, extra: 0, cut: 0 });
    const earned = nurse.basic - Math.round(nurse.basic * 2 / 31 / 100) * 100, half = Math.round(earned / 2), net = earned - Math.round(half * .12 / 100) * 100 - Math.ceil(half * .0075 / 100) * 100 - 200_00;
    assert.equal((await at('pay.month', { month })).list.find((x: any) => x.userId === nurse.userId).net, net);
    const mine = (await find('users', { role: 'admin' }))[0];
    await denied(at('pay.set', { userId: mine.id, pay: 99_000_00 })); await denied(at('pay.edit', { month, userId: mine.id, unpaidDays: 0, extra: 100, cut: 0 }));
    await assert.rejects(at('pay.close', { month: '2027-02' }), /not started/);
    const ask = async () => { assert.equal((await at('pay.close', { month })).waiting, true); return (await find('requests', { kind: 'salaries', status: 'open' }))[0].id; };
    let id = await ask();
    await denied(at('request.decide', { id, ok: true })); await assert.rejects(at('pay.paid', { month }), /not approved/);
    await chair('request.decide', { id, ok: false }); assert.equal((await at('pay.month', { month })).status, 'draft');
    id = await ask(); await chair('request.decide', { id, ok: true });
    await at('pay.paid', { month }); await assert.rejects(at('pay.paid', { month }), /not approved/);
    const slips = await as('nurse')('pay.mine'); assert.equal(slips[0].net, net); assert.ok(slips.every((s: any) => s.user_id === nurse.userId));
    const page = await as('nurse')('payslip.page', { id: slips[0].id }); assert.match(page.title, /^Payslip, /); assert.ok(page.html.includes('Lakshmi Prasad')); await denied(as('billing')('payslip.page', { id: slips[0].id }));
  });

  test('emergency: a bed first, the name later, and one file at the end', async () => {
    const desk = as('reception'), doc = who.meera.id, e = await desk('patient.emergency', { sex: 'male', age: 30, bedId: await freeBed('icu'), doctorId: doc, reason: 'Road accident' });
    assert.match((await as('meera')('chart', { visitId: e.visitId })).visit.patient.name, /Unknown man, about 30/);
    await as('nurse')('allergies.set', { visitId: e.visitId, allergies: ['latex'] });
    const real = await desk('patient.create', { name: 'Vijay More', phone: '9844444401', dob: '1996-03-04', sex: 'male', allergies: ['penicillin'] });
    await desk('patient.merge', { fromId: e.patientId, toId: real.id });
    const file = await desk('patient.get', { id: real.id }); assert.deepEqual(file.allergies.sort(), ['latex', 'penicillin']);
    assert.equal((await find('visits', { id: e.visitId }))[0].patient_id, real.id);
    assert.ok(!(await desk('patients.search', { q: e.uhid })).length, 'the emergency record is not offered again');
    await assert.rejects(desk('patient.merge', { fromId: real.id, toId: e.patientId }), /Only an emergency record/);
    const details = { id: real.id, name: 'Vijay More', phone: '9844444401', dob: '1996-03-04', sex: 'male' };
    await assert.rejects(desk('patient.update', { ...details, allergies: ['latex'] }), /Only a doctor or nurse/);
    await desk('patient.update', { ...details, name: 'Vijay S More', allergies: ['latex', 'penicillin', 'dust'] });
  });

  test('a hospital number that is taken is drawn again', async t => {
    const draws = [4242, 4242, 4243], real = crypto.getRandomValues.bind(crypto);
    t.mock.method(crypto, 'getRandomValues', (a: any) => a instanceof Uint32Array && draws.length ? (a[0] = draws.shift()!, a) : real(a));
    const add = (phone: string) => as('reception')('patient.create', { name: 'Same Number', phone, dob: '1990-01-01', sex: 'female', allergies: [] });
    await add('9844444411'); await add('9844444412'); t.mock.restoreAll();
    const rows = await find('patients', { name: 'Same Number' }); assert.deepEqual(rows.map((r: any) => r.uhid.slice(-5)).sort(), ['04242', '04243']);
  });

  test('work saved without internet is recorded once, at its own time, and not after a day', async () => {
    const v = (await find('visits', { kind: 'ipd', ended_at: null }))[0], send = (key: string, at: number, extra = {}) => dispatch(db, services, actions, 'vitals.add', { visitId: v.id, pulse: 77, ...extra }, tokens.nurse!, { key, at });
    const before = (await find('vitals', { visit_id: v.id })).length, at = clock - 2 * HOUR;
    await send('k1', at); await send('k1', at);
    const rows = await find('vitals', { visit_id: v.id }); assert.equal(rows.length, before + 1); assert.equal(rows.find((x: any) => x.pulse === 77)!.created_at, at);
    await denied(send('k2', clock - 25 * HOUR), 'too_late');
  });

  test('a quick pulse check does not hide a low oxygen reading', async () => {
    const v = (await find('visits', { kind: 'ipd', ended_at: null }))[0], nurse = as('nurse');
    await nurse('vitals.add', { visitId: v.id, spo2: 91 }); clock += 60_000; await nurse('vitals.add', { visitId: v.id, pulse: 80 });
    const row = (await nurse('care.list')).ipd.find((x: any) => x.id === v.id).vitals; assert.deepEqual([row.spo2, row.pulse], [91, 80]);
  });

  test('papers: someone who may only pay does not see what was tested', async () => {
    const v = (await find('visits', { kind: 'ipd', patient_id: who.asha.hats[0].patientId }))[0] ?? (await find('visits', { patient_id: who.asha.hats[0].patientId }))[0];
    await as('asha')('family.save', { patientId: v.patient_id, name: 'Payer', phone: '9844444402', relation: 'Friend', canMedical: false, canPay: true });
    const { demoCode } = await dispatch(db, services, actions, 'auth.request', { phone: '9844444402' }, null) as any; tokens.payer = (await dispatch(db, services, actions, 'auth.verify', { phone: '9844444402', code: demoCode }, null) as any).token;
    const bill = await as('payer')('paper.get', { visitId: v.id, kind: 'bill' }); assert.equal(bill.reason, null); assert.equal(bill.patient.dob, undefined);
const page = await as('payer')('paper.page', { visitId: v.id, kind: 'bill' }); assert.match(page.html, /^<!doctype html>/i); assert.ok(!page.html.includes(v.reason) && !/<script/i.test(page.html)); await denied(as('payer')('paper.page', { visitId: v.id, kind: 'doctor' }));
    await denied(as('payer')('paper.get', { visitId: v.id, kind: 'doctor' })); await denied(as('payer')('paper.get', { visitId: v.id, kind: 'reports' }));
  });

  test('a booking can be moved by the desk or the family, not by anyone else', async () => {
    const v = (await find('visits', { kind: 'opd', status: 'booked' })).find((x: any) => x.date > '2026-12-28')!, to = { visitId: v.id, doctorId: who.arjun.id, date: '' };
    const day = (await dispatch(db, services, actions, 'doctor.days', { doctorId: who.arjun.id }, tokens.reception!)) as any;
    to.date = (Array.isArray(day) ? day : day?.days ?? []).filter((d: any) => d.open && d.day > '2026-12-28').at(-1)?.day ?? '2027-01-06';
    await denied(as('support')('visit.rebook', to)); await denied(as('payer')('visit.rebook', to));
    const moved = await as('reception')('visit.rebook', to); assert.deepEqual([moved.date, moved.doctor_id], [to.date, who.arjun.id]);
    await assert.rejects(as('reception')('visit.rebook', { ...to, date: '2026-12-01' }), /next 30 days/);
  });

  test('changing a phone number keeps one staff record', async () => {
    const u = (await find('users', { role: 'support' }))[0], count = (await find('users', {})).length;
    await as('admin')('staff.save', { id: u.id, name: u.name, phone: '9844444403', role: 'support' });
    assert.equal((await find('users', {})).length, count); assert.equal((await find('users', { id: u.id }))[0].phone, '9844444403');
    await assert.rejects(as('admin')('staff.save', { id: u.id, name: u.name, phone: (await find('users', { role: 'lab' }))[0].phone, role: 'support' }), /already belongs/);
  });
});

describe('blood groups', () => {
  test('red cells', () => {
    assert.deepEqual(GROUPS.filter(g => compatible('O-', g, 'red')), ['O-']); assert.equal(GROUPS.filter(g => compatible('AB+', g, 'red')).length, 8);
    assert.deepEqual(GROUPS.filter(g => compatible('B+', g, 'red')), ['O-', 'O+', 'B-', 'B+']); assert.ok(!compatible('A-', 'A+', 'red'));
  });
  test('plasma runs the other way', () => { assert.ok(compatible('O+', 'AB+', 'plasma')); assert.ok(!compatible('AB+', 'O+', 'plasma')); });
});

describe('server', () => {
  test('http: with the website attached, an internal error is never shown', async () => {
    const db = new MemoryDatabase(); await db.tx(s => seed(s, T0));
    const broken: Services = { ...services, demo: false, sendCode: async () => { throw new Error('secret detail'); } };
    const app = await buildApp({ db: { ...db, tx: async fn => { if (boom) throw new Error('secret detail'); return db.tx(fn); } } as Database, services: broken, web: process.cwd() + '/assets' });
    let boom = false;
    const post = (action: string, payload: object) => app.inject({ method: 'POST', url: '/api/' + action, payload });
    const sms = await post('auth.request', { phone: '9811111112' });
    assert.equal(sms.statusCode, 502); assert.doesNotMatch(sms.body, /secret/);
    boom = true;
    const r = await post('public.info', {});
    assert.equal(r.statusCode, 500); assert.doesNotMatch(r.body, /secret/);
    await app.close();
  });
  test('a new job ends old sessions', async () => {
    const db = new MemoryDatabase(); await db.tx(s => seed(s, T0));
    const run = (a: string, i: object, t: string | null = null) => dispatch(db, services, actions, a, i, t) as Promise<any>;
    const people = await run('demo.people', {}), enter = async (n: string) => (await run('demo.enter', { userId: people.find((p: any) => p.name.startsWith(n)).id })).token;
    const admin = await enter('Imran'), asha = await enter('Asha'), me = await run('me', {}, asha);
    await run('staff.save', { name: me.name, phone: me.phone, role: 'nurse' }, admin);
    await assert.rejects(run('me', {}, asha), /sign in again/);
  });
  test('http: sign-in, errors, webhook signature, no double credit', async () => {
    clock = T0; const db = new MemoryDatabase(); await db.tx(s => seed(s, T0));
    const app = await buildApp({ db, services, webhookSecret: 'whsec' });
    const call = async (action: string, body: object, token?: string) => { const r = await app.inject({ method: 'POST', url: '/api/' + action, payload: body, headers: token ? { authorization: 'Bearer ' + token } : {} }); return { status: r.statusCode, body: r.json() }; };
    assert.equal((await call('me', {})).status, 401);
    const people = (await call('demo.people', {})).body, suresh = people.find((p: any) => p.name === 'Suresh Kumar');
    const { token } = (await call('demo.enter', { userId: suresh.id })).body;
    assert.equal((await call('auth.request', { phone: '123' }, token)).body.message, 'Enter a 10-digit mobile number');
    const visitId = (await call('home', { patientId: suresh.hats[0].patientId }, token)).body.visit.id;
    const before = (await call('bill', { visitId }, token)).body.bill.paid;
    await call('pay.start', { visitId, amount: 500, method: 'upi' }, token);
    const [p] = await db.tx(s => s.find('payments', { status: 'pending' }));
    const body = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: p.gateway_id, amount_paid: 500 } } } });
    const hook = (sig: string) => app.inject({ method: 'POST', url: '/webhooks/razorpay', payload: body, headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig } });
    assert.equal((await hook('0'.repeat(64))).statusCode, 401);
    const good = createHmac('sha256', 'whsec').update(body).digest('hex');
    await hook(good); await hook(good);
    assert.equal((await call('bill', { visitId }, token)).body.bill.paid, before + 500);
    await app.close();
  });
});

test('the sample hospital opens at any time of day, and on the last day of a month or year', async () => {
  const real = Date.now;
  try {
    for (const d of ['2026-12-31', '2027-01-01', '2028-02-29']) for (let q = 0; q < 96; q++) {
      const at = Date.parse(d + 'T00:00:00+05:30') + q * 15 * 60_000 + 1000; Date.now = () => at;
      await assert.doesNotReject(new MemoryDatabase().tx(async s => {
        await seed(s, at); const here = (await s.find('visits', { kind: 'opd' })).filter(v => ['arrived', 'with_doctor'].includes(v.status)); assert.equal(here.length, 4);
      }), `at ${new Date(at).toISOString()}`);
    }
  } finally { Date.now = real; }
});
