import {useEffect,useMemo,useRef} from 'react';
import {useQuery} from '@tanstack/react-query';
import * as echarts from 'echarts/core';
import {BarChart,LineChart,CandlestickChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,DataZoomComponent} from 'echarts/components';
import {CanvasRenderer} from 'echarts/renderers';
import {api} from '../research';
import {useTheme} from '../theme';
import type {MarketBar} from './BacktestPriceChart';

import {dailyIndicators} from './daily-indicators';

const lines = [
  ['ma10','MA10','#ad5b00','#ffbe61'],
  ['ma20','MA20 / 中轨','#145fbb','#78b5ff'],
  ['ma60','MA60','#8040ac','#d29bff'],
  ['upper','BOLL 上轨','#087b87','#5cd1dd'],
  ['lower','BOLL 下轨','#087b87','#5cd1dd'],
] as const;
const format = (n:number|null)=>n===null?'—':n.toFixed(2);

echarts.use([BarChart,LineChart,CandlestickChart,GridComponent,TooltipComponent,DataZoomComponent,CanvasRenderer]);

type PickBar = MarketBar & {amount:number};
function tooltip(bar:PickBar, point:ReturnType<typeof dailyIndicators>[number]) {
  const price = (n:number)=>n.toFixed(2);
  return [bar.date, `开 ${price(bar.open)}　收 ${price(bar.close)}`,
    `高 ${price(bar.high)}　低 ${price(bar.low)}`,
    `MA10 ${format(point.ma10)}　MA60 ${format(point.ma60)}`,
    `MA20 / 中轨 ${format(point.ma20)}`,
    `上轨 ${format(point.upper)}　下轨 ${format(point.lower)}`,
    `成交量 ${bar.volume.toLocaleString('zh-CN')} 股`,
    `成交额 ${bar.amount>=1e8 ? price(bar.amount/1e8)+' 亿' : price(bar.amount/1e4)+' 万'}元`].join('\n');
}

export default function DailyPickChart({id,code}:{id:string;code:string}) {
  const {data,error,isPending} = useQuery({
    queryKey:['daily-picks-bars',id,code],
    queryFn:()=>api<{bars:PickBar[]}>('/api/daily-picks/bars?'+new URLSearchParams({id,code})),
    staleTime:Infinity,
    retry:false,
  });
  const bars = data?.bars;
  const indicators = useMemo(()=>dailyIndicators(bars?.map(b=>b.close) ?? []),[bars]);
  const ref = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  useEffect(()=>{
    if (!ref.current || !bars?.length) return;
    const chart = echarts.init(ref.current);
    const dark = theme==='dark';
    const ink = dark?'#ccc':'#666';
    const up = dark?'#ff8188':'#c32936', down = dark?'#57d4af':'#067654';
    const dates = bars.map(bar=>bar.date);
    const zoom = {xAxisIndex:[0,1],start:Math.max(0,100-6000/bars.length),end:100};
    chart.setOption({
      animation:false,
      tooltip:{trigger:'axis',confine:true,renderMode:'richText',axisPointer:{type:'cross'},
        formatter:(params:{dataIndex:number}[])=>params.length ? tooltip(bars[params[0].dataIndex],indicators[params[0].dataIndex]) : ''},
      axisPointer:{link:[{xAxisIndex:'all'}]},
      grid:[{left:56,right:24,top:12,height:'50%'},{left:56,right:24,top:'65%',bottom:64}],
      xAxis:[0,1].map(gridIndex=>({gridIndex,type:'category',data:dates,
        axisLabel:{show:gridIndex===1,color:ink,hideOverlap:true,formatter:(day:string)=>day.slice(5)},axisTick:{show:false}})),
      yAxis:[
        {type:'value',scale:true,axisLabel:{color:ink},splitLine:{lineStyle:{color:dark?'#414148':'#eee'}}},
        {type:'value',gridIndex:1,name:'成交量',nameLocation:'middle',nameRotate:0,nameGap:28,nameTextStyle:{color:ink},show:true,
          axisLabel:{show:false},splitLine:{show:false}},
      ],
      dataZoom:[{...zoom,type:'inside'},{...zoom,type:'slider',height:22,bottom:4,textStyle:{color:ink}}],
      series:[
        {type:'candlestick',name:'日 K',barMaxWidth:22,data:bars.map(b=>[b.open,b.close,b.low,b.high]),
          itemStyle:{color:up,color0:down,borderColor:up,borderColor0:down}},
        ...lines.map(([key,name,lightColor,darkColor])=>({
          type:'line',name,showSymbol:false,silent:true,emphasis:{disabled:true},
          lineStyle:{color:dark?darkColor:lightColor,width:1.5,
            type:key==='upper'||key==='lower'?'dashed':'solid'},
          data:indicators.map(row=>row[key]),
        })),
        {type:'bar',name:'成交量',xAxisIndex:1,yAxisIndex:1,barMaxWidth:22,
          data:bars.map(b=>({value:b.volume,itemStyle:{color:b.close>=b.open?up:down}}))},
      ],
    });
    const resize = new ResizeObserver(()=>chart.resize());
    resize.observe(ref.current);
    return ()=>{resize.disconnect();chart.dispose();};
  },[bars,theme,indicators]);
  if (isPending) return <p>正在加载日 K 线…</p>;
  if (error) return <p role="alert">日 K 线加载失败，{error.message}</p>;
  if (!bars?.length) return <p>该批次暂无日 K 快照</p>;
  const latest=indicators[indicators.length-1];
  return <>
    <div className="dp-indicators" aria-label="批次末日指标">
      {lines.map(([key,name,light,dark])=>
        <span key={key} style={{color:theme==='dark'?dark:light}}>{name} {format(latest[key])}</span>)}
      <span>BOLL (20, 2)</span>
    </div>
    <div ref={ref} className="dp-chart" role="img" aria-label="日 K 线与成交量"/>
  </>;
}
