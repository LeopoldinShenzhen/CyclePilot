# 参与 CyclePilot 开发

使用 Node.js 24，执行 `npm ci --ignore-scripts`。运行时不引入第三方库，TypeScript 使用能被 Node 直接擦除的类型语法。源码相对导入写明 `.ts` 扩展名，编译时转换为 `.js`。

1. 修改协议时同时调整 `protocol/schema.json`、校验器和 [HTTP 手册](docs/protocol.md)。
2. 业务决策使用传入的时间。将新的状态变化和日志提交放在同一事务。为断线重试、重复消息和程序重启写回归测试。
3. 新的外部接口使用临时目录与本地模拟服务，禁止自动连接生产账户。用 `node --test tests/protocol.test.ts` 检查四种身份的交互。
4. 提交前运行 `npm run format`、`npm run typecheck`、`npm run build` 和 `npm test`。Windows 也提供 `npm run test:windows`。三个系统的检查任务见 `.github/workflows/check.yml`。

`npm run test:sim` 执行两万步可复现随机模拟。`node sim/random.ts 12345 5000` 可指定种子与步数。`npm run test:deep` 还会多次强制结束专用子进程并验证落盘记录，以及执行二十万步模拟。`npm run benchmark` 以三百次本地事件、领取与回执计算吞吐和领取延时。只在可比机器与负载下比较结果。
