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
