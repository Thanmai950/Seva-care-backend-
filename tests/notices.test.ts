import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { actions } from '../src/core';
import { sentence } from '../src/core/actions/notices';
import { dispatch, HOUR, type Services } from '../src/core/kernel';
import { seed } from '../src/core/seed';
import { MemoryDatabase, type Database } from '../src/core/store';
import { words } from '../src/core/words';
import { pushConfig, pusher, type Message, type Sender } from '../src/http/push';
import { embedded, postgres } from '../src/http/sql';

const T0 = Date.parse('2026-12-27T06:30:00Z');
let clock = T0;
const services: Services = { hospital: 'Test', demo: true, now: () => clock, sendCode: async () => {}, payments: null as any };
const engines: [string, () => Promise<Database & { close?(): Promise<void> }>][] = [
  ['memory', async () => new MemoryDatabase()], ['embedded', () => embedded()],
  ...(process.env.TEST_DATABASE_URL_2 ? [['postgres', () => postgres(process.env.TEST_DATABASE_URL_2!)] as [string, () => Promise<any>]] : []),
];
const PHONE = 'phone-token-'.padEnd(40, 'x'), BROWSER = 'browser-token-'.padEnd(40, 'y');

for (const [engine, open] of engines) describe(`notifications on ${engine}`, () => {
  let db: Database & { close?(): Promise<void> }, sent: Message[] = [], gone: string[] = [];
  const tokens: Record<string, string> = {}, ids: Record<string, string> = {};
  const as = (name: string) => (action: string, input: object = {}): Promise<any> => dispatch(db, services, actions, action, input, tokens[name]);
  const send: Sender = async list => { sent.push(...list); return list.map(m => ({ ok: !gone.includes(m.token), gone: gone.includes(m.token) })); };
  const errors: unknown[] = [];
  let flush: () => Promise<void>;

  before(async () => {
    clock = T0; db = await open(); await db.tx(s => seed(s, T0)); flush = pusher(db, send, () => clock, e => errors.push(e));
    for (const p of await dispatch(db, services, actions, 'demo.people', {}, null) as any[]) {
      const role = p.hats[0].role, key = role === 'doctor' ? p.name.split(' ')[1].toLowerCase() : role ?? p.name.split(' ')[0].toLowerCase();
      ids[key] = p.id; tokens[key] = (await dispatch(db, services, actions, 'demo.enter', { userId: p.id }, null) as any).token;
    }
    // Start from an empty list, whatever the sample hospital had.
    for (const k of Object.keys(tokens)) await as(k)('notices.read');
    await db.tx(async s => { for (const n of await s.find('notices', { pushed_at: null })) await s.update('notices', n.id, { pushed_at: clock }); });
    clock += 1000;
  });
  after(() => db.close?.());
  const unread = async (k: string) => (await as(k)('notices.list')).list.filter((n: any) => !n.read);

  test('a call for help reaches the staff who do that work, not the person who asked', async () => {
    const [home] = (await as('asha')('me')).hats;
    await as('asha')('help.ask', { patientId: home.patientId, kind: 'water' });
    const [n] = await unread('support');
    assert.equal(n.path, 'tasks'); assert.match(n.title, /water/i);
    assert.equal((await unread('asha')).length, 0); assert.equal((await unread('billing')).length, 0);
  });
  test('the family hears that it is their turn to pay, and only those who may pay', async () => {
    const claim = (await as('insurance')('claims.list')).claims.find((c: any) => c.stage === 'final_sent');
    await as('insurance')('claim.approve', { id: claim.id, amount: 68000_00, reference: 'FA-1' });
    const list = await unread('divya');
    assert.ok(list.some((n: any) => n.path === 'bill' && n.patientId === claim.visit.patient.id));
  });
  test('messages for the lock screen say nothing about health', async () => {
    const all = await db.tx(s => s.find('notices'));
    const text = all.map(n => { const s = sentence(n, 'en'); return `${s.title} ${s.body}`; }).join('\n');
    assert.doesNotMatch(text, /append|sugar|metformin|penicillin|fever|allerg/i);
  });
  test('every message exists in all four languages', () => {
    for (const [k, v] of Object.entries(words)) if (k.startsWith('n_')) assert.equal((v as readonly string[]).filter(Boolean).length, 4, k);
  });
  test('a registered phone gets the push once, in the person’s language', async () => {
    await as('support')('device.save', { token: PHONE, platform: 'android' }); await as('divya')('device.save', { token: BROWSER, platform: 'web' });
    await as('support')('me.lang', { lang: 'kn' });
    await flush(); const first = sent.length; await flush();
    assert.equal(sent.length, first, 'nothing is sent twice'); assert.deepEqual(errors, []);
    const m = sent.find(x => x.token === PHONE)!; assert.match(m.title, /[\u0C80-\u0CFF]/); assert.equal(m.data.path, 'tasks'); assert.equal(m.platform, 'android');
    assert.ok(sent.some(x => x.token === BROWSER && x.data.path === 'bill'));
  });
  const task = () => db.tx(async s => { await s.insert('notices', { id: crypto.randomUUID(), user_id: ids.support, word: 'n_vote', vars: {}, patient_id: null, path: 'tasks', urgent: false, created_at: clock }); });
  test('a shared phone belongs to whoever signed in last', async () => {
    await as('nurse')('device.save', { token: PHONE, platform: 'android' }); sent = []; await task(); await flush(); assert.equal(sent.length, 0);
    await as('support')('device.save', { token: PHONE, platform: 'android' }); await task(); await flush(); assert.equal(sent.length, 1);
  });
  test('phones that uninstalled the app are dropped', async () => {
    gone = [PHONE]; sent = []; await task(); await flush(); assert.equal(sent.length, 1);
    await task(); await flush(); assert.equal(sent.length, 1); gone = [];
  });
  test('nothing is pushed after signing out, or when it is more than an hour old', async () => {
    await as('support')('device.save', { token: PHONE, platform: 'android' }); sent = []; await task(); clock += HOUR + 1000; await flush(); assert.equal(sent.length, 0);
    await as('support')('auth.logout'); await task(); await flush(); assert.equal(sent.length, 0);
  });
  test('a failure at Firebase is noted and never stops the hospital', async () => {
    const seen: unknown[] = [], bad = pusher(db, async () => { throw new Error('Firebase is down'); }, () => clock, e => seen.push(e));
    await db.tx(s => s.insert('notices', { id: crypto.randomUUID(), user_id: ids.divya, word: 'n_vote', vars: {}, patient_id: null, path: 'home', urgent: false, created_at: clock })); await bad(); assert.equal(seen.length, 1);
  });
  test('people see and mark only their own', async () => {
    const [n] = await unread('divya'); assert.ok(n); await as('asha')('notices.read', { id: n.id }); assert.ok((await unread('divya')).some((x: any) => x.id === n.id));
    await as('divya')('notices.read', { id: n.id }); assert.ok(!(await unread('divya')).some((x: any) => x.id === n.id));
  });
});

test('Firebase settings: off by default, and incomplete settings stop the server', () => {
  assert.equal(pushConfig({}), null); assert.throws(() => pushConfig({ FIREBASE_SERVICE_ACCOUNT: 'x.json' }), /FIREBASE_API_KEY/);
  assert.deepEqual(pushConfig({ FIREBASE_SERVICE_ACCOUNT: 'x', FIREBASE_API_KEY: 'k', FIREBASE_PROJECT_ID: 'p', FIREBASE_SENDER_ID: '1' }), { apiKey: 'k', projectId: 'p', messagingSenderId: '1', webAppId: null, androidAppId: null, vapidKey: null });
});
