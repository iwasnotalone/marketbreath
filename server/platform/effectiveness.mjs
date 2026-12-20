// One snapshot. Calls and runs are independent; budgets belong to tasks, not calls.
const sql=`
WITH calendar AS (
  SELECT ($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date - ($2::int-1) AS first_day
), cohort AS (
  SELECT id,trace_id,owner_id,status,created_at,
    CASE WHEN status IN ('completed','failed','needs_review','cancelled') AND updated_at>=created_at
      THEN round(extract(epoch FROM updated_at-created_at)*1000) END AS duration
  FROM agent_tasks, calendar
  WHERE kind='analysis' AND created_at >= (first_day::timestamp AT TIME ZONE 'Asia/Shanghai') AND created_at <= $1
), reports AS (
  SELECT m.task_id,m.id,m.started_at,m.model AS name,m.status,usage->'total_tokens' AS reported,
    coalesce(usage->'input_tokens',usage->'prompt_tokens') AS input_count,
    coalesce(usage->'output_tokens',usage->'completion_tokens') AS output_count
  FROM model_calls m JOIN cohort c ON c.id=m.task_id
), metering AS (
  SELECT task_id,id,started_at,name,status,CASE
    WHEN reported::text ~ '^[0-9]{1,15}$' THEN reported::numeric
    WHEN input_count::text ~ '^[0-9]{1,15}$' AND output_count::text ~ '^[0-9]{1,15}$'
      THEN input_count::numeric+output_count::numeric
    END AS tokens
  FROM reports
), runs AS (
  SELECT task_id,started_at,attempt_id,call_id,coalesce(detail->>'name','unknown') AS name,
    detail->>'status' AS status,detail->'cached'='true'::jsonb AS cached
  FROM tool_runs JOIN cohort ON cohort.id=task_id
), facts AS (
  SELECT c.*,b.model,b.cost_micros,m.tokens,r.useful,r.tools_ok
  FROM cohort c
  LEFT JOIN (SELECT task_id,sum(tokens) AS tokens FROM metering GROUP BY task_id) m ON m.task_id=c.id
  LEFT JOIN ai_budgets b ON b.task_id=c.id AND b.owner_id=c.owner_id AND b.status='settled'
  LEFT JOIN answer_ratings r ON r.task_id=c.id AND r.owner_id=c.owner_id AND c.status='completed'
), models AS (
  SELECT name,coalesce(calls,0) AS calls,coalesce(failed,0) AS failed,tokens,cost AS "costMicros"
  FROM (SELECT name,count(*) AS calls,count(*) FILTER (WHERE status IN ('rejected','unknown','failed')) AS failed,
      sum(tokens) AS tokens FROM metering GROUP BY name) m
  FULL JOIN (SELECT model AS name,sum(cost_micros) AS cost FROM facts WHERE model IS NOT NULL GROUP BY model) b USING(name)
  ORDER BY calls DESC,name LIMIT 20
), owners AS (
  SELECT '用户-'||left(md5(owner_id::text),12) AS name,count(*) AS tasks,sum(tokens) AS tokens,sum(cost_micros) AS "costMicros"
  FROM facts GROUP BY owner_id ORDER BY tasks DESC,name LIMIT 20
), tools AS (
  SELECT name,count(*) AS calls,count(*) FILTER (WHERE status='failed') AS failed,count(*) FILTER (WHERE cached) AS cached
  FROM runs GROUP BY name ORDER BY calls DESC,name LIMIT 20
), recent AS (
  SELECT * FROM facts ORDER BY created_at DESC,id DESC LIMIT 20
), steps AS (
  SELECT task_id,'model' AS kind,name,status,started_at,id::text AS seq FROM metering
  UNION ALL
  SELECT task_id,'tool',name,status,started_at,attempt_id::text||call_id FROM runs
)
SELECT count(*)::int AS tasks,
  round(100.0*count(*) FILTER (WHERE status='completed')/
    nullif(count(*) FILTER (WHERE status IN ('completed','failed','needs_review')),0),2)::float8 AS "successRate",
  round(percentile_cont(0.50) WITHIN GROUP (ORDER BY duration)) AS "p50Ms",
  round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration)) AS "p95Ms",
  sum(cost_micros)::float8 AS "costMicros",count(cost_micros)::int AS settled,sum(tokens)::float8 AS tokens,
  count(useful)::int AS rated,round(100*avg(useful::int),2)::float8 AS "usefulRate",
  count(tools_ok)::int AS "toolRated",round(100*avg(tools_ok::int),2)::float8 AS "toolApprovalRate",
  ARRAY(SELECT row_to_json(m) FROM models m ORDER BY calls DESC,name) AS models,
  ARRAY(SELECT row_to_json(u) FROM owners u ORDER BY tasks DESC,name) AS users,
  ARRAY(SELECT row_to_json(t) FROM tools t ORDER BY calls DESC,name) AS tools,
  ARRAY(SELECT json_build_object('traceId',r.trace_id,'status',r.status,'durationMs',r.duration,
    'tokens',r.tokens,'costMicros',r.cost_micros,'steps',ARRAY(
      SELECT json_build_object('kind',kind,'name',name,'status',status) FROM steps WHERE task_id=r.id
      ORDER BY started_at,kind,seq LIMIT 40)) FROM recent r ORDER BY created_at DESC,id DESC) AS recent
FROM facts`;

export async function agentEffectiveness(db,days,now=new Date()){
  const {rows}=await db.query(sql,[now.toISOString(),days]);
  return rows[0];
}
