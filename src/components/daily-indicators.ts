// Compute before chart zoom, using only complete trailing windows.
export function dailyIndicators(closes:number[]) {
  return closes.map((_,i)=>{
    const mean = (period:number) => i+1<period ? null :
      closes.slice(i+1-period,i+1).reduce((sum,price)=>sum+price,0)/period;
    const ma10=mean(10), ma20=mean(20), ma60=mean(60);
    if (ma20===null) return {ma10,ma20,ma60,upper:null,lower:null};
    const variance=closes.slice(i-19,i+1).reduce((sum,price)=>sum+(price-ma20)**2,0)/20;
    const width=2*Math.sqrt(variance);
    return {ma10,ma20,ma60,upper:ma20+width,lower:ma20-width};
  });
}
