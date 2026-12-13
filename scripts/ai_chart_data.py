"""Visual evidence uses actual execution reports, including partial fills/open positions."""
import runpy


def chart_data(folder, frame, result, config, actions):
    module = runpy.run_path(str(folder / 'strategy.py'))
    state = module['RuleState']()
    applied, bars = set(), []
    for row in frame.to_dict(orient='records'):
        for action in actions:
            if action['date'] <= row['date'] and action['date'] not in applied:
                state.rebase(action['cashPerShare'], action['shareMultiplier'])
                applied.add(action['date'])
        if row['volume'] > 0:
            current, _ = state.push(row)
        else:
            current = {}
        if row['date'] >= config['start']:
            bars.append({**{k:row[k] for k in ('date','open','high','low','close','volume')},
                         'ma':{str(p):current.get(f'sma:{p}') for p in module['PERIODS']}, 'j':current.get('j')})
    orders = {r['id']:r for r in result.orders_df.to_dict(orient='records')}
    fills = []
    for row in result.executions_df.to_dict(orient='records'):
        order = orders.get(row['order_id'], {})
        fills.append(dict(id=row['id'],date=str(row['timestamp'])[:10],side=row['side'],price=float(row['price']),
                          quantity=float(row['quantity']),commission=float(row['commission']),
                          signalDate=str(order.get('created_at',''))[:10],reason=order.get('tag') or '策略订单成交'))
    return dict(bars=bars,fills=fills,maPeriods=module['PERIODS'],corporateActions=[a for a in actions if a['date'] >= config['start']])
