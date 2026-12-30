# V5 · Superpowers 项目适配协议

S 按[快速通道](../../docs/api/dev-067.md)单人自验，跳过下列流程。M 低风险局部修改可单人开发和验证。复杂、跨模块或高风险任务按[协作规则](../README.md#按任务分配模型与上下文)委派并独立审查和 QA。L 走完整 V3 流程，XL 加做高风险专项门禁。

不启用全局插件。非 S 任务在实际任务树启动 `npm run -s harness -- start "标题"`，把输出 skills 作为按需加载列表，文件变化后 `npm run -s harness` 重算。已有同名技能优先用 skill_view；没有技能加载器时执行下面对应条目。不要一次读取所有技能。CLI 只路由，不会启动模型。

- brainstorming：仅未决架构或需求冲突时比较两个方案，已确认需求不重复提问。
- writing-plans：复用 specs/dev-XXX.yaml 的 objective / writeScope / covers / validation，不另建计划或队列。
- systematic-debugging：在实际运行副本复现，核对 PID、服务路径、接口、来源，找到能证伪的原因；`npm run -s harness -- diagnose "复现及观察结果" "根因及对照证据"`，不记录凭据。
- test-driven-development：先新增或修改最小回归测试，运行 `npm run -s harness -- red server/billing.test.mjs`，确认断言失败后再写业务代码。关键业务必须绑定红绿证据，check/finish 自动复跑。改测试后需重新建立红灯，不能靠改断言过关。Python 用 scripts/test_*.py。
- requesting-code-review / receiving-code-review：现有独立 reviewer 只看 diff 与反例；先复现审查发现，再修复，交独立 QA 验收。
- verification-before-completion：运行 finish，需审计时 audit。仅检查通过不等于已部署。运行环境验收另跑 runtime，并实测功能：UI 操作、接口回读、采样时间与错误路径。没有业务实测时只能报代码已验证，不报已生效。开发任务在 handoff 前执行；历史 V3 协调器本身不替代 V5 的 finish。
## 技术选型
先查现有组件和依赖，再对照维护中的主流实现。通用控件从 src/components/ui/controls 复用；样式优先 Tailwind，图标 Lucide，表格交互 TanStack Table，图表保留 ECharts。自研通用能力前说明现有方案缺口。

## 项目内 pstack 执行规则

非 S 任务在 start 和 resume 读取 pstack 推荐。先按本地 [Poteto-mode](../pstack/skills/poteto-mode/SKILL.ref.md) 选一个主流程，按实际范围补充专项。标题只作提示。路径是离线参考，按 [本仓边界](../pstack/README.md) 执行。记录写入现有工作记录，不新建任务系统。

1. 复述可观察目标、反例、非目标和证据来源。故障优先 Bug Fix，其次性能、功能、重构、调查。故障记录环境、最小输入、预期和实测，改变单一变量证明根因，走 diagnose。不能复现时标注假设和缺失证据，不宣称已修复。
2. 复杂选型用 Arena。列出至少两个可行方案（含复用现有实现），先固定正确性、维护成本和性能约束，再用同一输入比较最小原型或已有证据，记录淘汰原因。按项目分工规则决定是否并行。
3. 队列、订单、额度等有状态变化时用 Statechart。列出起点、事件、守卫、终点和副作用，画 Mermaid 状态图。把非法路径、重复事件、超时重试与终态回放转成测试，例如同一任务重试后只扣费一次。记录最短反例。未跑形式化工具时只报告图和测试覆盖。
4. 行为变更走 TDD。先以外部行为写红灯，排除夹具和环境错误，做最小实现，绿灯后重构并复跑。关键路径沿用上文 red 门禁。按[业务操作与验证](business-checks.md)执行 Control 和 Verification。
5. 性能结论走 Benchmark Checklist。固定机器、数据快照、并发、缓存条件和计时边界，分开冷启动与预热，交替重复基线和候选，记录样本数、中位数、尾延迟和失败率。输出不等价或波动掩盖差异时不报提速。局部数字需与端到端耗时分别报告。
6. finish 前对本次 diff 做 Unslop。删除多余包装、重复逻辑和无意义注释，保留业务校验、诊断和兼容分支，复跑相关测试。随后 Interrogate 独立寻找反例，按项目规则复用 reviewer，有多个可用模型时独立审查后合并。记录位置、输入、预期、实测、命令及退出码。无法验证的风险单列，区分自查、独立审查和多模型审查。修复后复核变动点，QA 分报模拟与实测。
