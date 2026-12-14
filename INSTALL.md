# 安装 CyclePilot

准备 Node.js 24 或更高版本。Git 用于获取插件、远程安装源及交付流程。离线试跑可直接使用源码，详见 [README](README.md)。需要真实模型时，先在运行 Worker 的系统账户下登录对应 CLI。

## 隔离试用

每个实例使用独立的数据目录和端口。以下命令仅在当前终端指定临时目录，保留用户默认配置。第二个终端也要设置相同的 `CYCLEPILOT_HOME`。

Windows PowerShell 在源码根目录执行

```powershell
$env:CYCLEPILOT_HOME = Join-Path (Get-Location) '.cyclepilot'
node bin/cyclepilot.ts init --agent demo --no-service --port 3381
node bin/cyclepilot.ts up
```

Linux 或 macOS 在源码根目录执行

```sh
export CYCLEPILOT_HOME="$PWD/.cyclepilot"
node bin/cyclepilot.ts init --agent demo --no-service --port 3381
node bin/cyclepilot.ts up
```

第二个终端运行 `node bin/cyclepilot.ts try`。同时启动多个实例时请确保端口不同。若端口已占用，停止该实例，配套修改 `config.json` 的 `url`、`hub.listen` 及适用时的 `hub.publicUrl`。

## 安装到本机

在尚未初始化的数据目录中运行。可将 `demo` 换成已登录的 `codex` 或 `claude`。

| 平台 | 安装并启用登录服务 | 手动启动模式 |
| --- | --- | --- |
| Windows PowerShell | `.\install.ps1 --agent demo` | `.\install.ps1 --agent demo --no-service` |
| Linux、macOS | `sh install.sh --agent demo` | `sh install.sh --agent demo --no-service` |

默认程序安装在 `~/.cyclepilot/app`。Windows 安装脚本将其 `bin` 加入用户 PATH。macOS 和 Linux 使用 `~/.local/bin/cyclepilot`，请确保该目录在 PATH。安装器可将操作手册链接到已存在的本地 Codex 和 Claude 技能目录。指定 `CYCLEPILOT_HOME` 时跳过全局链接和 PATH 修改，使用该目录下 `app/bin` 内的入口。

安装后运行 `cyclepilot doctor`。手动模式先在另一个终端执行 `cyclepilot up`。系统服务分别采用 Windows 任务计划程序、macOS LaunchAgent 和 Linux systemd 用户单元。需要可交互的登录会话才能显示桌面通知。无服务管理器时请保留前台进程。

```sh
cyclepilot service status
cyclepilot service install
cyclepilot service remove
```

同一数据目录只能启动一个实例。切换运行方式前先停止当前实例。`up.pid` 标识运行进程。若非正常退出，服务会检查进程是否仍存在。

## 接入另一台电脑

1. 在 Hub 所在机器创建 `cyclepilot key new worker studio`，妥善保留一次性显示的密钥。
2. 通过受控网络提供 Hub 的 HTTPS 地址。默认回环监听可配合受信任的反向代理使用。卡片链接需要填写 `hub.publicUrl`。
3. 在另一台安装了 Node 的机器上运行 `node bin/cyclepilot.ts join https://hub.example.org --worker studio --key <密钥> --no-service`，替换为实际地址和凭据。运行 `node bin/cyclepilot.ts up`。避免在共享终端及命令历史留下明文密钥。
4. 在 Hub 规则中将该 Agent 的 `worker` 设为 `studio`。工作目录和程序路径都按执行端解释。通过 `status` 确认在线情况。

## 备份、恢复和卸载

`cyclepilot backup` 使用 SQLite 在线备份，把数据库、主密钥、配置、规则和来源秘密放入数据目录下的 `backups`。可指定一个尚不存在或为空的目录。运行资料和外部插件需要另外保留。包含凭据的备份请限制读取权限。

恢复前停止中台和工作进程。运行 `cyclepilot restore 备份目录`，核实提示后继续。恢复会保存此前文件到单独目录。恢复多机实例前请核对工作节点身份，避免让旧进程重复提交。恢复后先运行 `cyclepilot check`，再启动并检查 `status`。

`cyclepilot update` 沿用首次安装时记录的来源。从本地源码执行安装脚本时，请保留该目录。单独下载 [PowerShell 安装脚本](https://raw.githubusercontent.com/LeopoldinShenzhen/CyclePilot/main/install.ps1) 或 [Shell 安装脚本](https://raw.githubusercontent.com/LeopoldinShenzhen/CyclePilot/main/install.sh) 后运行，会从 [CyclePilot 仓库](https://github.com/LeopoldinShenzhen/CyclePilot) 获取项目。安装器优先选择最新的稳定版本标签 `vX.Y.Z`，没有稳定标签时使用默认分支。首次安装前也可以用 `CYCLEPILOT_REPO` 指定可信的本地目录或 Git 地址。建议执行前查看安装脚本和来源。

使用安装器部署的实例可以运行 `cyclepilot uninstall` 移除服务、命令和程序，用户数据保留。源码直接运行时，只需停止服务并自行管理项目目录。
