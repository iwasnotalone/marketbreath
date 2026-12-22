import {useEffect,useRef,useState} from 'react';
import * as echarts from 'echarts/core';
import {CandlestickChart,LineChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,LegendComponent,DataZoomComponent,TitleComponent,AxisPointerComponent} from 'echarts/components';
import {CanvasRenderer} from 'echarts/renderers';
import {useTheme} from '../theme';

echarts.use([CandlestickChart,LineChart,GridComponent,TooltipComponent,LegendComponent,DataZoomComponent,TitleComponent,AxisPointerComponent,CanvasRenderer]);
export type Candle={date:string;open:number;close:number;low:number;high:number};
type Props={records:{date:string;up:number;down:number}[];candles:Candle[];start:string;end:string;onRange:(start:string,end:string)=>void};

export default function BreadthChart({records,candles,start,end,onRange}:Props){
  const theme=useTheme();
  const element=useRef<HTMLDivElement>(null);
  const instance=useRef<echarts.ECharts|null>(null);
  const display=useRef<(Pick<Props,'records'|'candles'> & {theme:typeof theme})|null>(null);
  const range=useRef<[string,string]|null>(null);
  const [pressed,setPressed]=useState(false);
  const callback=useRef(onRange);callback.current=onRange;
  useEffect(()=>{
    const chart=echarts.init(element.current!);instance.current=chart;
    chart.on('datazoom',()=>{
      const dates=display.current?.records;
      if(!dates?.length)return;
      const option=chart.getOption() as {dataZoom:{start:number;end:number}[]};
      const zoom=option.dataZoom[0];
      const first=Math.round(zoom.start/100*(dates.length-1));
      const last=Math.round(zoom.end/100*(dates.length-1));
      if(dates[first]&&dates[last]){
        range.current=[dates[first].date,dates[last].date];
        callback.current(...range.current);
      }
    });
    // A refresh during a gesture must not rebuild the active slider handles.
    const host=element.current!;
    const press=()=>setPressed(true);
    const release=()=>setPressed(false);
    host.addEventListener('pointerdown',press);
    window.addEventListener('pointerup',release);
    window.addEventListener('pointercancel',release);
    window.addEventListener('blur',release);
    const observer=new ResizeObserver(()=>chart.resize());observer.observe(host);
    return ()=>{
      host.removeEventListener('pointerdown',press);
      window.removeEventListener('pointerup',release);
      window.removeEventListener('pointercancel',release);
      window.removeEventListener('blur',release);
      observer.disconnect();chart.dispose();instance.current=null;display.current=null;
    };
  },[]);
  useEffect(()=>{
    const chart=instance.current;
    if(!chart||pressed)return;
    // The live point is recreated even when only the selected range changed.
    const prev=display.current;
    if(prev && prev.theme===theme && prev.records.length===records.length && prev.candles.length===candles.length &&
      records.every(({date,up,down},i)=>{
        const row=prev.records[i];return row.date===date && row.up===up && row.down===down;
      }) && (prev.candles===candles || candles.every(({date,open,close,low,high},i)=>{
        const row=prev.candles[i];return row.date===date && row.open===open && row.close===close && row.low===low && row.high===high;
      }))){
      if(range.current?.[0]!==start || range.current?.[1]!==end){
        chart.dispatchAction({type:'dataZoom',startValue:start,endValue:end},{silent:true});
        range.current=[start,end];
      }
      return;
    }
    const dates=records.map(row=>row.date);
    const byDate=new Map(candles.map(row=>[row.date,row]));
    const ink=theme==='dark'?'#d2d2d7':'#515159';
    chart.setOption({animation:false,color:['#d74745','#168565'],
      title:[{text:'中证全指 · 000985',left:12,top:'48%',textStyle:{fontSize:16,color:ink}},
        {text:'每日涨跌家数',left:12,top:8,textStyle:{fontSize:16,color:ink}}],
      tooltip:{trigger:'axis',confine:true,axisPointer:{type:'cross'}},
      axisPointer:{link:[{xAxisIndex:[0,1]}]},
      legend:{data:['上涨','下跌'],top:8,right:12,textStyle:{color:ink}},
      grid:[{left:68,right:24,top:'55%',bottom:100},{left:68,right:24,top:48,height:'34%'}],
      xAxis:[0,1].map(gridIndex=>({gridIndex,type:'category',data:dates,boundaryGap:true,axisLabel:{color:ink,formatter:(date:string)=>date.slice(5)},axisLine:{lineStyle:{color:'#86868b'}}})),
      yAxis:[{gridIndex:0,scale:true,name:'点'},{gridIndex:1,min:0,name:'家'}].map(axis=>({...axis,type:'value',axisLabel:{color:ink},nameTextStyle:{color:ink},splitLine:{lineStyle:{color:theme==='dark'?'#353538':'#e8e8ed'}}})),
      dataZoom:[{type:'slider',xAxisIndex:[0,1],left:68,right:24,bottom:8,height:40,filterMode:'filter',showDataShadow:false,
        startValue:start,endValue:end,brushSelect:false,handleSize:'105%',
        handleIcon:'path://M4 0H22Q26 0 26 4V36Q26 40 22 40H4Q0 40 0 36V4Q0 0 4 0Z M9 11V29 M17 11V29',
        handleStyle:{color:'#175ac4',borderColor:'#fff',borderWidth:2},emphasis:{handleStyle:{color:'#103f94'}},
        backgroundColor:theme==='dark'?'#252b36':'#e4ebf5',borderColor:theme==='dark'?'#98b4da':'#7186a4',
        fillerColor:theme==='dark'?'#4775ab':'#93bdf5',textStyle:{color:ink}},
        {type:'inside',startValue:start,endValue:end,xAxisIndex:[0,1],filterMode:'filter',zoomOnMouseWheel:'ctrl',moveOnMouseWheel:false}],
      series:[{name:'中证全指',type:'candlestick',xAxisIndex:0,yAxisIndex:0,itemStyle:{color:'#d74745',color0:'#168565',borderColor:'#d74745',borderColor0:'#168565'},
        data:dates.map(date=>{const row=byDate.get(date);return row?[row.open,row.close,row.low,row.high]:['-','-','-','-'];})},
        ...([{key:'up',name:'上涨'},{key:'down',name:'下跌'}] as const).map(({key,name})=>({name,type:'line',xAxisIndex:1,yAxisIndex:1,showSymbol:false,lineStyle:{width:2},data:records.map(row=>row[key])}))]});
    display.current={records,candles,theme};
    range.current=[start,end];
  },[records,candles,theme,start,end,pressed]);
  return <div ref={element} className="breadth-linked-chart" role="img" aria-label="中证全指日K线与每日涨跌家数联动图，底部滑块同步选择时间范围"/>;
}