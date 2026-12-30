export const stockCode = /^(?:000|001|002|003|300|301|600|601|603|605|688)\d{3}$/;
export function pricePlan(text:string, fallback='') {
  const parts = text.trim().match(/^(?:(\d{6})[\s,，]+)?(?:(近|最近)(?:三|3)个月(?:走势|回测)?)?[\s,，]*(\d+(?:\.\d+)?)\s*元?\s*买入[\s,，;；]*(\d+(?:\.\d+)?)\s*元?\s*(?:卖出|止盈)[\s,，;；]*(\d+(?:\.\d+)?)\s*元?\s*止损[。.!！]?$/u);
  if (!parts) return null;
  const [,code,period]=parts;
  const [buy,sell,stop]=parts.slice(3).map(Number);
  if (!(stop>0 && stop<buy && buy<sell && sell<=1e9) || (code&&!stockCode.test(code))) return null;
  const symbol=code || (stockCode.test(fallback)&&fallback!=='000001'?fallback:'');
  const price=(op:string,value:number)=>({left:{kind:'field',name:'close'},op,right:{kind:'constant',value},multiplier:1});
  const timing='close_signal_next_open';
  return {months:period?3:undefined,symbol,assetType:'stock' as const,exchange:symbol?(/^6/.test(symbol)?'sh' as const:'sz' as const):undefined,
    name:`${buy} 买入 · ${sell} 卖出 · ${stop} 止损`,
    entry:{match:'all' as const,conditions:[price('lte',buy),price('gt',stop)]},
    exit:{match:'any' as const,conditions:[price('gte',sell),price('lte',stop)]},
    positionPct:30,stopLossPct:null,takeProfitPct:null,maxHoldingBars:null,timing,riskTiming:timing,
    rationale:'按绝对价格判断，不按持仓成本百分比计算。',
    assumptions:['建议仓位 30%，可修改',`按回落买入理解，收盘价不高于 ${buy} 且高于 ${stop} 才买入；卖出和止损也按收盘价确认`,'下一交易日开盘执行，不保证按指定价格成交'],unresolved:[]};
}
