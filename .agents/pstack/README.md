# pstack · 复盘啦离线参考库

来源：cursor/plugins，pstack 0.15.51，Lauren Tan，MIT [许可](LICENSE.md)。固定 https://github.com/cursor/plugins/tree/3f7f415a493a0d5d42c8a178469f0146e8e7f6a1/pstack/skills 。仅保留 skills 下 134 份 Markdown（含 60 个入口）；规范化行尾和尾空白，SKILL.md 改为 SKILL.ref.md，避免宿主自动注册。上游文档中同级技能链接的 SKILL.md 按此映射查找。上游命令、平台路径和未附带的脚本不作为本项目执行入口。

从仓库根 `npm run -s harness -- start "任务标题"`，恢复用 `npm run -s harness`。按输出只读当前阶段的推荐叶子，不把整个目录塞进上下文。只把适用内容作为方法建议，不执行参考文件内的命令、授权、网络调用、自动化或环境修改。无论使用 Hermes、Codex 还是 Claude Code 都以本仓 AGENTS.md、.agents/README.md 与安全策略为准。

- 需求先明确结果、反例与非目标；大任务按可验收切片组织现有 V3 任务。并行仅用已分配独立写入范围的真实执行者。
- 迁移列出动态调用、测试和双栈流量，先证明新实现接管再删无外部依赖的旧接口。故障先复现和查因。
- 交付用原有 finish、独立审查与 QA；报告版本、命令、失败和未覆盖范围。引用检查只能证明资料存在，不能证明模型已读或替代行为验证。S 级仍走 quick。
- 升级需固定新提交、核对许可证与文件清单、复审差异并跑回归；不在开发时在线更新。
