import { Card } from './ui/controls';
import './p1-research.css';

type Candidate = {
  label:string;
  params:Record<string,number|string|boolean|null>;
  trainReturnPct:number|null;
  trainTrades:number|null;
  trainWinRatePct:number|null;
};
export type Optimization = {unavailableReason:string} | {
  trainStart:string; trainEnd:string; testStart:string; testEnd:string;
  candidates:Candidate[];
  validation:{returnPct:number|null; closedTrades:number|null; winRatePct:number|null}|null;
  methodology:string[];
};

function pct(value:number|null) {
  return value==null || !Number.isFinite(value) ? '—' : `${value}%`;
}

export default function ParameterGrid({optimization}:{optimization?:Optimization}) {
  if (!optimization) return null;
  if ('unavailableReason' in optimization) return <Card className="panel p1-card">
    <h2>参数优化</h2><p>参数优化不可用：{optimization.unavailableReason}</p>
  </Card>;
  const {trainStart,trainEnd,testStart,testEnd,candidates,validation,methodology}=optimization;
  const best=candidates[0];
  const sparse=(best?.trainTrades ?? 0)<10 || (validation?.closedTrades ?? 0)<10;
  return <Card className="panel p1-card" aria-label="参数优化">
    <h2>参数优化</h2>
    <p>前 70% 按训练净收益率排名，仅第一名进入后 30% 样本外验证。结果不自动应用。</p>
    {!best ? <p>没有可排名的候选参数。</p> : <>
      <div className="p1-row"><strong>训练第一名 · {best.label}</strong><span>验证期 {testStart} 至 {testEnd}</span></div>
      {validation ? <div className="p1-metrics">
        <div>验证净收益率<strong>{pct(validation.returnPct)}</strong></div>
        <div>验证平仓笔数<strong>{validation.closedTrades ?? '—'}</strong></div>
        <div>验证胜率<strong>{pct(validation.winRatePct)}</strong></div>
      </div> : <p>暂无样本外验证结果。</p>}
      <p>{sparse && '第一名训练或验证期平仓不足 10 笔，或缺少交易统计，样本不足。'}多次筛选可能过拟合，训练排名不代表未来表现。</p>
      <details>
        <summary>训练排名 · {candidates.length} 组（{trainStart} 至 {trainEnd}）</summary>
        {candidates.map((candidate,i)=><div className="p1-rank p1-item" key={i}>
          <div><strong>#{i+1} {candidate.label}</strong>
            <span>{Object.entries(candidate.params ?? {}).map(([key,value])=>`${key}=${value ?? '—'}`).join(' · ')}</span>
          </div>
          <div><span>净收益率</span>{pct(candidate.trainReturnPct)}</div>
          <div><span>平仓笔数</span>{candidate.trainTrades ?? '—'}</div>
          <div><span>胜率</span>{pct(candidate.trainWinRatePct)}</div>
        </div>)}
      </details>
    </>}
    {methodology?.length>0 && <details><summary>优化口径</summary><ul>{methodology.map((text,i)=><li key={i}>{text}</li>)}</ul></details>}
  </Card>;
}
