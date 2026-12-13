export type PerformanceFill={date:string;side:string;price:number;quantity:number;commission:number;reason?:string};
export type PerformanceAction={date:string;cashPerShare:number;shareMultiplier:number};
export type EquityPoint={date:string;equity:number};
export type RoundTrip={number:number;buyDate:string;sellDate:string|null;buyQuantity:number;sellQuantity:number;buyValue:number;sellValue:number;buyFees:number;fees:number;dividends:number;remainingQuantity:number;marketValue:number;netProfit:number;returnPct:number;exitReason:string};
export type AnnualReturn={year:string;first:string;last:string;startEquity:number;endEquity:number;profit:number;returnPct:number};

export function annualReturns(curve:EquityPoint[],capital:number):AnnualReturn[]{
  const annual:AnnualReturn[]=[];let previous=capital;
  for(const point of curve){
    const year=point.date.slice(0,4);let row=annual.at(-1);
    if(!row||row.year!==year){row={year,first:point.date,last:point.date,startEquity:previous,endEquity:point.equity,profit:0,returnPct:0};annual.push(row);}
    row.last=point.date;row.endEquity=point.equity;row.profit=row.endEquity-row.startEquity;row.returnPct=(row.endEquity/row.startEquity-1)*100;previous=point.equity;
  }
  return annual;
}

export function tradePerformance(fills:PerformanceFill[],actions:PerformanceAction[],lastClose:number){
  const events=[...fills.map((f,i)=>({date:f.date,order:i+1,fill:f,action:null as PerformanceAction|null})),...actions.map(a=>({date:a.date,order:0,fill:null as PerformanceFill|null,action:a}))].sort((a,b)=>a.date.localeCompare(b.date)||a.order-b.order);
  const trades:RoundTrip[]=[];let current:RoundTrip|null=null;
  for(const event of events){
    if(event.action){if(current){current.dividends+=current.remainingQuantity*event.action.cashPerShare;current.remainingQuantity*=event.action.shareMultiplier;}continue;}
    const f=event.fill!;
    if(!Number.isFinite(f.quantity)||f.quantity<=0||!Number.isFinite(f.price)||f.price<=0||!Number.isFinite(f.commission))throw Error('成交记录数值无效，无法计算收益');
    if(f.side==='buy'){
      if(!current){current={number:trades.length+1,buyDate:f.date,sellDate:null,buyQuantity:0,sellQuantity:0,buyValue:0,sellValue:0,buyFees:0,fees:0,dividends:0,remainingQuantity:0,marketValue:0,netProfit:0,returnPct:0,exitReason:''};trades.push(current);}
      current.buyQuantity+=f.quantity;current.buyValue+=f.quantity*f.price;current.remainingQuantity+=f.quantity;
    }else if(f.side==='sell'){
      if(!current||f.quantity>current.remainingQuantity+1e-6)throw Error('买卖数量无法核对，请重新生成完整成交报告');
      current.sellQuantity+=f.quantity;current.sellValue+=f.quantity*f.price;current.remainingQuantity-=f.quantity;current.exitReason=f.reason||'卖出';
    }else throw Error('成交方向无法识别');
    current.fees+=f.commission;
    // Buy-side fees form the denominator; sell fees reduce the net proceeds.
    if(f.side==='buy')current.buyFees+=f.commission;
    if(current.remainingQuantity<1e-6){current.remainingQuantity=0;current.sellDate=f.date;current=null;}
  }
  for(const t of trades){
    const cost=t.buyValue+t.buyFees;
    t.marketValue=t.remainingQuantity*lastClose;
    t.netProfit=t.sellValue+t.dividends+t.marketValue-t.buyValue-t.fees;
    t.returnPct=t.netProfit/cost*100;
  }
  const closed=trades.filter(t=>t.sellDate!==null),wins=closed.filter(t=>t.netProfit>.005).length,losses=closed.filter(t=>t.netProfit<-.005).length;
  return {trades,closed:closed.length,wins,losses,flat:closed.length-wins-losses,winRate:closed.length?wins/closed.length*100:null,netProfit:trades.reduce((s,t)=>s+t.netProfit,0)};
}
