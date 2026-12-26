import {randomUUID} from 'node:crypto';
import {MemoryRepository} from './memory.repository.ts';
import {RecallRepository} from './recall.repository.ts';
import {RecallService} from './recall.service.ts';

export type Constraints = {maxPositionPct?:number; requireExit?:boolean; noLossAveraging?:boolean};
export type Version = {id:string; base_id:string; number:number; constraints:Constraints};
export type Chunk = {id:string; content:string; ordinal:number; score:number};
type Pin = {baseId:string; versionId:string; title?:string};
export type Task = {
  id:string; attempt_id:string; owner_id:string; created_at:string|Date;
  input:{question:string; conversationId:string; asOf?:string; symbol?:string; agentTools?:boolean;
    baseId?:string; versionId?:string; ruleVersions?:Pin[]};
};
type Turn = {input:Task['input']; result?:{asOf?:string; narrative?:string}};
interface Database {
  query<Row>(sql:string, args:unknown[]):Promise<{rows:Row[]; rowCount:number|null}>;
}

export class ResearchContextRepository {
  private readonly db:Database;
  constructor(db:Database){ this.db=db; }

  async version(owner:string,versionId:string):Promise<Version|undefined>{
    return (await this.db.query<Version>('SELECT v.* FROM knowledge_versions v JOIN knowledge_bases b ON b.id=v.base_id WHERE v.id=$1 AND b.owner_id=$2',[versionId,owner])).rows[0];
  }

  async ready(task:Task,version:Version){
    const accessible=await this.db.query("SELECT 1 FROM knowledge_versions v JOIN knowledge_bases b ON b.id=v.base_id WHERE v.id=$1 AND b.id=$2 AND b.owner_id=$3 AND v.status='ready'",[version.id,task.input.baseId,task.owner_id]);
    return accessible.rowCount;
  }

  async candidates(task:Task,version:Version,query:string){
    const filter="FROM knowledge_chunks c JOIN knowledge_versions v ON v.id=c.version_id JOIN knowledge_bases b ON b.id=v.base_id WHERE b.owner_id=$1 AND v.id=$2 AND b.id=$3 AND v.status='ready'";
    return query?(await this.db.query<Chunk>(`SELECT c.id,c.content,c.ordinal,ts_rank_cd(c.search,to_tsquery('simple',$4),32) AS score ${filter} AND c.search @@ to_tsquery('simple',$4) ORDER BY score DESC,c.ordinal,c.id LIMIT 20`,[task.owner_id,version.id,task.input.baseId,query])).rows:[];
  }

  async record(task:Task,version:Version,detail:unknown){
    await this.db.query('INSERT INTO retrieval_runs(id,task_id,attempt_id,version_id,detail) VALUES($1,$2,$3,$4,$5)',[randomUUID(),task.id,task.attempt_id,version.id,detail]);
  }

  async history(task:Task){
    return (await this.db.query<Turn>("SELECT input,result FROM agent_tasks WHERE owner_id=$1 AND input->>'conversationId'=$2 AND status='completed' AND created_at<$3 ORDER BY created_at DESC LIMIT 4",[task.owner_id,task.input.conversationId,task.created_at])).rows.reverse();
  }

  async manual(owner:string):Promise<string>{
    return (await new MemoryRepository(this.db).read(owner)).text;
  }

  automatic(task:Task,manual:string):Promise<string[]>{
    return new RecallService(new RecallRepository(this.db)).recall(task,manual);
  }
}
