const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
export function tokens(text) {return [...segmenter.segment(text.normalize('NFKC').toLowerCase())].filter(x=>x.isWordLike).map(x=>x.segment).slice(0,10000);}
export function chunks(text,max=800) {
  const output=[];let current='';
  for(const paragraph of text.split(/\n+/).map(x=>x.trim()).filter(Boolean)) {
    if(current && current.length+paragraph.length+1>max){output.push(current);current='';}
    if(paragraph.length>max){if(current){output.push(current);current='';}for(let i=0;i<paragraph.length;i+=max)output.push(paragraph.slice(i,i+max));}
    else current+=(current?'\n':'')+paragraph;
  }
  if(current)output.push(current);return output;
}
export function checkConstraints(constraints,facts,input) {
  const checks=[];
  if(constraints.maxPositionPct!==undefined) {
    const exposure=facts.plan?.shares*facts.plan?.entryCap/input.capital*100;
    checks.push({rule:'maxPositionPct',status:Number.isFinite(exposure)?(exposure<=constraints.maxPositionPct?'passed':'blocked'):'unknown',limit:constraints.maxPositionPct,actual:Number.isFinite(exposure)?exposure:null});
  }
  if(constraints.requireExit) checks.push({rule:'requireExit',status:Number.isFinite(facts.plan?.stopReference)&&Boolean(facts.plan?.invalidation)?'passed':'blocked'});
  if(constraints.noLossAveraging) checks.push({rule:'noLossAveraging',status:'unknown',reason:'未提供持仓成本和当前仓位，无法验证是否属于亏损加仓'});
  return checks;
}
