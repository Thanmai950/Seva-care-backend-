/** Packs the server's own rules and a sample hospital into one script, for the trial build of the Android app. Set ANDROID_REPO if it is not cloned next to this repository. */
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

await build({
  stdin: { resolveDir: 'src/core', loader: 'ts', contents: `
    import { actions } from './index'; import { dispatch, newId } from './kernel'; import { seed } from './seed'; import { sampleOthers } from './others'; import { MemoryDatabase } from './store';
    let db = new MemoryDatabase();
    const services: any = { hospital: 'Rekha Hospital', demo: true, now: Date.now, sendCode: async () => {}, payments: { mode: 'test', createLink: async (p: any) => ({ gatewayId: 'test_' + p.id, url: null }) }, others: sampleOthers };
    let ready: Promise<unknown> = db.tx(s => seed(s, Date.now()));
    async function empty() {
      db = new MemoryDatabase(); services.hospital = 'Your hospital'; const id = newId();
      await (ready = db.tx(s => s.insert('users', { id, phone: '9000000001', name: 'You, the administrator', role: 'admin', created_at: Date.now() })));
      return ((await dispatch(db, services, actions, 'demo.enter', { userId: id }, null)) as any).token;
    }
    /** Every answer is text: what was asked for, or what went wrong. */
    (globalThis as any).hospital = async (q: any): Promise<string> => {
      try { await ready; return JSON.stringify({ data: (q.empty ? await empty() : await dispatch(db, services, actions, q.action, q.input, q.token, q.later ?? undefined)) ?? {} }); }
      catch (e: any) { return JSON.stringify({ error: e?.code ? { code: e.code, message: e.message } : { code: 'server', message: 'Something went wrong. Try again' } }); }
    };` },
  // The app runs this on its own small engine, which has no Intl, crypto or text encoder. plain.js fills those in.
  banner: { js: readFileSync(new URL('./plain.js', import.meta.url), 'utf8') },
  bundle: true, format: 'iife', minify: true, target: 'es2020', outfile: (process.env.ANDROID_REPO ?? '../Seva-care-android-') + '/app/src/sample/assets/hospital.js', logLevel: 'warning',
});
