/** What comes off a salary by law, and the way from the month's figures to PF, ESI and tax being paid. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NO_RULES, PAY_RULES, workOut, yearTax } from '../src/core/salary';
import { hospital, refused } from './hospital';

const plain = (basic: number, x = {}) => ({ basic: basic * 100, unpaid_days: 0, extra: 0, cut: 0, ...x });
const rupees = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v / 100]));

test('income tax for a year: nothing up to 12 lakh, no jump just above it, then the slabs', () => {
  assert.equal(yearTax(1275000), 0);
  assert.equal(yearTax(1285000), 10400, 'only what is above 12 lakh, and cess');
  assert.equal(yearTax(1680000), Math.round((20000 + 40000 + 60000 + 1000) * 1.04));
  assert.equal(yearTax(3075000), Math.round((20000 + 40000 + 60000 + 80000 + 100000 + 180000) * 1.04));
});
test('PF, ESI and professional tax for a small, a middle and a high salary', () => {
  assert.deepEqual(rupees(workOut(PAY_RULES, '2026-12', 31, plain(18000))), { unpaid: 0, gross: 18000, pf: 1080, esi: 68, pt: 0, tax: 0, er_pf: 1080, er_esi: 293, net: 16852 });
  assert.deepEqual(rupees(workOut(PAY_RULES, '2026-12', 31, plain(72000))), { unpaid: 0, gross: 72000, pf: 3000, esi: 0, pt: 200, tax: 0, er_pf: 3000, er_esi: 0, net: 68800 });
  const doctor = workOut(PAY_RULES, '2027-02', 28, plain(140000)); assert.equal(doctor.pt, 300_00); assert.equal(doctor.tax, Math.round(yearTax(1680000) / 12) * 100);
});
test('unpaid days, additions, cuts and the accountant’s own tax figure', () => {
  const x = workOut(PAY_RULES, '2026-06', 30, plain(30000, { unpaid_days: 3, extra: 2000_00, cut: 500_00, tax_set: 700_00 }));
  assert.deepEqual(rupees(x), { unpaid: 3000, gross: 29000, pf: 1620, esi: 102, pt: 200, tax: 700, er_pf: 1620, er_esi: 439, net: 25878 + 0 });
  assert.equal(workOut(NO_RULES, '2026-06', 30, plain(30000)).net, 30000_00, 'nothing comes off until a hospital switches it on');
});
test('a month of salaries: rules, live figures, the chairman, payslips, then PF, ESI and tax', async () => {
  const h = await hospital('2026-12-28T10:00:00'), admin = h.as('admin'), month = '2026-12', nurse = await h.one('users', { role: 'nurse' });
  for (const who of ['nurse', 'billing', 'insurance', 'insurer', 'suresh', 'board']) { await refused(h.as(who)('pay.rules')); await refused(h.as(who)('pay.dues', { month })); }
  await refused(h.as('chairman')('pay.rules.save', { ...PAY_RULES }), 'forbidden');
  const live = await admin('pay.try', { month, userId: nurse.id, unpaidDays: 1, extra: 1000_00, cut: 0 });
  await admin('pay.edit', { month, userId: nurse.id, unpaidDays: 1, extra: 1000_00, cut: 0 });
  const got = await admin('pay.month', { month }), row = got.list.find((x: any) => x.userId === nurse.id); assert.equal(row.net, live.net); assert.equal(row.net, row.basic - live.unpaid + 1000_00 - row.pf - row.esi - row.pt - row.tax);
  assert.equal(got.dues.total, got.list.reduce((n: number, x: any) => n + x.pf + x.er_pf + x.esi + x.er_esi + x.pt + x.tax, 0));
  await admin('pay.close', { month }); await refused(admin('pay.dues', { month }), /Pay the salaries first/);
  const ask = await h.one('requests', { kind: 'salaries', status: 'open' }); assert.match(ask.reason, /PF, ESI and tax/); await h.as('chairman')('request.decide', { id: ask.id, ok: true });
  // A change of rules after the chairman has approved does not touch the approved figures.
  await admin('pay.rules.save', { ...NO_RULES }); await admin('pay.paid', { month });
  const [slip] = await h.as('nurse')('pay.mine'); assert.equal(slip.net, row.net);
  const page = (await h.as('nurse')('payslip.page', { id: slip.id })).html; for (const word of ['Provident fund', 'Professional tax', 'Added by the hospital']) assert.ok(page.includes(word), word);
  await admin('pay.dues', { month }); await refused(admin('pay.dues', { month }), /already/);
  assert.equal((await h.one('expenses', { payee: `PF, ESI and tax for ${month}` })).amount, got.dues.total);
});
