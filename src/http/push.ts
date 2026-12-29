import { readFileSync } from 'node:fs';
import { sentence } from '../core/actions/notices';
import { HOUR, type PushConfig } from '../core/kernel';
import type { Row } from '../core/schema';
import type { Database } from '../core/store';

export interface Message { token: string; platform: string; title: string; body: string; data: Record<string, string>; urgent: boolean }
/** Sends messages and answers, for each one, whether it arrived at Firebase and whether that phone is gone for good. */
export type Sender = (list: Message[]) => Promise<{ ok: boolean; gone: boolean }[]>;

/** Firebase Cloud Messaging, with the service account of the hospital's own project. */
export async function firebase(accountFile: string): Promise<Sender> {
  const { cert, initializeApp } = await import('firebase-admin/app'), { getMessaging } = await import('firebase-admin/messaging');
  const messaging = getMessaging(initializeApp({ credential: cert(JSON.parse(readFileSync(accountFile, 'utf8'))) }));
  return async list => (await messaging.sendEach(list.map(m => ({
    token: m.token, notification: { title: m.title, ...(m.body ? { body: m.body } : {}) }, data: m.data,
    ...(m.platform === 'android' ? { android: { priority: m.urgent ? 'high' as const : 'normal' as const, notification: { channelId: m.urgent ? 'urgent' : 'general' } } } : { webpush: { headers: { Urgency: m.urgent ? 'high' : 'normal' } } }),
  })))).responses.map(r => ({ ok: r.success, gone: ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(r.error?.code ?? '') }));
}

export function pushConfig(env: NodeJS.ProcessEnv): PushConfig | null {
  if (!env.FIREBASE_SERVICE_ACCOUNT) return null;
  const { FIREBASE_API_KEY: apiKey, FIREBASE_PROJECT_ID: projectId, FIREBASE_SENDER_ID: messagingSenderId } = env;
  if (!apiKey || !projectId || !messagingSenderId) throw new Error('Firebase needs FIREBASE_API_KEY, FIREBASE_PROJECT_ID and FIREBASE_SENDER_ID as well.');
  return { apiKey, projectId, messagingSenderId, webAppId: env.FIREBASE_WEB_APP_ID || null, androidAppId: env.FIREBASE_ANDROID_APP_ID || null, vapidKey: env.FIREBASE_VAPID_KEY || null };
}

/** Sends what is waiting. A notice is marked before it is sent, so a crash can lose one push but never repeats it. The list inside the app always has it. */
export function pusher(db: Database, send: Sender, now: () => number, log: (e: unknown) => void) {
  let busy = false, again = false;
  const round = async () => {
    const list = await db.tx(async s => {
      const out: Message[] = [];
      for (const n of await s.find('notices', { pushed_at: null }, { since: ['created_at', now() - HOUR], order: 'created_at', limit: 200 })) {
        await s.update('notices', n.id, { pushed_at: now() });
        const user = await s.get('users', n.user_id);
        for (const d of user?.active ? await s.find('devices', { user_id: n.user_id, active: true }) : []) {
          const session = await s.get('sessions', d.session_id);
          if (session && session.expires_at > now()) out.push({ token: d.token, platform: d.platform, ...sentence(n as Row, user!.lang), data: { path: n.path, patientId: n.patient_id ?? '', id: n.id }, urgent: n.urgent });
        }
      }
      return out;
    });
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500), results = await send(part), gone = part.filter((_, k) => results[k]?.gone).map(m => m.token);
      if (gone.length) await db.tx(async s => { for (const d of await s.find('devices', { token: gone })) await s.update('devices', d.id, { active: false }); });
    }
  };
  return async function flush() {
    if (busy) { again = true; return; }
    busy = true;
    try { do { again = false; await round(); } while (again); } catch (e) { log(e); } finally { busy = false; }
  };
}
