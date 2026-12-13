import {useEffect,useRef} from 'react';
import * as echarts from 'echarts/core';
import {CandlestickChart,ScatterChart,LineChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,LegendComponent,DataZoomComponent} from 'echarts/components';
import {CanvasRenderer} from 'echarts/renderers';
import {useTheme} from '../theme';
echarts.use([CandlestickChart,ScatterChart,LineChart,GridComponent,TooltipComponent,LegendComponent,DataZoomComponent,CanvasRenderer]);
export type MarketBar={date:string;open:number;high:number;low:number;close:number;volume:number;entryPrice?:number|null;j?:number|null;signalJ?:number|null;signalDate?:string|null};
export type PriceTrade={buyDate:string;buyPrice:number;exitDate:string|null;exitPrice:number|null;outcome:string;exitTrigger?:string;buySignalDate?:string;buyJ?:number;exitSignalDate?:string;exitJ?:number};
export default function BacktestPriceChart({rows,trades,prices}:{rows:MarketBar[];trades:PriceTrade[];prices:{buyPrice:number;sellPrice:number;stopLoss:number;entryMode?:string;maPeriod?:number;jBuy?:number;jSell?:number}}){
  const ref=useRef<HTMLDivElement>(null);const theme=useTheme();
  useEffect(()=>{
    const kdj=prices.entryMode==='kdj';const chart=echarts.init(ref.current!);const ink=theme==='dark'?'#ccc':'#666';
    chart.setOption({animation:false,tooltip:{trigger:'axis',confine:true,axisPointer:{type:'cross'}},legend:{top:0,textStyle:{color:ink}},grid:kdj?[{left:14,right:22,top:70,height:'42%',containLabel:true},{left:14,right:22,top:'65%',bottom:65,containLabel:true}]:{left:14,right:22,top:70,bottom:65,containLabel:true},xAxis:kdj?[{type:'category',data:rows.map(r=>r.date),axisLabel:{show:false}},{type:'category',gridIndex:1,data:rows.map(r=>r.date),axisLabel:{color:ink}}]:{type:'category',data:rows.map(r=>r.date),axisLabel:{color:ink}},yAxis:kdj?[{type:'value',scale:true,axisLabel:{color:ink}},{type:'value',gridIndex:1,scale:true,axisLabel:{color:ink},name:'J'}]:{type:'value',scale:true,axisLabel:{color:ink},splitLine:{lineStyle:{color:theme==='dark'?'#353538':'#eee'}}},dataZoom:[{type:'inside',xAxisIndex:kdj?[0,1]:[0]},{type:'slider',xAxisIndex:kdj?[0,1]:[0],bottom:4,height:22}],series:[
      {name:'日K线',type:'candlestick',data:rows.map(r=>[r.open,r.close,r.low,r.high]),itemStyle:{color:'#d74745',color0:'#168565',borderColor:'#d74745',borderColor0:'#168565'}},
      ...([[prices.entryMode==='ma'?`MA${prices.maPeriod} 买入线`:'买入价',prices.buyPrice,'#0071e3'],['卖出价',prices.sellPrice,'#b47a22'],['止损价',prices.stopLoss,'#777']] as const).map(([name,price,color],i)=>({name,type:'line',data:rows.map(r=>kdj&&i<2?null:i===0&&prices.entryMode==='ma'?r.entryPrice??null:price),symbol:'none',lineStyle:{type:'dashed',width:1,color},itemStyle:{color}})).filter((_,i)=>!kdj||i===2),
      ...(kdj?[{name:'J',type:'line',xAxisIndex:1,yAxisIndex:1,data:rows.map(r=>r.j??null),symbol:'none',itemStyle:{color:'#9163cb'}},...[[prices.jBuy??0,'J 买入阈值','#0071e3'],[prices.jSell??100,'J 卖出阈值','#b47a22']].map(([value,name,color])=>({name,type:'line',xAxisIndex:1,yAxisIndex:1,data:rows.map(()=>value),symbol:'none',lineStyle:{type:'dashed',color},itemStyle:{color}}))]:[]),
      {name:'买入',type:'scatter',symbol:'triangle',symbolSize:12,itemStyle:{color:'#0071e3'},data:trades.map(t=>[t.buyDate,t.buyPrice]),z:10},
      {name:'成功卖出',type:'scatter',symbolSize:12,itemStyle:{color:'#b47a22'},data:trades.filter(t=>t.outcome==='win').map(t=>[t.exitDate,t.exitPrice]),z:10},
      {name:kdj?'亏损/止损':'止损',type:'scatter',symbol:'diamond',symbolSize:12,itemStyle:{color:'#777'},data:trades.filter(t=>t.outcome==='loss').map(t=>[t.exitDate,t.exitPrice]),z:10},
    ]});const observer=new ResizeObserver(()=>chart.resize());observer.observe(ref.current!);return()=>{observer.disconnect();chart.dispose();};
  },[rows,trades,prices,theme]);
  return <div className="chart research-chart" ref={ref} style={prices.entryMode==='kdj'?{height:540}:undefined} role="img" aria-label="回测日K线与买卖点"/>;
}
