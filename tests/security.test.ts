/** Attacks and mistakes that the server has to stand up to. */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { actions } from '../src/core';
import { dispatch, MIN, type Services } from '../src/core/kernel';
import { MemoryDatabase } from '../src/core/store';
import { buildApp, deviceOf } from '../src/http/app';
import { signatureOk } from '../src/http/integrations';
import { embedded } from '../src/http/sql';
import { hospital, refused } from './hospital';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
/** A real hospital, not the sample one: codes are random and sent by SMS. */
async function real() {
  const db = new MemoryDatabase(), sent: Record<string, string> = {}; let now = Date.parse('2027-01-02T10:00:00+05:30');
  const services: Services = { hospital: 'Test', demo: false, now: () => now, sendCode: async (p, c) => { sent[p] = c; }, payments: null };
  const call = (name: string, input: object = {}, token: string | null = null, device?: string) => dispatch(db, services, actions, name, input, token, undefined, device) as Promise<any>;
  const user = (phone: string, role: string | null, name = 'Kavya Reddy') => db.tx(s => s.insert('users', { id: phone, phone, name, role, created_at: now }));
  const enter = async (phone: string, device?: string) => { now += MIN; await call('auth.request', { phone }); return (await call('auth.verify', { phone, code: sent[phone] }, null, device)).token as string; };
  return { db, services, sent, call, user, enter, find: (t: any, w = {}) => db.tx(s => s.find(t, w)), later: (ms: number) => { now += ms; } };
}

test('signed-in devices: seen in a list, signed out one by one or all at once, and a new one is announced', async () => {
  const h = await real(); await h.user('9811111111', 'reception');
  const a = await h.enter('9811111111', 'Chrome on Windows'), b = await h.enter('9811111111', 'Chrome on Windows');
  assert.equal((await h.call('notices.list', {}, a)).unread, 0, 'a known device is not news');
  const c = await h.enter('9811111111', 'Firefox on Linux'), news = await h.call('notices.list', {}, a);
  assert.match(news.list[0].title, /Firefox on Linux/);
  const list = await h.call('me.devices', {}, a); assert.equal(list.length, 3); assert.ok(list[0].here); assert.ok(!JSON.stringify(list).includes(a), 'the list never holds a working token');
  await h.call('me.signOut', { id: list.find((x: any) => x.device === 'Firefox on Linux').id }, a);
  await refused(h.call('me', {}, c), 'signed_out'); await h.call('me', {}, b);
  assert.equal((await h.call('me.signOut', {}, a)).count, 1); await refused(h.call('me', {}, b), 'signed_out'); await h.call('me', {}, a);
  // Nobody can sign out somebody else.
  await h.user('9822222222', null); const other = await h.enter('9822222222'); await refused(h.call('me.signOut', { id: list[0].id }, other)); await h.call('me', {}, a);
});

test('passwords: nobody can find out who has an account, easy ones are refused, and a lock shows in Activity', async () => {
  const h = await real(); await h.user('9811111111', 'reception'); await h.user('9833333333', 'admin', 'Imran Sheikh');
  const t = await h.enter('9811111111');
  for (const password of ['Seva@123', 'password1', '12121212', '0123456789', 'kavya123', 'qwerty12', '9811111111a']) await refused(h.call('me.password', { password }, t), /easy to guess/);
  await h.call('me.password', { password: 'blue river 42' }, t);
  const nobody = await h.call('auth.password', { phone: '9899999999', password: 'x' });
  for (let i = 0; i < 7; i++) assert.deepEqual(await h.call('auth.password', { phone: '9811111111', password: 'no' + i }), nobody);
  assert.deepEqual(await h.call('auth.password', { phone: '9811111111', password: 'blue river 42' }), nobody, 'locked, and the answer does not say so');
  h.later(16 * MIN); assert.ok((await h.call('auth.password', { phone: '9811111111', password: 'blue river 42' })).token);
  const admin = await h.enter('9833333333'), seen = (await h.call('audit.list', {}, admin)).map((r: any) => r.action);
  assert.ok(seen.includes('sign_in_locked')); assert.ok(!seen.includes('sign_in_failed')); assert.ok((await h.call('audit.list', { signins: true }, admin)).some((r: any) => r.action === 'sign_in_failed'));
});

test('a staff phone number that changes hands does not take the old password or the old session along', async () => {
  const h = await real(); await h.user('9811111111', 'reception'); await h.user('9833333333', 'admin', 'Imran Sheikh');
  const t = await h.enter('9811111111'), admin = await h.enter('9833333333'); await h.call('me.password', { password: 'blue river 42' }, t);
  await h.call('staff.save', { id: '9811111111', name: 'Kavya Reddy', phone: '9844444444', role: 'reception' }, admin);
  await refused(h.call('me', {}, t), 'signed_out'); assert.ok((await h.call('auth.password', { phone: '9844444444', password: 'blue river 42' })).error);
  // Switched off and on again: the old phone stays signed out.
  const t2 = await h.enter('9844444444'); await h.call('staff.active', { id: '9811111111', active: false }, admin); await h.call('staff.active', { id: '9811111111', active: true }, admin); await refused(h.call('me', {}, t2), 'signed_out');
});

test('days that do not exist and births in the future are refused', async () => {
  const h = await hospital('2027-01-04T10:00'), desk = h.as('desk'), me = h.as('9876500009'), doctorId = await h.doctor('Dr Arjun Rao');
  const person = { name: 'Test', phone: '9876500009', sex: 'male', allergies: [] };
  await refused(desk('patient.create', { ...person, dob: '2020-02-30' }), /does not exist/); await refused(desk('patient.create', { ...person, dob: '2031-01-01' }), /date of birth/); await refused(me('patient.registerSelf', { name: 'Test', dob: '2031-01-01', sex: 'male' }), /date of birth/);
  const p = await me('patient.registerSelf', { name: 'Test', dob: '2000-02-29', sex: 'male' });
  await refused(me('visit.book', { patientId: p.id, doctorId, date: '2027-01-32' }), /does not exist/);
  await refused(desk('patient.update', { ...person, id: p.id, dob: '2031-01-01' }), /date of birth/);
});

test('one patient cannot fill the doctors’ days with bookings', async () => {
  const h = await hospital('2027-01-04T10:00'), me = h.as('9876500009'), doctors = await h.find('users', { role: 'doctor', active: true });
  const p = await me('patient.registerSelf', { name: 'Test', dob: '2000-02-29', sex: 'male' }); let made = 0, stop = '';
  for (let d = 5; d < 30 && !stop; d++) for (const doctor of doctors) await me('visit.book', { patientId: p.id, doctorId: doctor.id, date: `2027-01-${String(d).padStart(2, '0')}` }).then(() => made++, e => { if (/8 bookings/.test(e.message)) stop = e.message; });
  assert.equal(made, 8); assert.ok(stop);
});

test('an emergency file that is joined brings its health records, and is joined only once', async () => {
  const h = await hospital('2027-01-04T10:00'), desk = h.as('desk'), doctorId = await h.doctor('Dr Arjun Rao'), asha = (await h.one('patients', { name: 'Asha Menon' })).id;
  const e = await desk('patient.emergency', { sex: 'female', age: 36, bedId: await h.bed('general'), doctorId, reason: 'Fainted' });
  await h.as('arjun')('life.add', { patientId: e.patientId, day: '2026-12-01', kind: 'paper', title: 'Found in her bag', place: 'Other hospital' });
  await desk('patient.merge', { fromId: e.patientId, toId: asha });
  assert.ok((await h.as('asha')('life.list', { patientId: asha })).items.some((i: any) => i.title === 'Found in her bag'));
  await refused(desk('patient.merge', { fromId: e.patientId, toId: asha }), /already joined/);
  await refused(desk('visit.book', { patientId: e.patientId, doctorId, date: '2027-01-05' }), /joined/);
});

test('medicine strength is not a count, and family phone numbers stay with the patient', async () => {
  const h = await hospital('2027-01-04T10:00'), doctor = h.as('meera'), suresh = await h.one('patients', { name: 'Suresh Kumar' }), v = await h.one('visits', { patient_id: suresh.id, ended_at: null, kind: 'ipd' });
  const other = (await h.find('visits', { kind: 'ipd', ended_at: null })).find(x => x.id !== v.id && !x.locked_at && x.status === 'admitted')!;
  const { order } = await doctor('order.add', { visitId: other.id, code: 'para650', dose: '500 mg', times: ['09:00'], days: 2, food: 'after' });
  const need = (await h.as('pharmacy')('orders.list', {})).orders.find((o: any) => o.id === order.id); assert.equal(need.need, 2);
  const at = await h.find('attenders', { patient_id: suresh.id, active: true }), share = (n: string) => ({ attenderId: at.find(a => a.name.startsWith(n))!.id, amount: 100_00 });
  await h.as('suresh')('share.set', { visitId: v.id, shares: [share('Divya'), share('Arun')] });
  const phones = async (who: string) => (await h.as(who)('bill', { visitId: v.id })).shares.filter((s: any) => s.status === 'open').map((s: any) => s.phone);
  assert.deepEqual((await phones('suresh')).filter(Boolean).length, 2); assert.deepEqual((await phones('arun')).filter(Boolean), ['9000000014']);
});

test('only real pictures are stored', async () => {
  const h = await hospital('2027-01-04T10:00'), p = await h.one('patients', { name: 'Asha Menon' });
  const script = Buffer.from('<script>alert(1)</script>').toString('base64');
  await refused(h.as('asha')('docs.add', { patientId: p.id, kind: 'other', mime: 'image/png', data: script }), /not a photo/);
  await refused(h.as('asha')('life.add', { patientId: p.id, day: '2026-01-01', kind: 'paper', title: 'x', place: 'y', photo: { mime: 'image/jpeg', data: script } }), /not a photo/);
});

test('a code is sent, and a payment page made, once and only after the transaction is saved', async () => {
  const h = await real(); let tries = 0, sms = 0; await h.user('9811111111', null);
  // A database that has to start over twice, as PostgreSQL does when two people act at the same moment.
  const busy = { tx: async (fn: any) => { for (;;) { try { return await h.db.tx(async s => { const out = await fn(s); if (tries++ < 2) throw new Error('again'); return out; }); } catch (e: any) { if (e.message !== 'again') throw e; } } } };
  const services = { ...h.services, sendCode: async () => { sms++; } };
  await dispatch(busy, services, actions, 'auth.request', { phone: '9811111111' }, null); assert.equal(tries, 3); assert.equal(sms, 1);
  // When the provider is down the person is told, and nothing is left half done.
  const s = await hospital('2027-01-04T10:00'), v = await s.one('visits', { patient_id: (await s.one('patients', { name: 'Suresh Kumar' })).id, ended_at: null, kind: 'ipd' });
  s.services.payments = { mode: 'live', createLink: async () => { throw new Error('down'); } };
  await refused(s.as('suresh')('pay.start', { visitId: v.id, amount: 100_00, method: 'upi' }), 'payments_off'); assert.ok((await s.find('payments', { visit_id: v.id })).some(x => x.status === 'failed'));
});

test('the web server: signatures, sizes, limits, headers and the live line', async () => {
  const sign = (b: string) => createHmac('sha256', 'hook').update(b).digest('hex');
  assert.ok(signatureOk(Buffer.from('x'), sign('x'), 'hook')); for (const bad of [undefined, '', 'é'.repeat(64), 'z'.repeat(64), sign('y')]) assert.equal(signatureOk(Buffer.from('x'), bad, 'hook'), false); assert.equal(signatureOk(undefined, sign('x'), 'hook'), false);
  const h = await real(), app = await buildApp({ db: h.db, services: h.services, webhookSecret: 'hook', trustProxy: 1 });
  const post = (url: string, payload: any, headers = {}) => app.inject({ method: 'POST', url, payload, headers: { 'content-type': 'application/json', ...headers } });
  assert.equal((await post('/webhooks/razorpay', '{}', { 'x-razorpay-signature': 'é'.repeat(64) })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/webhooks/razorpay' })).statusCode, 401);
  const big = JSON.stringify({ phone: 'x'.repeat(400_000) }); assert.equal((await post('/api/auth.request', big)).statusCode, 413); assert.equal((await post('/api/docs.add', big)).statusCode !== 413, true);
  // A visitor who writes another address into X-Forwarded-For at each try is still counted as one: only the proxy's own entry counts.
  let last = 0; for (let i = 0; i < 25; i++) last = (await post('/api/auth.request', { phone: String(9700000000 + i) }, { 'x-forwarded-for': `10.1.1.${i}, 203.0.113.9` })).statusCode; assert.equal(last, 429);
  assert.equal((await post('/api/auth.request', { phone: '9700000099' }, { 'x-forwarded-for': '203.0.113.10' })).statusCode, 200, 'other people are not held up');
  const csp = String((await app.inject({ url: '/health', headers: { host: 'care.example.in' } })).headers['content-security-policy']); assert.match(csp, /connect-src 'self' ws:\/\/care\.example\.in wss:\/\/care\.example\.in;/); assert.match(csp, /form-action 'self'/); assert.ok(!/script-src|unsafe-eval/.test(csp));
  await app.listen({ port: 0, host: '127.0.0.1' }); const at = `127.0.0.1:${(app.server.address() as any).port}`; await h.user('9811111111', 'reception'); const token = await h.enter('9811111111');
  const open = (o: object) => new Promise<string>(done => { import('ws').then(({ default: WS }) => { const w = new WS(`ws://${at}/live`, o); w.on('open', () => w.send(token)); w.on('message', m => { w.close(); done(String(m)); }); w.on('close', () => done('closed')); w.on('error', () => done('closed')); }); });
  assert.equal(await open({ origin: 'https://evil.example' }), 'closed');
  const heard = open({ origin: `http://${at}` }); await new Promise(r => setTimeout(r, 300)); await fetch(`http://${at}/api/auth.logout`, { method: 'POST', headers: { authorization: `Bearer ${await h.enter('9811111111')}`, 'content-type': 'application/json', 'user-agent': CHROME }, body: '{}' });
  await fetch(`http://${at}/api/me.signOut`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' }); assert.equal(await heard, 'changed');
  await app.close();
});

test('devices are named the way people call them', () => {
  assert.equal(deviceOf(CHROME), 'Chrome on Windows'); assert.equal(deviceOf('SevaCare Android (OnePlus 15R) 4.0'), 'OnePlus 15R, SevaCare app'); assert.equal(deviceOf('SevaCare Android (<b>x</b>)'), 'bxb, SevaCare app'); assert.equal(deviceOf(undefined), null);
  assert.equal(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
});

test('old login codes, sessions and keys are removed, current ones stay', async () => {
  const db = await embedded(), now = Date.now(), DAY = 86_400_000;
  await db.tx(async s => {
    await s.insert('users', { id: 'u', phone: '9811111111', name: 'A', role: null, created_at: now });
    for (const [id, age] of [['old', 200], ['new', 0]] as const) { await s.insert('sessions', { id, user_id: 'u', created_at: now - age * DAY, expires_at: now - age * DAY + 30 * DAY }); await s.insert('devices', { id, user_id: 'u', session_id: id, token: id, platform: 'web', created_at: now }); await s.insert('otps', { id, phone: '9811111111', code_hash: 'x', expires_at: now, created_at: now - age * DAY }); await s.insert('once', { id, user_id: 'u', created_at: now - age * DAY }); }
  });
  await db.clean(now); for (const t of ['sessions', 'devices', 'otps', 'once'] as const) assert.deepEqual((await db.tx(s => s.find(t))).map(r => r.id), ['new'], t); await db.close();
});
