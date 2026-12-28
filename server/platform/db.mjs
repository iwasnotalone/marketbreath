import 'dotenv/config';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
const requestedMax = Number(process.env.PG_POOL_MAX?.trim() || 10);
const max = Number.isSafeInteger(requestedMax) ? Math.max(1, Math.min(10, requestedMax)) : 10;
export const pool = new pg.Pool({connectionString:process.env.DATABASE_URL, max, connectionTimeoutMillis:5000, statement_timeout:15000});
pool.on('error',error=>console.error(JSON.stringify({event:'database_connection_error',code:error.code})));
export async function transaction(fn, db=pool) {
  const client=await db.connect();
  try { await client.query('BEGIN'); const value=await fn(client); await client.query('COMMIT'); return value; }
  catch(error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
export async function migrate(db=pool) {
  await transaction(async client=>{
    await client.query("SELECT pg_advisory_xact_lock(72260401)");
    await client.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
    await client.query(await readFile(new URL('./billing-schema.sql',import.meta.url),'utf8'));
    await client.query("INSERT INTO app_migrations(name) VALUES('001-agent-stack') ON CONFLICT DO NOTHING");
    if(!(await client.query("SELECT 1 FROM app_migrations WHERE name='002-keyword'")).rowCount){
      await client.query(await readFile(new URL('./migrations/002-keyword.sql',import.meta.url),'utf8'));
      await client.query("INSERT INTO app_migrations(name) VALUES('002-keyword')");
    }
    if(!(await client.query("SELECT 1 FROM app_migrations WHERE name='003-rule-controls'")).rowCount){
      await client.query(await readFile(new URL('./migrations/003-rule-controls.sql',import.meta.url),'utf8'));
      await client.query("INSERT INTO app_migrations(name) VALUES('003-rule-controls')");
    }
    if(!(await client.query("SELECT 1 FROM app_migrations WHERE name='004-quota-defaults'")).rowCount){
      await client.query(await readFile(new URL('./migrations/004-quota-defaults.sql',import.meta.url),'utf8'));
      await client.query("INSERT INTO app_migrations(name) VALUES('004-quota-defaults')");
    }
  },db);
}
