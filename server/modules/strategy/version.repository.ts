type Args = (string | null)[];
type Database =
  | {pg: {query(sql: string, args: Args): Promise<{rows: unknown[]}>}}
  | {sqlite: {exec(sql: string): void; prepare(sql: string): {all(...args: Args): unknown[]}}};
type Row = {id: string; parent_id: string | null; created_at: string; payload: string};
type Snapshot = {id: string; parentId: string | null; createdAt: string; payload: object};

const ddl=`CREATE TABLE IF NOT EXISTS ai_strategy_versions(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,parent_id TEXT,payload TEXT NOT NULL,created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS ai_strategy_owner ON ai_strategy_versions(owner_id,created_at)`;

function view(row: unknown) {
  const {payload,id,parent_id,created_at}=row as Row;
  return {...JSON.parse(payload) as Record<string,unknown>,id,parentId:parent_id,createdAt:created_at};
}

export async function createVersionRepository(db: Database) {
  if ('pg' in db) await db.pg.query(ddl,[]);
  else db.sqlite.exec(ddl);

  async function rows(sql: string, args: Args) {
    if ('sqlite' in db) return db.sqlite.prepare(sql).all(...args);
    let i=0;
    return (await db.pg.query(sql.replace(/[?]/g,()=>`$${++i}`),args)).rows;
  }

  return {
    async get(id: string, owner: string) {
      const [row]=await rows('SELECT * FROM ai_strategy_versions WHERE id=? AND owner_id=?',[id,owner]);
      return row ? view(row) : null;
    },
    async list(owner: string) {
      return (await rows('SELECT * FROM ai_strategy_versions WHERE owner_id=? ORDER BY created_at DESC LIMIT 100',[owner])).map(view);
    },
    async insert(owner: string, {id,parentId,payload,createdAt}: Snapshot) {
      await rows('INSERT INTO ai_strategy_versions(id,owner_id,parent_id,payload,created_at) VALUES(?,?,?,?,?) RETURNING id',
        [id,owner,parentId,JSON.stringify(payload),createdAt]);
    },
  };
}

export type VersionRepository = Awaited<ReturnType<typeof createVersionRepository>>;
