import { Card } from './ui/controls';
import {recentRegimes,type RegimeProps} from './market-regime';
import './p1-research.css';

function pct(n?:number|null) {
  return n==null ? '—' : `${n.toFixed(2)}%`;
}

export default function MarketRegime(props:RegimeProps) {
  const days=recentRegimes(props);
  const today=days[0];
  if (!today) return <Card className="panel p1-card"><h2>市场环境</h2><p>暂无广度记录，无法判断。</p></Card>;
  const {date,row,state,warning,current,baseline,change,previous}=today;
  return <Card className="panel p1-card" aria-label="市场环境">
    <div className="p1-row"><h2>市场环境</h2><time>{date}</time><strong className="p1-tag">{state}</strong></div>
    <div className="p1-metrics">
      <div>上涨 / 下跌<strong>{pct(current?.up)} / {pct(current?.down)}</strong>{row.up} 家涨 · {row.down} 家跌</div>
      <div>近 5 日趋势<strong>{baseline===null || warning ? '—' : `${pct(baseline)} → ${pct(current?.up)}`}</strong>前 4 日平均上涨占比 → 当日</div>
      <div>中证全指<strong>{pct(change)}</strong>{change===null ? '缺少同日或前一交易日有效收盘价' : `较 ${previous} 收盘`}</div>
      <div>有效覆盖<strong>{pct(current?.coverage)}</strong>覆盖 {row.covered} 家 · 剔除 {row.excluded} 家</div>
    </div>
    {warning ? <p>{warning}，暂不判断市场环境。</p> : <>
      {change===null && <p>仅按广度判断，无法核验指数背离。</p>}
      {baseline===null && <p>近 5 日有效广度不足，不判断修复。</p>}
    </>}
    <details><summary>判定规则与阈值</summary>
      <p>覆盖率 = 有效覆盖 ÷ 股票池规模（未提供时用覆盖与剔除之和）。低于 90% 不判断。涨跌占比均以有效覆盖为分母，含平盘。按以下顺序匹配：</p>
      <ol>
        <li>指数背离：中证全指上涨但下跌家数占比 ≥ 60%，或指数下跌但上涨家数占比 ≥ 60%。</li>
        <li>普涨 / 普跌：上涨或下跌家数占比 ≥ 70%。</li>
        <li>修复：前 4 日平均上涨占比 ≤ 40%，当日 ≥ 50% 且比均值高至少 15 个百分点。</li>
        <li>分化：其余情况。历史回溯使用当前股票池，存在幸存者偏差。</li>
      </ol>
    </details>
    <details><summary>近期状态 · 最近 {days.length} 个交易日</summary>
      {days.map(day=><div className="p1-row p1-item" key={day.date}>
        <time>{day.date}</time><strong>{day.warning ?? day.state}</strong>
        <span>上涨 {pct(day.current?.up)} · 下跌 {pct(day.current?.down)}</span>
        <span>中证全指 {pct(day.change)}</span>
      </div>)}
    </details>
  </Card>;
}
