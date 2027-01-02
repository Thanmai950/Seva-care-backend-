import rateLimit from '@fastify/rate-limit';
import files from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { existsSync } from 'node:fs';
import { actions } from '../core';
import { AppError, dispatch, sha, type Services } from '../core/kernel';
import { settlePayment } from '../core/actions/patient';
import { tell, watch } from '../core/notify';
import type { Database } from '../core/store';
import { signatureOk } from './integrations';
import { pusher, type Sender } from './push';

/** Requests that only read. Everything else tells open screens to refresh. */
const READS = /^(public\.|auth\.|demo\.|me$|home$|care$|care\.list|bill$|bill\.rooms|bills\.list|chart$|catalog$|beds$|desk\.today|patients\.search|claims\.list|orders\.list|tests\.list|samples\.list|forms\.list|report\.(get|page)|picture\.get|stock\.list|tasks\.list|board\.|staff\.list|setup\.get|reports\.|requests\.list|motions\.list|expenses\.list|my\.work|me\.devices|rota\.week|leaves\.list|doctor\.days|theatre\.day|policy\.list|blood\.stock|pay\.(month|mine|try|rules$)|insurer\.(claims|paper)|paper\.(get|page)|payslip\.|bookings\.list|insurers\.list|tariff\.list|audit\.|family\.list|docs\.(list|get)|pay\.status|life\.(list|shares|open)|pass\.|emergency\.(near|status|follow)|ambulance\.(mine|board)|trips\.mine|fleet\.get|notices\.list|push\.|device\.)/;

/** Only these carry a photo. Everything else is a small form, so a large body is refused early. */
const PHOTOS = /^(docs\.add|life\.add|picture\.add)$/, SMALL = 300_000;
/** Emergency help that needs no sign-in. Many people behind one hospital's internet may ask at once, so it has its own, wider limit. */
const open = (req: any) => /^emergency\./.test(String(req.params?.action));
/** Requests where somebody could try many guesses. */
const tight = (req: any) => /^(auth\.|life\.(open|bring)$)/.test(String(req.params?.action));
/** Each of these sends an SMS that the hospital pays for, so one address may ask for only a few a minute. */
const codes = (req: any) => String(req.params?.action) === 'auth.request';
const hostOf = (origin: string) => { try { return new URL(origin).host; } catch { return null; } };
/** Older Safari does not count the site's own WebSocket as 'self', so it is named. */
const ownSocket = (host: string | undefined) => (host && /^[\w.:[\]-]+$/.test(host) ? ` ws://${host} wss://${host}` : '');
/** What a person would call this device. Kept short, and never more than what the browser says about itself. */
export function deviceOf(agent: string | undefined): string | null {
  const a = agent ?? '', app = /^SevaCare Android \(([^)]{1,40})\)/.exec(a);
  if (app) return `${app[1].replace(/[^\w .+-]/g, '')}, SevaCare app`;
  const on = /iPhone/.test(a) ? 'iPhone' : /iPad/.test(a) ? 'iPad' : /Android/.test(a) ? 'Android' : /Windows/.test(a) ? 'Windows' : /CrOS/.test(a) ? 'Chromebook' : /Mac OS X/.test(a) ? 'Mac' : /Linux/.test(a) ? 'Linux' : null;
  const by = /Edg/.test(a) ? 'Edge' : /OPR\//.test(a) ? 'Opera' : /SamsungBrowser/.test(a) ? 'Samsung Internet' : /Firefox|FxiOS/.test(a) ? 'Firefox' : /Chrome|CriOS/.test(a) ? 'Chrome' : /Safari/.test(a) ? 'Safari' : null;
  return by && on ? `${by} on ${on}` : on ?? (a ? 'Another app' : null);
}

export async function buildApp(o: { db: Database; services: Services; webhookSecret?: string; web?: string; origins?: string[]; log?: boolean; /** How many proxies stand in front. Only what they add to X-Forwarded-For is believed, never what a visitor wrote there. */ trustProxy?: number; push?: Sender | null }) {
  const app = Fastify({ logger: o.log ? { redact: ['req.headers.authorization'] } : false, bodyLimit: 4_500_000, trustProxy: o.trustProxy ? (_address, hop) => hop < o.trustProxy! : false, requestTimeout: 60_000 });
  const sockets = new Map<{ send(s: string): void; close(): void }, string>();
  // Several changes close together become one message, so a busy hospital does not flood every screen.
  let soon: ReturnType<typeof setTimeout> | null = null;
  const push = o.push ? pusher(o.db, o.push, o.services.now, e => app.log.error(e)) : null;
  const changed = () => { soon ??= setTimeout(() => { soon = null; for (const s of sockets.keys()) s.send('changed'); push?.(); }, 400); };
  // Someone who signed out, or was switched off, stops hearing that something changed.
  const live = (id: string) => o.db.tx(async db => { const s = await db.get('sessions', id); return !!s && s.expires_at > o.services.now() && !!(await db.get('users', s.user_id))?.active; }).catch(() => false);
  const check = setInterval(async () => { for (const [s, id] of [...sockets]) if (!await live(id)) s.close(); }, 5 * 60_000); check.unref();
  app.addHook('onClose', async () => { if (soon) clearTimeout(soon); clearInterval(check); });

  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    // Only photos need a large body.
    if (body.length > SMALL && !PHOTOS.test(String((req.params as any)?.action))) return done(Object.assign(new Error('Too large'), { statusCode: 413 }));
    (req as any).raw_ = body;
    try { done(null, body.length ? JSON.parse(body.toString()) : {}); } catch { done(Object.assign(new Error('Bad request'), { statusCode: 400 })); }
  });
  app.addHook('onRequest', async (req, reply) => {
    if (Number(req.headers['content-length']) > SMALL && !PHOTOS.test(String((req.params as any)?.action))) return reply.code(413).send({ code: 'invalid', message: 'This is too large to send' });
    reply.headers({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'x-permitted-cross-domain-policies': 'none', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': o.origins?.length ? 'cross-origin' : 'same-origin', 'referrer-policy': 'no-referrer', 'permissions-policy': 'geolocation=(self), camera=(self), microphone=(), payment=(), usb=(), browsing-topics=()', 'strict-transport-security': 'max-age=31536000',
      'content-security-policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; form-action 'self'; connect-src 'self'${ownSocket(req.headers.host)}${o.push ? ' https://fcmregistrations.googleapis.com https://firebaseinstallations.googleapis.com' : ''}; object-src 'none'; frame-src 'self'; base-uri 'self'; frame-ancestors 'none'` });
    const origin = req.headers.origin;
    if (origin && o.origins?.includes(origin)) reply.headers({ 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type, x-once, x-at', vary: 'origin' });
    if (req.method === 'OPTIONS') return reply.code(204).send();
  });
  // Set before any route: routes added earlier would keep Fastify's own handler, which shows internal messages.
  app.setErrorHandler((e: any, req, reply) => {
    if (e instanceof AppError) return reply.code(e.status).send({ code: e.code, message: e.message });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ code: 'invalid', message: e.statusCode === 429 ? 'Too many requests. Wait a minute and try again' : e.statusCode === 413 ? 'This is too large to send' : 'The request could not be read' });
    req.log.error(e);
    return reply.code(500).send({ code: 'server', message: 'Something went wrong at the hospital’s server. Try again in a moment' });
  });
  await app.register(rateLimit, { max: 6000, timeWindow: '1 minute' });
  await app.register(websocket, { options: { maxPayload: 1024 } });

  app.get('/health', async () => ({ ok: true }));
  app.get('/live', { websocket: true }, (socket, req) => {
    // Another website cannot listen in from a visitor's browser. Apps send no origin.
    const from = req.headers.origin;
    if (from && !o.origins?.includes(from) && hostOf(from) !== req.headers.host) return socket.close();
    if (sockets.size >= 5000) return socket.close();
    // The message carries no data, only "something changed". The app then asks again with its own permissions.
    const timer = setTimeout(() => socket.close(), 10_000);
    socket.once('message', async (m: Buffer) => {
      const id = await sha(String(m));
      const ok = await live(id);
      clearTimeout(timer);
      if (ok && socket.readyState === 1) sockets.set(socket, id); else socket.close();
    });
    socket.on('close', () => { clearTimeout(timer); sockets.delete(socket); });
  });

  app.post<{ Params: { action: string } }>('/api/:action', {
    config: { rateLimit: { max: (req: any) => codes(req) && !o.services.demo ? 20 : tight(req) ? 60 : open(req) ? 600 : 6000, timeWindow: '1 minute', keyGenerator: (req: any) => req.ip + (codes(req) ? ':code' : tight(req) ? ':auth' : open(req) ? ':help' : '') } },
  }, async (req, reply) => {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? null;
    reply.header('cache-control', 'no-store');
    const key = String(req.headers['x-once'] ?? ''), at = Number(req.headers['x-at']), later = /^[\w-]{8,40}$/.test(key) && Number.isFinite(at) ? { key, at } : undefined;
    const out = await dispatch(o.db, o.services, actions, req.params.action, req.body, token, later, deviceOf(req.headers['user-agent']));
    if (!READS.test(req.params.action)) changed();
    return out ?? {};
  });

  if (o.webhookSecret) app.post('/webhooks/razorpay', async (req, reply) => {
    if (!signatureOk((req as any).raw_, req.headers['x-razorpay-signature'], o.webhookSecret!)) return reply.code(401).send({ message: 'Bad signature' });
    const e = req.body as any, link = e?.payload?.payment_link?.entity;
    if (e?.event !== 'payment_link.paid' || !link) return {};
    await o.db.tx(async db => {
      const [p] = await db.find('payments', { gateway_id: link.id });
      if (!p) return;
      if (link.amount_paid !== p.amount) { req.log.error({ payment: p.id }, 'Paid amount does not match'); return; }
      const { store, writes } = watch(db), ctx = { db: store, now: o.services.now(), user: null, token: null, services: o.services };
      await settlePayment({ ...ctx, user: await db.get('users', p.user_id) }, p);
      await tell({ ...ctx, db }, writes);
    });
    changed();
    return {};
  });

  if (o.web && existsSync(o.web)) {
    await app.register(files, { root: o.web });
    app.setNotFoundHandler((req, reply) => req.method === 'GET' && !req.url.startsWith('/api') && !/\.\w+(\?|$)/.test(req.url) ? reply.sendFile('index.html') : reply.code(404).send({ message: 'Not found' }));
  }
  return app;
}
