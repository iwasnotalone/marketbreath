const maxAttempts=3; // Initial assignment plus two automatic retries.

export function pickup(tasks,owners,agent){
  if(agent){
    for(const task of tasks.values()){
      if(task.version===3&&['RUNNING','REVIEW','VERIFYING'].includes(task.status)&&
        task.developer?.toLowerCase()===agent.toLowerCase())return {action:'resume',task};
    }
  }
  for(const task of tasks.values()){
    if(task.version!==3||task.blockedReason||!task.validation.length)continue;
    if(task.dependencies.some(id=>tasks.get(id).status!=='DONE'))continue;
    if(task.writeScope.some(file=>owners.has(file.toLowerCase())))continue;
    if(['PLANNED','READY'].includes(task.status))return {action:'assign',task};
    // Rework retains the developer; another identity must not inherit their review rights.
    if(task.status==='FAILED'&&task.workspace?.path&&task.attempts<maxAttempts&&task.developer&&
      (!agent||task.developer.toLowerCase()===agent.toLowerCase()))return {action:'rework',task};
  }
}

export function summary(tasks,owners,agent){
  const choice=pickup(tasks,owners,agent);
  const counts={};
  const active=[];
  for(const {id,status,developer} of tasks.values()){
    if(status==='DONE')continue;
    counts[status]=(counts[status]||0)+1;
    if(active.length<4&&['RUNNING','REVIEW','VERIFYING'].includes(status)){
      active.push(`${id} ${status} ${developer||'-'}`.slice(0,100));
    }
  }
  const next=choice?`${choice.action} ${choice.task.id} ${choice.task.developer||choice.task.role} ${choice.task.title.slice(0,80)}`:'none';
  return [`next: ${next}`,JSON.stringify(counts),...active].join(' | ');
}
