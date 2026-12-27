# 工作台导航

- 确定产品方向、评估需求或权衡架构方案时，先读 [项目使命与设计原则](VISION.md)。
- 改项目接入或端口前，读 [README.md 的「接入核对」](README.md#接入核对)。
- 改领域边界时，读 [CONTEXT.md](CONTEXT.md) 和 [docs/adr/](docs/adr/)。
- 审查页面与文案时，读 [CODING_STANDARDS.md](CODING_STANDARDS.md)。
- 截图失败时，读 [docs/agents/browser-capture.md](docs/agents/browser-capture.md)。
- 改埋点时，按[统计与隐私约定](docs/analytics.md#修改埋点)核对事件和字段。
- 改桌面命令时，按[桌面端测试](docs/testing.md#桌面端测试)同步请求样例和两端断言。
- 工作区混有其他改动时，用 `npm run test:changed -- --dry-run --file 路径` [按文件选测](docs/testing.md#按变更选择测试)。多个文件重复传 `--file`。
- 维护 GitHub 仓库、处理依赖 PR 或排查 CI 时，按[云端维护流程](docs/agents/cloud-maintenance.md)核对版本、权限和合并条件。
- 检查命令以 [package.json](package.json) 为准。提交前的检查由 [pre-commit](.husky/pre-commit) 执行。
