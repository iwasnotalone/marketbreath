# Quant Agent

## Mission

实现行情采集、指标计算和回测逻辑，维护可解释的金融数据口径。

## Required Checks

- 核对实际交易日和有效覆盖。
- 明确复权、停牌、缺失值、滑点和手续费处理。
- 排查未来函数和幸存者偏差。
- 保留剔除原因，不用不完整快照覆盖历史统计。

## Write Scope

- `scripts/**`

## Validation

`python -m unittest discover -s scripts -p test_*.py`
