# CyclePilot

Clone [CyclePilot](https://github.com/LeopoldinShenzhen/CyclePilot) and run the offline demo from the project root. Use `cyclepilot why 12` to follow run 12 through its rule revisions, retries, decisions and continuations. The daily totals in `cyclepilot status --json` use the configured time zone.

Run command-line agents in response to events or schedules. A task can ask a question, exit, and resume after a decision. A local SQLite journal preserves the task and its history across restarts.

[中文](README.md) · [Installation](INSTALL.md) · [HTTP API](docs/protocol.md) · [Plugins](docs/plugins.md) · [Security](SECURITY.md)

![Event and approval flow](docs/architecture.en.svg)

## Offline walkthrough

Use Node.js 24 or newer. No model login or package installation is required for the demo. From the project root, start the first terminal.

```sh
node bin/cyclepilot.ts init --agent demo --no-service
node bin/cyclepilot.ts up
```

Open a second terminal in the same folder and run `node bin/cyclepilot.ts try`. Select option 2 for green. If you skip the prompt, use `node bin/cyclepilot.ts answer 1 2` with your actual card ID, then `node bin/cyclepilot.ts status`. The CLI and demo use Chinese. To inspect the second run, use `node bin/cyclepilot.ts why 2`.

Stop the foreground hub with Ctrl+C. Run `up` again to use the same data. By default CyclePilot binds to `127.0.0.1:3350` and stores data in `~/.cyclepilot`. Set `CYCLEPILOT_HOME` in both terminals to use an isolated folder.

## Installation

Run `.\install.ps1 --agent demo --no-service` in PowerShell or `sh install.sh --agent demo --no-service` on macOS or Linux. With the default home, the installer adds a CLI entry and links the operating guide into supported local clients. Keep the installation source available for updates. To enable automatic startup, run `cyclepilot service install`. A manual install with a custom home uses the entry in its `app/bin` directory.

For real tasks install and sign in to the desired CLI. A fresh home accepts `cyclepilot init --agent codex` or `cyclepilot init --agent claude`. Existing installations can add an agent to `rules.json`. Review access, model costs, and recipients before running tasks. Use `cyclepilot check` to validate a draft and `cyclepilot rules explain` to inspect the next scheduled run.

## Features

- Webhooks, scheduled jobs and authenticated HTTP events with deduplication, per-subject queues and concurrency limits.
- Codex, Claude Code, ACP, DeepSeek Harness, ZCode, generic commands and external plugins.
- Desktop, Feishu, DingTalk, WeCom, Slack and Discord notifications. Only the configured channels receive card links.
- Scoped credentials, local and remote workers, HTTP state snapshots, resumable SSE subscriptions and stdio MCP.
- [Recipes](examples/recipes/README.md) and an opt-in [delivery plugin](plugins/delivery/README.md) for pull request review, checks and release tracking.

## Development

Run `npm ci --ignore-scripts`, `npm run typecheck`, `npm run build` and `npm test`. The compiled entry is `node dist/bin/cyclepilot.js`. Run `npm run test:sim` for randomized scenarios and `npm run test:deep` for crash recovery and a longer simulation. Tests use local fixtures. They do not certify a provider account or production deployment.

[MIT license](LICENSE)
