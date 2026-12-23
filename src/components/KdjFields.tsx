import { Input } from './ui/controls';
export default function KdjFields({buy,sell,disabled,onBuy,onSell}:{buy:string|number;sell:string|number;disabled?:boolean;onBuy:(v:string)=>void;onSell:(v:string)=>void}){
  return <div className="entry-condition"><label>买入 J 值（≤）<Input type="number" required min={-100} max={200} step="any" value={Number.isNaN(buy)?'':buy} disabled={disabled} onChange={e=>onBuy(e.target.value)}/></label><label>卖出 J 值（≥）<Input type="number" required min={-100} max={200} step="any" value={Number.isNaN(sell)?'':sell} disabled={disabled} onChange={e=>onSell(e.target.value)}/></label><small>KDJ（9,3,3），收盘确认信号，下一交易日开盘买卖。买入阈值须小于卖出阈值；J 值可超出 0—100。</small></div>;
}
