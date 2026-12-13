import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {authDb as db,requireAuth,protectWrite} from './auth.mjs';
import {knowledgeSchema,uuid} from './platform/schemas.mjs';

// Local authoring remains available before the asynchronous index stack is enabled.
db.exec(`CREATE TABLE IF NOT EXISTS rule_bases (
 id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,
 latest_version TEXT,created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rule_versions (
 id TEXT PRIMARY KEY,base_id TEXT NOT NULL REFERENCES rule_bases(id),number INTEGER NOT NULL,
 content TEXT NOT NULL,constraints_json TEXT NOT NULL,filename TEXT,created_at TEXT NOT NULL,
 UNIQUE(base_id,number)
); CREATE INDEX IF NOT EXISTS rule_bases_owner ON rule_bases(owner_id);`);
const columns=db.prepare('PRAGMA table_info(rule_bases)').all().map(c=>c.name);
if(!columns.includes('enabled'))db.exec('ALTER TABLE rule_bases ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
if(!columns.includes('deleted_at'))db.exec('ALTER TABLE rule_bases ADD COLUMN deleted_at TEXT');
const router=Router();router.use(requireAuth,protectWrite);
router.get('/',(req,res)=>res.json({bases:db.prepare(`SELECT b.*,NULL AS active_version,NULL AS active_number,v.number AS latest_number,'unindexed' AS latest_status,NULL AS latest_error,0 AS chunks FROM rule_bases b JOIN rule_versions v ON v.id=b.latest_version WHERE b.owner_id=? AND b.deleted_at IS NULL ORDER BY b.created_at DESC,b.id`).all(req.user.id).map(b=>({...b,enabled:Boolean(b.enabled)}))}));
router.get('/:id',(req,res)=>{
  if(!uuid.safeParse(req.params.id).success)return res.status(400).json({error:'方案编号无效'});
  const base=db.prepare('SELECT * FROM rule_bases WHERE id=? AND owner_id=? AND deleted_at IS NULL').get(req.params.id,req.user.id);
  if(!base)return res.status(404).json({error:'规则方案不存在'});
  const versions=db.prepare('SELECT * FROM rule_versions WHERE base_id=? ORDER BY number DESC').all(base.id).map(({constraints_json,...v})=>({...v,constraints:JSON.parse(constraints_json),status:'unindexed',retrieval_method:'keyword',tokenizer_version:null,error:null}));
  res.json({base:{...base,active_version:null},versions});
});
router.post('/:id/:action',(req,res)=>{
  if(!uuid.safeParse(req.params.id).success||!['state','delete'].includes(req.params.action))return res.status(400).json({error:'操作无效'});
  const remove=req.params.action==='delete';
  if(!remove&&typeof req.body?.enabled!=='boolean')return res.status(400).json({error:'enabled 必须是布尔值'});
  const result=remove?db.prepare('UPDATE rule_bases SET enabled=0,deleted_at=? WHERE id=? AND owner_id=? AND deleted_at IS NULL').run(new Date().toISOString(),req.params.id,req.user.id):db.prepare('UPDATE rule_bases SET enabled=? WHERE id=? AND owner_id=? AND deleted_at IS NULL').run(Number(req.body.enabled),req.params.id,req.user.id);
  if(!result.changes)return res.status(404).json({error:'规则方案不存在'});
  res.json({ok:true});
});
router.post('/',(req,res)=>{
  const parsed=knowledgeSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:parsed.error.issues.map(x=>x.message).join('；')});
  const body=parsed.data,baseId=body.baseId||randomUUID(),versionId=randomUUID(),now=new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try{
    if(body.baseId){if(!db.prepare('SELECT id FROM rule_bases WHERE id=? AND owner_id=? AND deleted_at IS NULL').get(baseId,req.user.id)){db.exec('ROLLBACK');return res.status(404).json({error:'规则方案不存在'});}}
    else db.prepare('INSERT INTO rule_bases(id,owner_id,title,created_at) VALUES(?,?,?,?)').run(baseId,req.user.id,body.title,now);
    const number=db.prepare('SELECT coalesce(max(number),0)+1 AS n FROM rule_versions WHERE base_id=?').get(baseId).n;
    db.prepare('INSERT INTO rule_versions VALUES(?,?,?,?,?,?,?)').run(versionId,baseId,number,body.content,JSON.stringify(body.constraints),body.filename||null,now);
    db.prepare('UPDATE rule_bases SET title=?,latest_version=? WHERE id=?').run(body.title,versionId,baseId);
    db.exec('COMMIT');res.status(201).json({baseId,versionId,number,task:null,indexing:'unavailable',message:'规则已保存，尚未建立索引。'});
  }catch(error){db.exec('ROLLBACK');console.error('Rule save failed',error.code);res.status(500).json({error:'保存失败，请重试'});}
});
export default router;
