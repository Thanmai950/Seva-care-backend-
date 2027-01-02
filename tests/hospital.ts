/** A fresh sample hospital for one test, with a phone for each person in it. */
import assert from 'node:assert/strict';
import { actions } from '../src/core';
import { DAY, dayOf, dispatch, HOUR, MIN, type Services } from '../src/core/kernel';
import { seed } from '../src/core/seed';
import { MemoryDatabase } from '../src/core/store';
import { testPayments } from '../src/http/integrations';

export type Call = (action: string, input?: object) => Promise<any>;
export const PHONE: Record<string, string> = Object.fromEntries(['chairman', 'board', 'admin', 'meera', 'nurse', 'desk', 'billing', 'insurance', 'pharmacy', 'lab', 'support', 'suresh', 'divya', 'arun', 'asha', 'arjun', 'fathima', 'vikram', 'board2', 'board3', 'imaging', 'kiran', 'leela', 'driver', 'driver2', 'insurer', 'insurer2'].map((k, i) => [k, String(9000000001 + i)]));

/** One hospital on one day. `as('nurse')` is a phone in the nurse's hands; a number is anyone else's phone. */
export async function hospital(start: string) {
  const db = new MemoryDatabase(); let now = Date.parse(start + '+05:30'), since = 0; const tokens: Record<string, string> = {};
  const services: Services = { hospital: '', demo: true, now: () => now, sendCode: async () => {}, payments: testPayments };
  await db.tx(s => seed(s, now));
  const signIn = async (phone: string) => { await dispatch(db, services, actions, 'auth.request', { phone }, null); const r: any = await dispatch(db, services, actions, 'auth.verify', { phone, code: '123456' }, null); assert.ok(r.token, r.error); return r.token as string; };
  const as = (who: string): Call => async (action, input = {}) => dispatch(db, services, actions, action, input, tokens[who] ??= await signIn(PHONE[who] ?? who));
  const find = (t: any, w = {}) => db.tx(s => s.find(t, w)), one = async (t: any, w = {}) => { const [x] = await find(t, w); assert.ok(x, `no ${t} like ${JSON.stringify(w)}`); return x; };
  return {
    services, as, find, one, signIn, // Staff are signed out after twelve hours, so everyone signs in again for the next shift.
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
export const refused = (p: Promise<any>, why?: RegExp | string) => assert.rejects(p, (e: any) => { assert.ok(e.code, String(e.stack)); return !why || (typeof why === 'string' ? e.code === why : why.test(e.message)); });
