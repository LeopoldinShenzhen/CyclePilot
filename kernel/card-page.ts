const html = (s: string) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
export function cardPage(c: any) {
  const options = (c.options ?? [])
    .map(
      (o: string, i: number) =>
        '<button name="choice" value="' +
        i +
        '">' +
        html(o) +
        (i === c.recommend ? " · 推荐" : "") +
        "</button>",
    )
    .join("")
  const actions =
    c.kind === "ask"
      ? options +
        '</form><form method="post"><textarea name="text" required maxlength="4000" placeholder="或输入其他回答"></textarea><button>提交回答</button>'
      : "<button>已处理</button>"
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CyclePilot · 决策卡片</title><style>body{background:#edf4f3;color:#122e35;font:17px/1.6 system-ui;margin:6vh 5vw}main{max-width:32rem;margin:auto;background:white;padding:clamp(20px,5vw,45px);border-radius:16px;overflow-wrap:anywhere}small{color:#12756e}h1{font-size:1.6em}p{white-space:pre-wrap}button,textarea{padding:14px;margin:5px 0;width:100%;font:inherit;border-radius:9px;border:1px solid #abcac9;box-sizing:border-box}button{background:#006e63;color:white;cursor:pointer}button:hover{background:#004940}</style><main><small>CyclePilot · #' +
    c.id +
    " " +
    html(c.rule) +
    "</small><h1>" +
    html(c.title) +
    "</h1><p>" +
    html(c.text) +
    "</p>" +
    (c.state === "open"
      ? '<form method="post">' + actions + "</form>"
      : "<strong>已记录 " + html(c.answer ?? c.result) + "</strong>") +
    "</main></html>"
  )
}
