export default function EntryConditionFields({mode,period,disabled,onMode,onPeriod}:{mode:string;period:number|string;disabled?:boolean;onMode:(mode:'fixed'|'ma'|'kdj')=>void;onPeriod:(period:string)=>void}){
  return <div className="entry-condition"><label>买入方式<select aria-label="买入方式" value={mode} disabled={disabled} onChange={e=>onMode(e.target.value as 'fixed'|'ma'|'kdj')}><option value="fixed">固定价格买入</option><option value="ma">触及均线买入</option><option value="kdj">KDJ J 值买卖</option></select></label>
    {mode==='ma'&&<><div className="ma-presets">{[20,60,250].map(n=><button type="button" key={n} disabled={disabled} aria-pressed={Number(period)===n} onClick={()=>onPeriod(String(n))}>{n===250?'年线 MA250':`MA${n}`}</button>)}</div><label>均线周期（交易日）<input type="number" min={2} max={250} step={1} required value={period} disabled={disabled} onChange={e=>onPeriod(e.target.value)}/></label><small>取前一交易日及之前的收盘均价，作为当日触及买入价。支持自定义 2—250 日周期。</small></>}
  </div>;
}
