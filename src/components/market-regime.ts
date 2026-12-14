type Breadth = {date:string; up:number; down:number; total:number; covered:number; excluded:number};
export type RegimeProps = {
  records:Breadth[];
  candles:{date:string; close:number}[];
  universeSize?:number;
};

function measure(row:Breadth, universeSize?:number) {
  const {up,down,total,covered,excluded}=row;
  const size=universeSize ?? covered+excluded;
  if (![up,down,total,covered,excluded,size].every(n=>Number.isSafeInteger(n) && n>=0)
      || !size || covered>size || up+down!==total || total>covered) return null;
  return {coverage:100*covered/size, up:covered ? 100*up/covered : null, down:covered ? 100*down/covered : null};
}

function classify(up:number|null, down:number|null, change:number|null, baseline:number|null) {
  if (up===null || down===null) return '暂不判断';
  if (change!==null && ((change>0 && down>=60) || (change<0 && up>=60))) return '指数背离';
  if (up>=70) return '普涨';
  if (down>=70) return '普跌';
  if (baseline!==null && baseline<=40 && up>=50 && up-baseline>=15) return '修复';
  return '分化';
}

export function recentRegimes({records,candles,universeSize}:RegimeProps) {
  const rows=new Map(records.map(row=>[row.date,row]));
  const dates=[...rows.keys()].sort();
  const end=dates.at(-1);
  // Use the union so a gap on either side never turns a multi-day move into a daily return.
  const closes=new Map(candles.filter(c=>end && c.date<=end).map(c=>[c.date,c.close]));
  const sessions=[...new Set([...dates,...closes.keys()])].sort();
  const breadth=sessions.map(date=>{
    const row=rows.get(date);
    return row && measure(row,universeSize);
  });
  return dates.slice(-5).reverse().map(date=>{
    const i=sessions.lastIndexOf(date);
    const previous=sessions[i-1];
    const close=closes.get(date), prior=closes.get(previous);
    const change=close && prior && close>0 && prior>0 && Number.isFinite(close) && Number.isFinite(prior)
      ? 100*(close-prior)/prior : null;
    const current=breadth[i];
    const warning=!current ? '广度数据缺失或不一致' : current.coverage<90 ? '覆盖不足 90%' : null;
    const priorDays=breadth.slice(Math.max(0,i-4),i);
    const baseline=priorDays.length===4 && priorDays.every(day=>day && day.coverage>=90 && day.up!==null)
      ? priorDays.reduce((sum,day)=>sum+day!.up!,0)/4 : null;
    const state=classify(warning ? null : current?.up ?? null,current?.down ?? null,change,baseline);
    return {date,previous,change,current,baseline,state,warning,row:rows.get(date)!};
  });
}
