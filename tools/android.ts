/**
 * Writes the Kotlin files that must say the same as the server and the website: words, icons, first-day guides and names.
 * They go into the Android repository, cloned next to this one, or wherever ANDROID_REPO says.
 * Run `npm run android:shared` after changing any of them. With --check it only reports whether they are up to date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { faceNames, faceOf } from '../src/core/faces.ts';
import { roleName, roomName } from '../src/core/format.ts';
import { STAFF } from '../src/core/guide.ts';
import { icons } from '../src/core/icons.ts';
import { LATER } from '../src/core/later.ts';
import { words } from '../src/core/words.ts';

const q = (s: string) => JSON.stringify(s).replace(/\$/g, '\\$'), head = '// Made by tools/android.ts. Change the source there, then run: npm run android:shared\npackage com.sevacare.app.shared\n\n';
const list = (x: readonly string[]) => `listOf(${x.map(q).join(', ')})`;
const map = (name: string, type: string, x: Record<string, string>) => `val ${name}: Map<String, ${type}> = mapOf(\n${Object.entries(x).map(([k, v]) => `    ${q(k)} to ${v},`).join('\n')}\n)\n`;
const of = <V>(x: Record<string, V>, f: (v: V) => string) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, f(v)]));
const out: Record<string, string> = {
  'Words.kt': head + '/** Each sentence in English, Hindi, Kannada and Telugu, in that order. */\n' + map('WORDS', 'List<String>', of(words as Record<string, readonly string[]>, list)),
  'Icons.kt': head + '/** Line icons from Lucide (ISC licence), 24 by 24. */\n' + map('ICONS', 'List<String>', of(icons as Record<string, readonly string[]>, list)),
  'Names.kt': head + map('ROOM_NAME', 'String', of(roomName, q)) + '\n' + map('ROLE_NAME', 'String', of(roleName, q)) + '\n/** What each kind of staff should know on the first day. */\n' + map('STAFF_GUIDE', 'List<String>', of(STAFF, list)) + `\n/** Small bedside work that can wait for the internet. The server checks this list as well. */\nval CAN_WAIT: List<String> = ${list(LATER)}\n`,
  // Portraits of the invented people. They are only packed into the builds that offer the sample hospital.
  'faces.json': JSON.stringify(Object.fromEntries(faceNames.map(n => [n, faceOf(n)]))) + '\n',
};
const repo = process.env.ANDROID_REPO ?? '../Seva-care-android-';
let old = 0;
for (const [name, text] of Object.entries(out)) {
  const path = `${repo}/app/src/${name.endsWith('.kt') ? 'main/java/com/sevacare/app/shared' : 'sample/assets'}/${name}`;
  if (process.argv.includes('--check')) { let now = ''; try { now = readFileSync(path, 'utf8'); } catch { /* not made yet */ } if (now !== text) { console.error(`${name} is out of date`); old++; } } else writeFileSync(path, text);
}
if (old) { console.error('Run: npm run android:shared'); process.exit(1); }
