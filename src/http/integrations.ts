import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Services } from '../core/kernel';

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

export function signatureOk(rawBody: Buffer, signature: unknown, secret: string) {
  const want = createHmac('sha256', secret).update(rawBody).digest('hex');
  return typeof signature === 'string' && signature.length === want.length && timingSafeEqual(Buffer.from(signature), Buffer.from(want));
}

/** Sends the login code through whichever SMS provider the hospital uses, as a small signed web request. */
export const smsBy = (url: string, token: string) => async (phone: string, code: string) => {
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ to: '+91' + phone, code }) });
  if (!res.ok) throw new Error(`SMS provider answered ${res.status}`);
};
