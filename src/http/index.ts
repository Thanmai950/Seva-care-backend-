import { resolve } from 'node:path';
import type { Services } from '../core/kernel';
import { newId, zPhone } from '../core/kernel';
import { sampleOthers } from '../core/others';
import { seed } from '../core/seed';
import { buildApp } from './app';
import { othersFrom, razorpay, smsBy, testPayments } from './integrations';
import { firebase, pushConfig } from './push';
import { embedded, postgres } from './sql';

const env = process.env, live = env.NODE_ENV === 'production', demo = env.DEMO === '1';
const stop = (m: string): never => { console.error(m); process.exit(1); };

if (live && demo) stop('DEMO=1 lets anyone sign in without a code, so it cannot run with NODE_ENV=production.');
if (live && !env.DATABASE_URL) stop('Set DATABASE_URL to your PostgreSQL database.');
if (live && !(env.SMS_URL && env.SMS_TOKEN)) stop('Set SMS_URL and SMS_TOKEN so people can receive their login code.');
if (env.RAZORPAY_KEY_ID && !(env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET)) stop('Razorpay needs RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET as well.');

if (env.CONNECTED_KEY && env.CONNECTED_KEY.length < 24) stop('CONNECTED_KEY must have at least 24 characters. Make one with: openssl rand -hex 24');

if (live && !env.SMS_URL!.startsWith('https://')) stop('SMS_URL must start with https://, because login codes travel over it.');
if (env.PUBLIC_URL && live && !env.PUBLIC_URL.startsWith('https://')) stop('PUBLIC_URL must start with https://.');
const hops = Number(env.TRUST_PROXY || 0);
if (!Number.isInteger(hops) || hops < 0 || hops > 5) stop('TRUST_PROXY is the number of proxies in front of the server: 0, or 1 for most hospitals.');
if (!live && !demo) console.warn('NODE_ENV is not production: login codes are written to this log and online payment is off. Use this only to develop.');

const services: Services = {
  hospital: env.HOSPITAL_NAME ?? (demo ? 'Rekha Hospital' : 'Your hospital'), demo, now: Date.now,
  sendCode: env.SMS_URL ? smsBy(env.SMS_URL, env.SMS_TOKEN!) : async (phone, code) => console.log(`Login code for ${phone}: ${code}`),
  payments: env.RAZORPAY_KEY_ID ? razorpay(env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET!, env.PUBLIC_URL) : demo ? testPayments : null,
  linkKey: env.CONNECTED_KEY || null, push: pushConfig(env), others: env.CONNECTED_HOSPITALS ? othersFrom(env.CONNECTED_HOSPITALS, env.CONNECTED_KEY) : demo ? sampleOthers : null,
};
const push = env.FIREBASE_SERVICE_ACCOUNT ? await firebase(resolve(env.FIREBASE_SERVICE_ACCOUNT)) : null;
const db = env.DATABASE_URL ? await postgres(env.DATABASE_URL) : await embedded(resolve(env.DATA_DIR ?? '.data'));
if (demo) await db.tx(s => seed(s, Date.now()));
const first = env.FIRST_ADMIN_PHONE ? zPhone.safeParse(env.FIRST_ADMIN_PHONE) : null;
if (first && !first.success) stop('FIRST_ADMIN_PHONE must be a 10-digit Indian mobile number.');
if (first?.success) await db.tx(async s => {
  if (!(await s.find('users', { role: 'admin' })).length) await s.insert('users', { id: newId(), phone: first.data, name: 'Admin', role: 'admin', created_at: Date.now() });
});

const app = await buildApp({ db, services, webhookSecret: env.RAZORPAY_WEBHOOK_SECRET, web: resolve(env.WEB_DIR ?? 'website'), push, log: true, trustProxy: hops,
  origins: env.APP_ORIGINS?.split(',') ?? (live ? [] : ['http://localhost:4200']) });
await app.listen({ port: Number(env.PORT ?? 4000), host: env.HOST ?? '0.0.0.0' });
const clean = () => db.clean(Date.now()).catch(e => app.log.error(e));
void clean(); setInterval(clean, 6 * 3_600_000).unref();
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, async () => { await app.close(); await db.close(); process.exit(0); });
