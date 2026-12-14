// One statement keeps every panel on the same snapshot. Join each child table
// independently to avoid multiplying model calls by the number of tool runs.
const metricsSql=`
WITH calendar AS (
  SELECT ($1::timestamptz AT TIME ZONE 'Asia/Shanghai')::date - ($2::int-1) AS first_day
), cohort AS (
  SELECT id,trace_id,kind,status,created_at,
    (created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
    CASE WHEN status IN ('completed','failed','needs_review','cancelled') AND updated_at>=created_at
      THEN round(extract(epoch FROM updated_at-created_at)*1000) END AS duration
  FROM agent_tasks, calendar
  WHERE created_at >= (first_day::timestamp AT TIME ZONE 'Asia/Shanghai') AND created_at <= $1
), totals AS (
  SELECT count(*) AS total,
    count(*) FILTER (WHERE status='completed') AS completed,
    count(*) FILTER (WHERE status='failed') AS failed,
    count(*) FILTER (WHERE status='needs_review') AS review,
    count(*) FILTER (WHERE status='cancelled') AS cancelled,
    round(percentile_cont(0.50) WITHIN GROUP (ORDER BY duration)) AS p50,
    round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration)) AS p95
  FROM cohort
), reports AS (
  SELECT m.status,usage->'total_tokens' AS reported,
    coalesce(usage->'input_tokens',usage->'prompt_tokens') AS input_count,
    coalesce(usage->'output_tokens',usage->'completion_tokens') AS output_count
  FROM model_calls m JOIN cohort c ON c.id=m.task_id
), metering AS (
  SELECT status,CASE
    WHEN reported::text ~ '^[0-9]{1,15}$' THEN reported::numeric
    WHEN input_count::text ~ '^[0-9]{1,15}$' AND output_count::text ~ '^[0-9]{1,15}$'
      THEN input_count::numeric+output_count::numeric
    END AS tokens
  FROM reports
), daily AS (
  SELECT to_char(first_day+n,'YYYY-MM-DD') AS date,count(c.id) AS total,
    count(*) FILTER (WHERE status='completed') AS completed,
    count(*) FILTER (WHERE status='failed') AS failed
  FROM calendar CROSS JOIN generate_series(0,$2::int-1) n
  LEFT JOIN cohort c ON c.day=first_day+n GROUP BY first_day+n
), recent AS (
  SELECT id,trace_id,kind,status,duration,created_at FROM cohort ORDER BY created_at DESC,id DESC LIMIT 20
)
SELECT json_build_object('total',total,'completed',completed,'failed',failed,'needsReview',review,
    'cancelled',cancelled,'pending',total-completed-failed-review-cancelled,
    'successRate',round(100.0*completed/nullif(completed+failed+review,0),2),
    'p50Ms',p50,'p95Ms',p95) AS tasks,
  (SELECT json_build_object('calls',count(*),'failed',count(*) FILTER (WHERE status IN ('rejected','unknown','failed')),
    'tokens',sum(tokens),'meteredCalls',count(tokens)) FROM metering) AS models,
  (SELECT json_build_object('calls',count(*),'failed',count(*) FILTER (WHERE detail->>'status'='failed'),
    'cached',count(*) FILTER (WHERE detail->'cached'='true'::jsonb))
    FROM tool_runs r JOIN cohort c ON c.id=r.task_id) AS tools,
  (SELECT json_agg(daily ORDER BY date) FROM daily) AS daily,
  (SELECT coalesce(json_agg(json_build_object('traceId',trace_id,'kind',kind,'status',status,
    'durationMs',duration,'createdAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    ORDER BY created_at DESC,id DESC),'[]'::json) FROM recent) AS recent
FROM totals`;

export async function agentMetrics(db,days,now=new Date()){
  const generatedAt=now.toISOString();
  const {rows}=await db.query(metricsSql,[generatedAt,days]);
  return {days,generatedAt,...rows[0]};
}
