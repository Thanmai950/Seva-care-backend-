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
const READS = /^(public\.|auth\.|demo\.|me$|home$|care$|care\.list|bill$|bill\.rooms|bills\.list|chart$|catalog$|beds$|desk\.today|patients\.search|claims\.list|orders\.list|tests\.list|samples\.list|forms\.list|report\.(get|page)|picture\.get|stock\.list|tasks\.list|board\.|staff\.list|setup\.get|reports\.|requests\.list|motions\.list|expenses\.list|my\.work|rota\.week|leaves\.list|doctor\.days|theatre\.day|policy\.list|blood\.stock|pay\.(month|mine|try|rules$)|insurer\.(claims|paper)|paper\.(get|page)|payslip\.|bookings\.list|insurers\.list|tariff\.list|audit\.|family\.list|docs\.(list|get)|pay\.status|life\.(list|shares|open)|pass\.|emergency\.(near|status|follow)|ambulance\.(mine|board)|trips\.mine|fleet\.get|notices\.list|push\.|device\.)/;

/** Requests where somebody could try many guesses. */
/** Emergency help that needs no sign-in. Many people behind one hospital's internet may ask at once, so it has its own, wider limit. */
const open = (req: any) => /^emergency\./.test(String(req.params?.action));
const tight = (req: any) => /^(auth\.|life\.(open|bring)$)/.test(String(req.params?.action));

export async function buildApp(o: { db: Database; services: Services; webhookSecret?: string; web?: string; origins?: string[]; log?: boolean; trustProxy?: boolean; push?: Sender | null }) {
  const app = Fastify({ logger: o.log ? { redact: ['req.headers.authorization'] } : false, bodyLimit: 4_500_000, trustProxy: o.trustProxy ?? false });
  const sockets = new Set<{ send(s: string): void }>();
  // Several changes close together become one message, so a busy hospital does not flood every screen.
  let soon: ReturnType<typeof setTimeout> | null = null;
  const push = o.push ? pusher(o.db, o.push, o.services.now, e => app.log.error(e)) : null;
  const changed = () => { soon ??= setTimeout(() => { soon = null; for (const s of sockets) s.send('changed'); push?.(); }, 400); };
  app.addHook('onClose', async () => { if (soon) clearTimeout(soon); });

  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as any).raw_ = body;
    try { done(null, body.length ? JSON.parse(body.toString()) : {}); } catch { done(Object.assign(new Error('Bad request'), { statusCode: 400 })); }
  });
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'permissions-policy': 'geolocation=(self), camera=(self), microphone=()', 'strict-transport-security': 'max-age=31536000',
      'content-security-policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:${o.push ? ' https://fcmregistrations.googleapis.com https://firebaseinstallations.googleapis.com' : ''}; object-src 'none'; frame-src 'self'; base-uri 'self'; frame-ancestors 'none'` });
    const origin = req.headers.origin;
    if (origin && o.origins?.includes(origin)) reply.headers({ 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type, x-once, x-at', vary: 'origin' });
    if (req.method === 'OPTIONS') return reply.code(204).send();
  });
  // Set before any route: routes added earlier would keep Fastify's own handler, which shows internal messages.
  app.setErrorHandler((e: any, req, reply) => {
    if (e instanceof AppError) return reply.code(e.status).send({ code: e.code, message: e.message });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ code: 'invalid', message: e.statusCode === 429 ? 'Too many requests. Wait a minute and try again' : 'The request could not be read' });
    req.log.error(e);
    return reply.code(500).send({ code: 'server', message: 'Something went wrong at the hospital’s server. Try again in a moment' });
  });
  await app.register(rateLimit, { max: 6000, timeWindow: '1 minute' });
  await app.register(websocket);

  app.get('/health', async () => ({ ok: true }));
  app.get('/live', { websocket: true }, socket => {
    // The message carries no data, only "something changed". The app then asks again with its own permissions.
    const timer = setTimeout(() => socket.close(), 10_000);
    socket.once('message', async (m: Buffer) => {
      const id = await sha(String(m));
      const ok = await o.db.tx(async db => { const s = await db.get('sessions', id); return !!s && s.expires_at > o.services.now(); }).catch(() => false);
      clearTimeout(timer);
      if (ok) sockets.add(socket); else socket.close();
    });
    socket.on('close', () => { clearTimeout(timer); sockets.delete(socket); });
  });

  app.post<{ Params: { action: string } }>('/api/:action', {
    config: { rateLimit: { max: (req: any) => tight(req) ? 60 : open(req) ? 600 : 6000, timeWindow: '1 minute', keyGenerator: (req: any) => req.ip + (tight(req) ? ':auth' : open(req) ? ':help' : '') } },
  }, async (req, reply) => {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? null;
    reply.header('cache-control', 'no-store');
    const key = String(req.headers['x-once'] ?? ''), at = Number(req.headers['x-at']), later = /^[\w-]{8,40}$/.test(key) && Number.isFinite(at) ? { key, at } : undefined;
    const out = await dispatch(o.db, o.services, actions, req.params.action, req.body, token, later);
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
