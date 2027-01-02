import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { indexes, schema, type Row, type Table } from '../core/schema';
import type { Database, FindOptions, Store, Where } from '../core/store';

type Query = (text: string, values?: unknown[]) => Promise<{ rows: Row[] }>;
pg.types.setTypeParser(20, Number); // bigint: every value here (paise, milliseconds) is far below 2^53

/** Table and column names only ever come from the schema; everything else is a bound parameter. */
const col = (t: Table, c: string) => { if (!Object.hasOwn(schema[t], c)) throw new Error(`Unknown column ${t}.${c}`); return `"${c}"`; };
const isJson = (t: Table, c: string) => (schema[t] as Row)[c].startsWith('jsonb');
const bind = (t: Table, c: string, v: unknown) => (isJson(t, c) && v != null ? JSON.stringify(v) : v ?? null);

function storeOn(query: Query): Store {
  return {
    async get(t, id) { return id ? (await query(`select * from ${t} where id = $1`, [id])).rows[0] ?? null : null; },
    async find(t: Table, where: Where = {}, o: FindOptions = {}) {
      const values: unknown[] = [];
      const parts = Object.entries(where).map(([c, v]) => v === null ? `${col(t, c)} is null` : (values.push(v), Array.isArray(v) ? `${col(t, c)} = any($${values.length})` : `${col(t, c)} = $${values.length}`));
      if (o.since) { values.push(o.since[1]); parts.push(`${col(t, o.since[0])} >= $${values.length}`); }
      if (o.like) { values.push(`%${o.like[1].replace(/[\\%_]/g, '\\$&')}%`); parts.push(`(${o.like[0].map(c => `${col(t, c)} ilike $${values.length}`).join(' or ')})`); }
      const sql = `select * from ${t}${parts.length ? ' where ' + parts.join(' and ') : ''}${o.order ? ` order by ${col(t, o.order)} ${o.desc ? 'desc' : 'asc'}, id` : ''}${o.limit ? ` limit ${Math.floor(o.limit)}` : ''}`;
      return (await query(sql, values)).rows;
    },
    async insert(t, row) {
      const keys = Object.keys(row).filter(k => row[k] !== undefined);
      return (await query(`insert into ${t} (${keys.map(k => col(t, k)).join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, keys.map(k => bind(t, k, row[k])))).rows[0];
    },
    async update(t, id, patch) {
      const keys = Object.keys(patch).filter(k => patch[k] !== undefined);
      const { rows } = await query(`update ${t} set ${keys.map((k, i) => `${col(t, k)} = $${i + 2}`).join(', ')} where id = $1 returning *`, [id, ...keys.map(k => bind(t, k, patch[k]))]);
      if (!rows[0]) throw new Error(`${t} ${id} not found`);
      return rows[0];
    },
  };
}

async function migrate(query: Query) {
  for (const [t, cols] of Object.entries(schema)) {
    await query(`create table if not exists ${t} (${Object.entries(cols).map(([c, spec]) => `"${c}" ${spec}`).join(', ')})`);
    for (const [c, spec] of Object.entries(cols)) if (c !== 'id') await query(`alter table ${t} add column if not exists "${c}" ${spec}`);
  }
  for (const i of indexes) await query(i);
}

/** Removes what nobody needs any more: used login codes, old sessions with their push addresses, and keys of work sent late. */
async function tidy(query: Query, now: number) {
  const DAY = 86_400_000;
  await query('delete from otps where created_at < $1', [now - DAY]);
  await query('delete from once where created_at < $1', [now - 3 * DAY]);
  await query('delete from devices where session_id in (select id from sessions where greatest(expires_at, created_at) < $1)', [now - 90 * DAY]);
  await query('delete from sessions where greatest(expires_at, created_at) < $1', [now - 90 * DAY]);
}

export type SqlDatabase = Database & { clean(now: number): Promise<void>; close(): Promise<void> };

/** PostgreSQL. Serializable transactions stop two people taking the same bed or paying the same share. */
export async function postgres(url: string): Promise<SqlDatabase> {
  const pool = new pg.Pool({ connectionString: url, max: 20 });
  await migrate((q, v) => pool.query(q, v as any[]));
  return {
    async tx(fn) {
      for (let attempt = 0; ; attempt++) {
        const client = await pool.connect();
        try {
          await client.query('begin isolation level serializable');
          // One connection runs one query at a time, even when an action asks for several at once.
          let last: Promise<unknown> = Promise.resolve();
          const out = await fn(storeOn((q, v) => { const r = last.then(() => client.query(q, v as any[])); last = r.catch(() => {}); return r; }));
          await client.query('commit');
          return out;
        } catch (e: any) {
          await client.query('rollback').catch(() => {});
          if (!['40001', '40P01', '23505'].includes(e.code) || attempt >= 6) throw e;
        } finally { client.release(); }
        await new Promise(r => setTimeout(r, Math.random() * 40 * (attempt + 1)));
      }
    },
    clean: now => tidy((q, v) => pool.query(q, v as any[]), now), close: () => pool.end(),
  };
}

/** The same database engine embedded in the server process, for trying things out with nothing to install. */
export async function embedded(dir?: string): Promise<SqlDatabase> {
  const db = await PGlite.create(dir);
  await migrate((q, v) => db.query<Row>(q, v as any[]));
  return { tx: fn => db.transaction(tx => fn(storeOn((q, v) => tx.query<Row>(q, v as any[])))), clean: now => tidy((q, v) => db.query<Row>(q, v as any[]), now), close: () => db.close() };
}
