import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError, type OtherNow, type Others, type Services } from '../core/kernel';

/** Razorpay payment links: the app opens a web page to pay, so it works the same on phones and on the website. */
export function razorpay(keyId: string, secret: string, returnUrl?: string): NonNullable<Services['payments']> {
  return {
    mode: 'live',
    async createLink(p) {
      const res = await fetch('https://api.razorpay.com/v1/payment_links', {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(`${keyId}:${secret}`).toString('base64') },
        body: JSON.stringify({ amount: p.amount, currency: 'INR', reference_id: p.id, description: p.about, customer: { name: p.name, contact: '+91' + p.phone }, notify: { sms: false, email: false }, ...(returnUrl ? { callback_url: returnUrl, callback_method: 'get' } : {}) }),
      });
      if (!res.ok) throw new Error(`Razorpay answered ${res.status}`);
      const link = await res.json() as { id: string; short_url: string };
      return { gatewayId: link.id, url: link.short_url };
    },
  };
}
export const testPayments: NonNullable<Services['payments']> = { mode: 'test', createLink: async p => ({ gatewayId: 'test_' + p.id, url: null }) };

export function signatureOk(rawBody: Buffer | undefined, signature: unknown, secret: string) {
  if (!rawBody || typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signature, 'hex'), createHmac('sha256', secret).update(rawBody).digest());
}

/** Sends the login code through whichever SMS provider the hospital uses, as a small signed web request. */
export const smsBy = (url: string, token: string) => async (phone: string, code: string) => {
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ to: '+91' + phone, code }) });
  if (!res.ok) throw new Error(`SMS provider answered ${res.status}`);
};

/** Other hospitals that run SevaCare, written as "City Care=https://care.city.example, …". Only these addresses are ever asked. */
export function othersFrom(text: string | undefined, key?: string | null): Others | null {
  const all = (text ?? '').split(',').map(s => s.trim()).filter(Boolean).map((s, n) => {
    const cut = s.indexOf('='), name = s.slice(0, cut).trim(), url = new URL(s.slice(cut + 1).trim());
    if (cut < 1 || !name) throw new Error('Write each hospital as Name=https://address');
    if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') throw new Error(`${name} needs an https address`);
    return { id: 'h' + (n + 1), name, url: url.origin };
  });
  /** Emergencies cannot wait for a slow server, so these give up after four seconds. */
  const ask = async (id: string, action: string, body: object) => {
    const h = all.find(x => x.id === id)!, res = await fetch(`${h.url}/api/emergency.${action}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, key }) });
    if (!res.ok) throw new AppError('other', `${h.name} did not answer`, 502);
    return res.json() as Promise<any>;
  };
  let kept: { at: number; list: Promise<OtherNow[]> } | null = null;
  const words = (x: unknown) => (typeof x === 'string' ? x.slice(0, 200) : null), num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const emergencies = !key ? {} : {
    near() {
      if (!kept || Date.now() - kept.at > 20_000) kept = { at: Date.now(), list: Promise.all(all.map(h => ask(h.id, 'status', {}).then((s): OtherNow => ({ id: h.id, name: h.name, phone: words(s.phone), address: words(s.address), lat: num(s.lat), lng: num(s.lng), free: num(s.free) ?? 0, icu: num(s.icu) ?? 0 }), () => ({ id: h.id, name: h.name, quiet: true })))) };
      return kept.list;
    },
    send: (id: string, body: object) => ask(id, 'receive', body), follow: (id: string, ref: string) => ask(id, 'follow', { ref }), cancel: (id: string, ref: string) => ask(id, 'cancel', { ref }),
  };
  return all.length ? {
    ...emergencies,
    list: all.map(({ id, name }) => ({ id, name })),
    async open(id, code, by) {
      const h = all.find(x => x.id === id)!;
      const res = await fetch(`${h.url}/api/life.open`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, by }) })
        .catch(() => { throw new AppError('other', `${h.name} did not answer. Try again in a few minutes`, 502); });
      if (res.status === 404) throw new AppError('not_found', `This code does not work at ${h.name}. It may have ended. Get a new one there`, 404);
      if (!res.ok) throw new AppError('other', `${h.name} could not send the record. Try again in a few minutes`, 502);
      return res.json().catch(() => null);
    },
  } : null;
}
