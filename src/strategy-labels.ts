export const entryLabel=(s:{entryMode?:unknown;maPeriod?:unknown;buyPrice?:unknown;jBuy?:unknown})=>s.entryMode==='kdj'?`J ≤ ${s.jBuy??0}`:s.entryMode==='ma'?`MA${s.maPeriod}`:`${s.buyPrice} 元`;
export const exitLabel=(s:{entryMode?:unknown;sellPrice?:unknown;jSell?:unknown})=>s.entryMode==='kdj'?`J ≥ ${s.jSell??100}`:`${s.sellPrice} 元`;
