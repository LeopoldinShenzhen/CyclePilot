import { createHmac, timingSafeEqual } from "node:crypto"

type Input = { headers: Record<string, string | string[] | undefined>; body: Buffer; secret: string }

// Verify the exact bytes before reading any user-provided data.
export default function order({ headers, body, secret }: Input) {
  const signature = headers["x-order-signature"]
  if (!secret || typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature))
    throw Error("缺少订单签名")
  const digest = createHmac("sha256", secret).update(body).digest()
  if (!timingSafeEqual(Buffer.from(signature, "hex"), digest)) throw Error("订单签名不匹配")
  const data = JSON.parse(body.toString("utf8"))
  if (typeof data.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(data.id)) throw Error("需要有效订单编号")
  return [
    {
      id: "created-" + data.id,
      type: "order.created",
      subject: "order/" + data.id,
      summary: "收到订单 " + data.id,
      detail: typeof data.note === "string" ? data.note.slice(0, 4000) : "",
    },
  ]
}
