# CyclePilot 交付插件

本插件能在 GitHub 上写入状态、更新 PR 描述、切换草稿、同步分支和执行合并。建议先在测试项目使用 `deliver-review` 标签，仅运行审查。生产环境应另外在 GitHub 启用必需检查和人工批准，确保有权编辑 PR 描述的人不能单凭处理说明绕过仓库保护。

## 准备

1. 在固定的一台 Worker 上安装 Git、登录 GitHub CLI（`gh auth status`），并确保 `codex` 或配置的审查命令可用。每个仓库的审查记录、合并锁和状态缓存仅保存在这台机器的 CyclePilot 数据目录下。
2. 在目标仓库创建 `deliver`、`deliver-review`、`deliver-attended` 和 `ask-owner` 标签。
3. 在可信的 `main` 分支添加 `ops/delivery.json`。把示例值替换成真实仓库、工作流和健康地址。没有部署任务时可省略 `ship`，不核对线上版本时省略 `health`。
4. 在 `AGENTS.md` 中添加二级标题 `## 审查要点`，填写项目要求。完整检查需要在打开、重新打开、更新以及草稿转正式时触发。发布检查读取 `main` 上的 push 工作流。

```json
{
  "repo": "example/widgets",
  "internal": ["notes/**/*.md"],
  "check": {
    "workflow": "build.yml",
    "job": "unit-tests",
    "follow_main": true,
    "ready_after_review": false
  },
  "ship": { "workflow": "release.yml" },
  "review": {
    "points": "AGENTS.md",
    "status": "agent-review",
    "xhigh": ["src/payments/**", "src/session/**"]
  },
  "health": {
    "url": "https://widgets.example/health",
    "field": "revision",
    "pattern": "^(?P<sha>[a-f0-9]{40})$",
    "require": { "ready": true }
  }
}
```

## 触发

以下是可合并到 `rules.json` 的轮询配置。把 `local` 改为实际接单机器名。示例目录与轮询脚本都需要替换成 Worker 上真实存在的绝对路径。已有 GitHub Webhook 时可以去掉轮询规则及 `watch` Agent，仅保留另一条规则，并给 `github` 来源设置 `adapter` 和签名密钥。

```json
{
  "sources": { "github": { "name": "GitHub" } },
  "agents": {
    "watch": {
      "worker": "local",
      "use": "command",
      "command": ["node", "/opt/cyclepilot/plugins/delivery/poll.ts", "example/widgets"]
    },
    "release": {
      "worker": "local",
      "use": "delivery",
      "command": ["example/widgets"],
      "timeout": 35
    }
  },
  "rules": [
    {
      "name": "扫描交付请求",
      "when": { "cron": "*/2 * * * *" },
      "to": "watch",
      "cwd": "/opt/jobs",
      "prompt": "检查需要处理的标签",
      "emits": { "source": "github", "types": ["pull_request.labeled", "issues.labeled"] }
    },
    {
      "name": "组件交付",
      "when": { "source": "github", "types": ["pull_request.*", "issues.labeled"] },
      "to": "release",
      "cwd": "/opt/jobs",
      "parallel": 2,
      "prompt": "核对当前 PR 并执行可信交付设置"
    }
  ]
}
```

使用 `cyclepilot check` 验证规则。先给同一仓库内目标为 main 的测试 PR 添加 `deliver-review`，再添加 `deliver`。审查完成前不要移除只审查标签。准备自动交付时单独添加 `deliver`，此时通过审查和 CI 的提交可能立即合并。普通 Issue 的 `ask-owner` 标签会创建提问卡片，收到回答后移除标签，不自动发表评论。

## 审查与追踪

- 插件从 main 读取设置和可信审查要求。它下载 Git 对象并生成文本快照，省略符号链接、二进制文件和过大上下文。快照包含 `changes.txt`、`main/` 与 `changed/`。仓库代码不会被检出或执行。Worker 会保留本地副本。调用审查工具会向其提供差异和审查要求，请先确认目标工具有权接触这些内容。
- 默认由 Codex 执行只读审查。可将 `review.command` 配成可信命令数组。参数中的 `{input}` 将替换为差异文件路径，也会从标准输入收到指令和差异。自定义命令需自行提供隔离环境。标准输出须为 JSON，例如 `{"findings":[{"level":"高","title":"src/job.ts:42 重复扣费","how":"回调重试","text":"同一笔开销会记录两遍"}]}`。
- 高、中风险结论会写入 PR 描述，等待逐项填写处理说明。无需改动时写明“不改，具体原因”，修复时提交代码再申请交付。低风险结论只记录。高风险路径及只审查任务在修改代码后可使用同一 Codex 会话复核一次。遇到阻塞时检查 `delivery` 提交状态。可用 `cyclepilot runs`、`cyclepilot why` 回溯。
- 默认让草稿先转为正式 PR，再并行开展审查与 CI。设置 `check.ready_after_review` 为 `true` 后，审查通过才转正式。必需检查长达十分钟未出现时，插件会尝试切换一次草稿状态。已有排队中的必需任务时会继续等待。等待期间每分钟生成一次复查预约，并携带对应提交、计时及重试记录。
- `review.trusted` 是允许声明开发 Agent 的 GitHub 数字账号列表。插件读取当前提交上的 `delivery-agent/<PR 编号>` 状态，按 description 对应 `review.agents` 的配置。值可以是模型配置、命令配置或空值。空值允许免审，显式要求审查、回退及高风险路径会覆盖免审。
- 追加 `--review-policy owner/standards:ops/review.json` 可以从另一仓库的 main 读取共享策略。配置包含 `reviewers` 命名表、`default` 名称数组，可增设 `low_risk`、`agents` 以及 `trusted_submitters`。追加 `--review-status` 可以适配仓库现有的必需检查名称。
- 交付时只接受当前提交的完整检查及全部必需矩阵任务成功。若选择 `--auto-merge`，插件向 GitHub 请求自动合并。阶段跟踪可配置 `--progress-command`，外部通知可配置 `--notify-command`，均通过程序标准输入接收 JSON。
- `poll.ts --dispatch example/widgets example/api` 按仓库产生 `delivery.example.widgets.pr`、`delivery.example.widgets.issue`、`delivery.example.widgets.unacknowledged` 等独立事件。使用 `--notify-command` 时，退回任务会加上 `deliver-attended` 标签，需配置最后一类事件以跟进退回半小时仍未处理的请求。重新交付或推送新提交会抑制过期提醒。多仓库需要分别绑定可信的目标仓库和规则。

## 发布范围

`action.yml` 是可复用的 GitHub Composite Action。请在目标仓库 main 的发布任务中检出完整历史，再将本插件目录作为 Action 使用。远程引用应固定到审核过的完整提交。输入 `target` 默认使用工作流提交，输出 `release` 与 `superseded`。只有前者为 `true` 且后者为 `false` 才执行发布。若健康地址不可用，插件会保守地要求发布。仅本机测试可以启用 `test-local-health` 访问 `http://127.0.0.1`。

紧急情况下，先暂停相应规则并确认没有相同仓库的活动任务，然后从安装目录手动执行 `node plugins/delivery/run.ts example/widgets --pr 35`。该命令会操作真实仓库，执行前须确认目标仓库和标签。
