// Tests of the hosted entry (hosting.ts) with no server: the config's
// decode and its faults (the store's with `store.`), the secret and the
// credentials of the environment (each read once, then deleted), and the
// process's refusals at its start (no argument, a config that is no JSON,
// a store that is not there), each with code 1 and one line on the
// standard error that holds no secret. The host on a MariaDB server, end to
// end: packages/mariadb/tests/hosted.test.ts.

import { expect, test } from "bun:test"
import { Effect, Exit, Redacted } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Credentials } from "@everchat/mariadb/config"
import { credentialsFromEnv, decodeHosted, PASSWORD_VARIABLE, SECRET_VARIABLE, secretFromEnv, USER_VARIABLE } from "./hosting.ts"

const STORE = { server: { socket: "/run/s.sock" }, schema: "acme_dev", pool: 4 }
const HOSTED = { store: STORE, listen: { host: "127.0.0.1", port: 0 }, origins: ["https://app.acme.test"] }

// The failure's message of an effect, or "ok".
const outcome = <A, E>(effect: Effect.Effect<A, E>): string => {
  const exit = Effect.runSyncExit(effect)
  if (Exit.isSuccess(exit)) return "ok"
  const reason = exit.cause.reasons[0]
  return reason?._tag === "Fail" && reason.error instanceof Error ? reason.error.message : String(exit.cause)
}

test("the config decodes as it is written; a fault names its path, the store's with store., and a field more is refused", () => {
  expect(Effect.runSync(decodeHosted(HOSTED))).toEqual(HOSTED)
  expect(outcome(decodeHosted({ ...HOSTED, store: { ...STORE, server: { host: "db", port: 3306 } } }))).toBe(
    "the config is refused: store.server.tls: Expected tls with host: the store connects over TCP only with verified TLS"
  )
  expect(outcome(decodeHosted({ ...HOSTED, store: { ...STORE, server: { host: "db", port: 3306, tls: { rejectUnauthorized: false } } } }))).toBe(
    "the config is refused: store.server.tls.rejectUnauthorized: Unknown field"
  )
  expect(outcome(decodeHosted({ ...HOSTED, listen: { host: "", port: 70_000 }, secret: "x" }))).toBe(
    "the config is refused: secret: Unknown field; listen.host: Expected a host that is not empty; listen.port: Expected a whole number from 0 to 65,535"
  )
  expect(outcome(decodeHosted({ listen: HOSTED.listen, origins: [] }))).toBe("the config is refused: store: Missing key")
  expect(outcome(decodeHosted({ ...HOSTED, store: null }))).toBe("the config is refused: store: Expected object")
})

test("the secret: hexadecimal digits of 32 bytes at least, read once and deleted from the environment; else refused, with no value in the message", () => {
  const hex = "ab".repeat(32)
  const env: Record<string, string | undefined> = { [SECRET_VARIABLE]: hex }
  const secret = Effect.runSync(secretFromEnv(env))
  expect(Redacted.value(secret)).toEqual(new Uint8Array(32).fill(0xab))
  expect(SECRET_VARIABLE in env).toBe(false)
  for (const wrong of [undefined, "", "ab".repeat(31), "zz".repeat(32), "a".repeat(65)]) {
    const env: Record<string, string | undefined> = wrong === undefined ? {} : { [SECRET_VARIABLE]: wrong }
    const told = outcome(secretFromEnv(env))
    expect(told).toBe(`set ${SECRET_VARIABLE} to the host's secret of tokens: hexadecimal digits, 32 bytes at least`)
    expect(SECRET_VARIABLE in env).toBe(false)
  }
})

test("the credentials: the user and the password of the environment, read at the build and deleted; with either one not there, CredentialsFailed", async () => {
  const env: Record<string, string | undefined> = { [USER_VARIABLE]: "everchat", [PASSWORD_VARIABLE]: "pw", OTHER: "kept" }
  const login = await Effect.runPromise(Effect.gen(function*() {
    return yield* (yield* Credentials).get
  }).pipe(Effect.provide(credentialsFromEnv(env))))
  expect({ user: login.user, password: Redacted.value(login.password), env }).toEqual({ user: "everchat", password: "pw", env: { OTHER: "kept" } })
  for (const given of [{ [USER_VARIABLE]: "everchat" }, { [PASSWORD_VARIABLE]: "pw" }, { [USER_VARIABLE]: "", [PASSWORD_VARIABLE]: "pw" }]) {
    const env: Record<string, string | undefined> = { ...given }
    const exit = await Effect.runPromise(Effect.exit(Effect.gen(function*() {
      return yield* (yield* Credentials).get
    }).pipe(Effect.provide(credentialsFromEnv(env)))))
    expect(Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail" ? (exit.cause.reasons[0].error as { _tag: string })._tag : "ok").toBe("CredentialsFailed")
    expect(env).toEqual({})
  }
})

// The entry as a process, with `args`: its code and what it printed.
const run = async (args: ReadonlyArray<string>, env: Record<string, string> = {}) => {
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "hosting.ts"), ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "", ...env }
  })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { code, out, err }
}

test("the process refuses to start, with code 1 and one line on the standard error that holds no secret: no argument, a config that is no JSON, and a store that is not there", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hosting-"))
  expect(await run([])).toEqual({ code: 1, out: "", err: "everchat host: give one argument, the path of the config file\n" })
  const bad = path.join(dir, "bad.json")
  fs.writeFileSync(bad, "{ no json")
  expect(await run([bad])).toEqual({ code: 1, out: "", err: "everchat host: the config file is no JSON\n" })
  const config = path.join(dir, "config.json")
  fs.writeFileSync(config, JSON.stringify({ ...HOSTED, store: { ...STORE, server: { socket: path.join(dir, "no.sock") } } }))
  const password = "pw-" + crypto.randomUUID()
  const secret = "cd".repeat(32)
  const got = await run([config], { [USER_VARIABLE]: "everchat", [PASSWORD_VARIABLE]: password, [SECRET_VARIABLE]: secret })
  expect({ code: got.code, out: got.out, lines: got.err.trimEnd().split("\n").length }).toEqual({ code: 1, out: "", lines: 1 })
  expect(got.err).toStartWith("everchat host: ")
  expect(got.err).not.toContain(password)
  expect(got.err).not.toContain(secret)
}, 15_000)
