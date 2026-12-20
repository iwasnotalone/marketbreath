import {registerRecall} from './recall.mjs';
import {assert} from './config.mjs';

const empty={text:'',updatedAt:null};
export async function readMemory(db,owner){
  return (await db.query('SELECT body AS text,updated_at AS "updatedAt" FROM research_memory WHERE owner_id=$1',[owner])).rows[0]??empty;
}

export function registerMemory(router,db){
  registerRecall(router,db);
  router.use('/memory',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  router.get('/memory',async(req,res)=>res.json(await readMemory(db,req.user.id)));
  router.put('/memory',async(req,res)=>{
    const text=typeof req.body?.text==='string'?req.body.text.trim():'';
    assert(text && !text.includes('\0') && text.isWellFormed() && [...text].length<=500,'长期记忆须为 1–500 字');
    const {rows}=await db.query(`INSERT INTO research_memory(owner_id,body) VALUES($1,$2)
      ON CONFLICT(owner_id) DO UPDATE SET body=excluded.body,updated_at=now()
      RETURNING body AS text,updated_at AS "updatedAt"`,[req.user.id,text]);
    res.json(rows[0]);
  });
  router.delete('/memory',async(req,res)=>{
    await db.query('DELETE FROM research_memory WHERE owner_id=$1',[req.user.id]);
    res.json(empty);
  });
}
