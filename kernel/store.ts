import { DatabaseSync, type StatementSync } from "node:sqlite"
type Edit = [string, string, string | null]
export type Row = Record<string, any>
export const keyOf = (...parts: unknown[]) => JSON.stringify(parts)
const decode = (r: any) => (r ? JSON.parse(r.body) : undefined)
// Every committed decision stores its complete row changes. The view is replaceable.
export class Ledger {
  db: DatabaseSync
  private statements = new Map<string, StatementSync>()
  private edits: Edit[] | null = null
  at = ""
  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
 PRAGMA busy_timeout=5000;
 PRAGMA journal_mode=WAL;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS journal(seq INTEGER PRIMARY KEY, at TEXT NOT NULL,kind TEXT NOT NULL,info TEXT NOT NULL,delta TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS view_rows(space TEXT NOT NULL,k TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(space,k)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS states ON view_rows(space,json_extract(body,'$.state'));
 CREATE TABLE IF NOT EXISTS run_log(run INTEGER NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(run,seq)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS by_id ON view_rows(space,CAST(k AS INTEGER));
 CREATE INDEX IF NOT EXISTS by_rule ON view_rows(json_extract(body,'$.rule'),CAST(k AS INTEGER)) WHERE space='run';
 CREATE INDEX IF NOT EXISTS by_source ON view_rows(json_extract(body,'$.input.source')) WHERE space='event';
 CREATE INDEX IF NOT EXISTS by_channel ON view_rows(json_extract(body,'$.channel'),json_extract(body,'$.card')) WHERE space='delivery';
 CREATE TABLE IF NOT EXISTS watermark(version INTEGER,seq INTEGER);
 `)
    const m = this.sql("SELECT * FROM watermark").get()
    if (!m || m.version !== 2 || m.seq !== this.seq()) this.rebuild()
  }
  sql(query: string) {
    let st = this.statements.get(query)
    if (!st) {
      st = this.db.prepare(query)
      this.statements.set(query, st)
    }
    return st
  }
  seq() {
    return Number(this.sql("SELECT coalesce(max(seq),0) AS n FROM journal").get()!.n)
  }
  get(space: string, k: unknown) {
    return decode(this.sql("SELECT body FROM view_rows WHERE space=? AND k=?").get(space, String(k)))
  }
  all(space: string): any[] {
    return this.sql("SELECT body FROM view_rows WHERE space=?").all(space).map(decode)
  }
  inState(space: string, state: string): any[] {
    return this.sql("SELECT body FROM view_rows WHERE space=? AND json_extract(body,'$.state')=?")
      .all(space, state)
      .map(decode)
  }
  private apply([s, k, v]: Edit) {
    if (v === null) this.sql("DELETE FROM view_rows WHERE space=? AND k=?").run(s, k)
    else
      this.sql(
        "INSERT INTO view_rows VALUES(?,?,?) ON CONFLICT(space,k) DO UPDATE SET body=excluded.body",
      ).run(s, k, v)
  }
  set(s: string, key: unknown, value: any) {
    if (!this.edits) throw Error("写操作需要事务")
    const e: Edit = [s, String(key), value === undefined ? null : JSON.stringify(value)]
    this.apply(e)
    this.edits.push(e)
    return value
  }
  next(s: string): number {
    return this.set("counter", s, (this.get("counter", s) ?? 0) + 1)
  }
  transaction<T>(at: string, kind: string, info: Row, fn: () => T): T {
    if (this.edits) throw Error("禁止嵌套事务")
    this.db.exec("BEGIN IMMEDIATE")
    this.at = at
    this.edits = []
    try {
      const result = fn()
      if (this.edits.length) {
        const seq = this.sql("INSERT INTO journal(at,kind,info,delta) VALUES(?,?,?,?)").run(
          at,
          kind,
          JSON.stringify(info),
          JSON.stringify(this.edits),
        ).lastInsertRowid
        this.indexRuns(seq, this.edits, info)
        this.sql("UPDATE watermark SET seq=?").run(seq)
      }
      this.db.exec("COMMIT")
      return result
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    } finally {
      this.edits = null
    }
  }
  facts(after = 0, limit = 1000): any[] {
    return this.sql("SELECT seq,at,kind,info FROM journal WHERE seq>? ORDER BY seq LIMIT ?")
      .all(after, limit)
      .map(({ seq, at, kind, info }) => ({ seq, at, kind, ...JSON.parse(String(info)) }))
  }
  private indexRuns(seq: number | bigint, edits: Edit[], info: Row) {
    const ids = new Set<number>()
    if (Number.isSafeInteger(info.run)) ids.add(info.run)
    for (const [space, k, value] of edits) {
      if (space === "run") ids.add(Number(k))
      if (space === "card" && value) {
        const run = JSON.parse(value).run
        if (run) ids.add(run)
      }
    }
    for (const id of ids) this.sql("INSERT INTO run_log VALUES(?,?)").run(id, seq)
  }
  trace(id: number) {
    const run = this.get("run", id)
    const revisions = JSON.stringify([run?.revision, ...(run?.revisions ?? [])])
    return this.sql(
      "SELECT * FROM journal WHERE seq IN (SELECT seq FROM run_log WHERE run=? UNION SELECT value FROM json_each(?)) ORDER BY seq",
    )
      .all(id, revisions)
      .map(({ seq, at, kind, info, delta }) => {
        const fact: Row = { seq, at, kind, ...JSON.parse(String(info)) }
        const edits: Edit[] =
          kind === "rules" && !fact.run
            ? JSON.parse(String(delta)).filter((e: Edit) => e[0] === "run")
            : JSON.parse(String(delta))
        return { fact, edits }
      })
  }
  history(id: number) {
    return this.trace(id).map((x) => x.fact)
  }
  rebuild() {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      this.db.exec("DELETE FROM view_rows; DELETE FROM watermark; DELETE FROM run_log")
      for (const r of this.sql("SELECT seq,info,delta FROM journal ORDER BY seq").iterate()) {
        const edits = JSON.parse(String(r.delta))
        for (const e of edits) this.apply(e)
        this.indexRuns(Number(r.seq), edits, JSON.parse(String(r.info)))
      }
      this.sql("INSERT INTO watermark VALUES(2,?)").run(this.seq())
      this.db.exec("COMMIT")
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
  }
  close() {
    this.db.close()
  }
}
