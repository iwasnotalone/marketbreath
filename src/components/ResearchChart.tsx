import {useEffect,useRef} from 'react';
import {useTheme} from '../theme';
import * as echarts from 'echarts/core';
import {LineChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,LegendComponent} from 'echarts/components';
import {CanvasRenderer} from 'echarts/renderers';
echarts.use([LineChart,GridComponent,TooltipComponent,LegendComponent,CanvasRenderer]);
export default function ResearchChart({dates,series,label}:{dates:string[];series:{name:string;values:(number|null)[]}[];label:string}){
  const theme=useTheme();
  const ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{const chart=echarts.init(ref.current!);chart.setOption({color:['#0071e3','#b47a22','#168565'],tooltip:{trigger:'axis',confine:true},legend:{bottom:0,textStyle:{color:'#6e6e73'}},grid:{left:12,right:20,top:20,bottom:55,containLabel:true},xAxis:{type:'category',data:dates,boundaryGap:false,axisLabel:{color:'#86868b',formatter:(v:string)=>v.slice(5)},axisLine:{lineStyle:{color:'#d2d2d7'}}},yAxis:{type:'value',scale:true,axisLabel:{color:'#86868b'},splitLine:{lineStyle:{color:theme==='dark'?'#353538':'#e8e8ed'}}},series:series.map(s=>({name:s.name,type:'line',data:s.values,showSymbol:false,smooth:false,lineStyle:{width:2}}))});const ro=new ResizeObserver(()=>chart.resize());ro.observe(ref.current!);return ()=>{ro.disconnect();chart.dispose();};},[dates,series,theme]);
  return <div ref={ref} className="chart research-chart" role="img" aria-label={label}/>;
}
