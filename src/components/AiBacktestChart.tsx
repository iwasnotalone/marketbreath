import { Button, Card, Table } from './ui/controls';
import {useEffect,useRef,useState} from 'react';
import * as echarts from 'echarts/core';
import {CandlestickChart,ScatterChart,LineChart,BarChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,LegendComponent,DataZoomComponent} from 'echarts/components';
import {CanvasRenderer} from 'echarts/renderers';
import {useTheme} from '../theme';

echarts.use([CandlestickChart,ScatterChart,LineChart,BarChart,GridComponent,TooltipComponent,LegendComponent,DataZoomComponent,CanvasRenderer]);
type Fill={id:string;date:string;side:string;price:number;quantity:number;commission:number;signalDate:string;reason:string};
export type AiVisualization={bars:{date:string;open:number;high:number;low:number;close:number;volume:number;ma:Record<string,number|null>;j:number|null}[];fills:Fill[];maPeriods:number[];corporateActions:{date:string;cashPerShare:number;shareMultiplier:number}[]};

export default function AiBacktestChart({data,curve,capital,minBuy=100}:{data:AiVisualization;curve:{date:string;equity:number;drawdownPct:number}[];capital?:number;minBuy?:number}){
  const host=useRef<HTMLDivElement>(null),instance=useRef<echarts.ECharts|null>(null);const theme=useTheme();
  const [selected,setSelected]=useState<Fill|null>(null);
  const minimumLot=data.bars.length?Math.min(...data.bars.map(b=>b.open))*minBuy:0;
  useEffect(()=>{
    const chart=echarts.init(host.current!);instance.current=chart;
    const ink=theme==='dark'?'#ccc':'#555',dates=data.bars.map(r=>r.date),equity=new Map(curve.map(r=>[r.date,r.equity]));
    chart.setOption({animation:false,tooltip:{trigger:'axis',confine:true,renderMode:'richText',axisPointer:{type:'cross'}},legend:{top:4,type:'scroll',textStyle:{color:ink}},grid:[{left:65,right:28,top:50,height:'54%'},{left:65,right:28,top:'70%',bottom:65}],xAxis:[{type:'category',data:dates,axisLabel:{show:false}},{type:'category',data:dates,gridIndex:1,axisLabel:{color:ink}}],yAxis:[{type:'value',scale:true,name:'真实价格',axisLabel:{color:ink}},{type:'value',scale:true,gridIndex:1,name:'账户权益',axisLabel:{color:ink}}],dataZoom:[{type:'inside',xAxisIndex:[0,1]},{type:'slider',xAxisIndex:[0,1],bottom:8,height:22}],series:[
      {name:'日K线',type:'candlestick',data:data.bars.map(r=>[r.open,r.close,r.low,r.high]),itemStyle:{color:'#dc4545',color0:'#168565',borderColor:'#dc4545',borderColor0:'#168565'}},
      ...data.maPeriods.map(p=>({name:`MA${p}`,type:'line',symbol:'none',data:data.bars.map(r=>r.ma[String(p)]??null),lineStyle:{width:1}})),
      ...(['buy','sell'] as const).map(side=>({name:side==='buy'?'买入成交':'卖出成交',type:'scatter',symbol:'triangle',symbolRotate:side==='buy'?0:180,symbolSize:15,z:20,itemStyle:{color:side==='buy'?'#0071e3':'#d88610'},label:{show:true,formatter:side==='buy'?'买':'卖',position:side==='buy'?'bottom':'top',color:side==='buy'?'#0071e3':'#d88610'},data:data.fills.filter(f=>f.side===side).map(f=>({value:[f.date,f.price],fill:f,tooltip:{formatter:()=>`${side==='buy'?'买入':'卖出'} ${f.date}\n成交价 ${f.price.toFixed(3)} · 数量 ${f.quantity}\n信号日 ${f.signalDate}\n${f.reason}`}}))})),
      {name:'分红/股份调整',type:'scatter',symbol:'diamond',symbolSize:10,itemStyle:{color:'#9867c8'},data:data.corporateActions.map(a=>[a.date,data.bars.find(b=>b.date===a.date)?.high??null])},
      {name:'账户权益',type:'line',xAxisIndex:1,yAxisIndex:1,symbol:'none',data:dates.map(d=>equity.get(d)??null),itemStyle:{color:'#497da9'},areaStyle:{opacity:.08}},
    ]});
    chart.on('click',params=>{const item=params.data as {fill?:Fill}|undefined;if(item?.fill)setSelected(item.fill);});
    const observer=new ResizeObserver(()=>chart.resize());observer.observe(host.current!);return()=>{observer.disconnect();chart.dispose();instance.current=null;};
  },[data,curve,theme]);
  function locate(fill:Fill){setSelected(fill);const index=data.bars.findIndex(b=>b.date===fill.date);instance.current?.dispatchAction({type:'dataZoom',startValue:Math.max(0,index-20),endValue:Math.min(data.bars.length-1,index+20)});}
  return <Card aria-label="策略可视化分析"><h3>策略可视化分析 · 买卖点</h3><p className="muted">蓝色 ▲ 为实际买入，橙色 ▼ 为实际卖出；紫色 ◆ 为公司行为。拖动底部滑块缩放，点击成交标记或下方明细定位。K线为未复权价格；均线使用截至当日已知的除权除息调整。</p><div ref={host} role="img" aria-label="策略K线、均线、买卖点与账户权益联动图" style={{height:580,width:'100%'}}/>{selected&&<p role="status">{selected.date} {selected.side==='buy'?'买入':'卖出'} {selected.quantity} 股/份，成交价 {selected.price.toFixed(3)}，费用 {selected.commission.toFixed(2)} 元；信号日 {selected.signalDate}，原因：{selected.reason}。</p>}
    {!data.fills.length?<p className="notice">本区间没有实际成交，因此没有买卖点。{capital!==undefined&&minimumLot>capital?`初始资金 ${capital.toLocaleString('zh-CN')} 元，低于区间内按最低开盘价买入 ${minBuy} 股/份所需的 ${minimumLot.toLocaleString('zh-CN')} 元（未含费用），不足最低买入数量。可调整回测资金后重新运行。`:'可在委托记录查看是否未满足条件、资金不足或订单被拒绝。'}</p>:<details open><summary>买卖点明细（{data.fills.length} 笔实际成交，含部分成交）</summary><div className="table-scroll" style={{maxHeight:340,overflow:'auto'}}><Table><thead><tr><th>成交日</th><th>方向</th><th>成交价格</th><th>数量</th><th>信号日</th><th>触发原因</th><th>定位</th></tr></thead><tbody>{data.fills.map(f=><tr key={f.id}><td>{f.date}</td><td>{f.side==='buy'?'买入':'卖出'}</td><td>{f.price.toFixed(3)}</td><td>{f.quantity}</td><td>{f.signalDate}</td><td>{f.reason}</td><td><Button className="refresh" onClick={()=>locate(f)}>查看买卖点</Button></td></tr>)}</tbody></Table></div></details>}
    {data.corporateActions.length>0&&<details><summary>公司行为明细（{data.corporateActions.length} 次，税前分红）</summary><ul>{data.corporateActions.map(a=><li key={a.date}>{a.date}：每股派现 {a.cashPerShare.toFixed(4)} 元，股份倍率 {a.shareMultiplier}。</li>)}</ul></details>}
  </Card>;
}
