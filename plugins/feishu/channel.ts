import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { consume, source, type Card, type ChannelContext, type Hub } from "../channel.ts"
import { executable } from "../program.ts"

const plain = (content: string) => ({ tag: "plain_text", content })
const paragraph = (content: string) => ({ tag: "div", text: plain(content) })

export function render(card: Card) {
  const active = card.state === "open" && !card.fyi
  const question = card.kind === "ask"
  const elements: Record<string, any>[] = []
  if (card.text) elements.push(paragraph(card.text))
  if (active) {
    if (question) {
      for (const [choice, label] of (card.options ?? []).entries()) {
        elements.push({
          tag: "interactive_container",
          border_color: card.recommend === choice ? "blue" : "grey",
          corner_radius: "8px",
          behaviors: [{ type: "callback", value: { card: card.id, choice } }],
          elements: [paragraph(choice + 1 + ". " + label)],
        })
      }
    }
    elements.push({
      tag: "form",
      name: "cyclepilot_" + card.id,
      elements: [
        {
          tag: "input",
          name: "note",
          placeholder: plain(question ? "输入其他答案" : "处理说明（选填）"),
          required: question,
        },
        {
          tag: "button",
          name: (question ? "ask_text_submit_" : "handling_note_submit_") + card.id,
          text: plain(question ? "提交回答" : "已处理"),
          type: "primary",
          form_action_type: "submit",
          behaviors: [{ type: "callback", value: { card: card.id } }],
        },
      ],
    })
  } else {
    const selected = card.answer || (card.choice == null ? null : card.options?.[card.choice])
    if (question) {
      const answer = selected ? "你的选择「" + selected + "」" : ""
      const status =
        card.state === "closed" ? "无需继续决定" : card.state === "done" ? "已执行" : "已记录，等待执行"
      elements.push(
        paragraph([answer, status + (card.result ? "：" + card.result : "")].filter(Boolean).join(" · ")),
      )
    } else if (!card.fyi) {
      if (selected) elements.push(paragraph("处理说明：" + selected))
      elements.push(paragraph(card.result || "已结束"))
    }
  }
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: active ? (question ? "orange" : "blue") : "green",
      title: plain(card.title),
      ...(source(card) ? { subtitle: plain(source(card)) } : {}),
    },
    body: { elements },
  }
}

function decode(value: unknown) {
  if (typeof value !== "string") return value as any
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

/** Accept both flattened lark-cli rows and the card.action.trigger envelope. */
export async function handleClick(hub: Hub, row: string) {
  const payload = decode(row)
  const data = payload?.event ?? payload?.data ?? payload
  if (!data) return
  const by = data.operator_id ?? data.operator?.open_id
  const ref = data.message_id ?? data.context?.open_message_id
  if (typeof by !== "string" || !by || typeof ref !== "string" || !ref) return
  const name = data.action_name ?? data.action?.name
  const form = /^(handling_note|ask_text)_submit_([1-9]\d*)$/.exec(name)
  if (form) {
    const note = decode(data.form_value ?? data.action?.form_value)?.note
    const text = typeof note === "string" ? note.trim() : ""
    if (form[1] === "ask_text" && !text) return
    await hub.answer(Number(form[2]), {
      by,
      ref,
      ...(form[1] === "handling_note" ? { choice: 0 } : {}),
      ...(text ? { text } : {}),
    })
    return
  }
  const value = decode(data.action_value ?? data.action?.value)
  if (
    Number.isSafeInteger(value?.card) &&
    value.card > 0 &&
    Number.isSafeInteger(value.choice) &&
    value.choice >= 0
  ) {
    await hub.answer(value.card, { by, ref, choice: value.choice })
  }
}

function lark(program: string, args: string[], signal: AbortSignal, input = ""): Promise<any> {
  return new Promise((done, fail) => {
    const cmd = executable(program, args)
    const proc = spawn(cmd.program, cmd.args, { windowsHide: true, timeout: 30000, signal })
    let output = "",
      err = ""
    proc.stdout.setEncoding("utf8").on("data", (v) => {
      if (output.length < 1000000) output += v
    })
    proc.stderr.setEncoding("utf8").on("data", (v) => {
      if (err.length < 5000) err += v
    })
    proc.stdin.on("error", () => {}).end(input)
    proc.once("error", (e: any) =>
      fail(new Error("无法启动 lark-cli，请确认安装和可执行路径 · " + (e.code ?? "未知错误"))),
    )
    proc.once("close", (code) => {
      const response = decode(output)
      if (code === 0 && response && response.ok !== false && !response.code) return done(response)
      const error =
        response?.error ??
        decode(err)?.error ??
        err
          .split(/\r?\n/)
          .map((line) => decode(line)?.error)
          .find(Boolean)
      const reason = String(error?.message ?? response?.msg ?? "请核对机器人授权、收件人和网络连接")
      const auth = String(error?.console_url ?? err).match(
        /https:\/\/open\.feishu\.cn\/app\/[\w-]+\/auth/,
      )?.[0]
      const missing = error?.subtype === "missing_scope" || error?.type === "authorization"
      const help = missing
        ? "飞书应用缺少授权，请在开发者后台核对机器人权限" + (auth ? " " + auth : "")
        : "飞书请求未成功"
      fail(new Error(help + "。" + reason.slice(0, 180)))
    })
  })
}

async function listen(program: string, ctx: ChannelContext) {
  while (!ctx.signal.aborted) {
    const cmd = executable(program, ["event", "consume", "card.action.trigger", "--as", "bot"])
    const proc = spawn(cmd.program, cmd.args, { signal: ctx.signal, windowsHide: true })
    let err = ""
    const ended = new Promise<void>((done) => {
      proc.once("error", (e: any) => {
        err = e.code ?? "failed"
        done()
      })
      proc.once("close", () => done())
    })
    proc.stdin.end()
    proc.stderr.on("data", (v) => {
      if (err.length < 4000) err += v
    })
    const reader = createInterface({ input: proc.stdout, crlfDelay: Infinity })
    reader.on("line", (line) => {
      void handleClick(ctx.hub, line).catch(() =>
        ctx.log("未能保存回答，请核对通知通道的 answerers 和消息编号"),
      )
    })
    await ended
    reader.close()
    if (ctx.signal.aborted) return
    const busy = /another|connection|conflict|concurrent|already|连接/i.test(err)
    ctx.log(
      busy
        ? "飞书应用存在其他事件连接，当前无法收到卡片点击，1 分钟后再试"
        : "lark-cli 监听已断开，请检查登录和订阅权限" +
            (err === "ENOENT" ? "，找不到可执行文件 (ENOENT)" : ""),
    )
    await delay(busy ? 60000 : 10000, undefined, { signal: ctx.signal }).catch(() => {})
  }
}

export default async function feishu(ctx: ChannelContext) {
  const program = ctx.options.lark ?? "lark-cli"
  const user =
    ctx.options.user ?? (await lark(program, ["auth", "status"], ctx.signal)).identities?.user?.openId
  if (!user) throw new Error("飞书未设置用户，请配置 user 或登录 lark-cli")
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, ctx.signal])
  const listener = listen(program, { ...ctx, signal }).catch((error) => ctx.log(String(error)))
  try {
    await consume(ctx, async (card) => {
      const content = JSON.stringify(render(card))
      if (card.ref) {
        try {
          await lark(
            program,
            ["im", "messages", "patch", "--message-id", card.ref, "--as", "bot", "--data", "-"],
            signal,
            JSON.stringify({ content }),
          )
          return card.ref
        } catch (error) {
          if (card.state === "open" || signal.aborted) throw error
        }
      }
      const key = "cyclepilot-card-" + card.id + (card.ref ? "-v" + card.version : "")
      const result = await lark(
        program,
        [
          "im",
          "+messages-send",
          "--as",
          "bot",
          "--user-id",
          user,
          "--msg-type",
          "interactive",
          "--idempotency-key",
          key,
          "--content",
          content,
        ],
        signal,
      )
      const id = result.data?.message_id
      if (!id) throw new Error("飞书未返回消息编号")
      return card.ref ?? id
    })
  } finally {
    controller.abort()
    await listener
  }
}
