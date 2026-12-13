import {Store} from './store.mjs';
import {retrievalMethod,tokenizerVersion,chunkVersion,assert} from './config.mjs';

// Called inside the same transaction as the user and history import.
export async function importRules(client,bases,versions){
  const store=new Store();
  for(const b of bases){
    await client.query('INSERT INTO knowledge_bases(id,owner_id,title,created_at) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING',[b.id,b.owner_id,b.title,b.created_at]);
    const target=(await client.query('SELECT * FROM knowledge_bases WHERE id=$1 FOR UPDATE',[b.id])).rows[0];
    assert(target.owner_id===b.owner_id,'规则归属冲突，迁移已停止',409);
    const source=versions.filter(v=>v.base_id===b.id).sort((a,b)=>a.number-b.number);
    for(const v of source){
      const added=await client.query('INSERT INTO knowledge_versions(id,base_id,number,content,constraints,retrieval_method,tokenizer_version,chunk_version,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING RETURNING id',[v.id,b.id,v.number,v.content,JSON.parse(v.constraints_json),retrievalMethod,tokenizerVersion,chunkVersion,v.created_at]);
      if(added.rowCount)await store.task(client,b.owner_id,'index',{baseId:b.id,versionId:v.id},'index:'+v.id);
    }
    const latest=source.at(-1);
    if(latest)await client.query('UPDATE knowledge_bases SET latest_version=$2,title=$3 WHERE id=$1 AND (latest_version IS NULL OR (SELECT number FROM knowledge_versions WHERE id=latest_version)<$4)',[b.id,latest.id,b.title,latest.number]);
  }
}
