// Tests of the hosted entry (main.ts) with no MariaDB server: the config's
// decode and its faults (the store's with `store.`), `listen.host` (a
// host's name or an IP address, and nothing else), the address that it
// prints (IPv6 in brackets), where the login comes from (`login`), the
// secret, the credentials and the gateway of the environment (each read
// once, then deleted), where the config comes from (a file, or the
// variable), and the process's refusals at its start (no config, two, one
// that is no JSON, a store that is not there), each with code 1 and one line on the standard error that
// holds no secret and no value of `listen.host`. The host on a MariaDB server, end to end:
// packages/host/tests/hosted.test.ts.

import { expect, test } from "bun:test"
import * as BunServices from "@effect/platform-bun/BunServices"
import { Effect, Exit, Layer, Redacted } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Credentials, NAME_MAX } from "@everchat/mariadb/config"
import { TABLES } from "@everchat/mariadb/tables"
import { DEFAULTS, HOSTED_LIMITS, MARK, NAME_MAX as FUNCTION_MAX, VERSION } from "@everchat/mcp"
import { HOSTED_ANSWERS } from "@everchat/mcp/http"
import {
  addressOf,
  CONFIG_VARIABLE,
  credentialsFromEnv,
  credentialsOf,
  decodeHosted,
  gatewayFromEnv,
  type Hosted,
  isListenHost,
  KEY_VARIABLE,
  listenFault,
  PASSWORD_VARIABLE,
  PROVIDER_VARIABLE,
  readConfig,
  SECRET_VARIABLE,
  secretFromEnv,
  URL_VARIABLE,
  USER_VARIABLE
} from "./main.ts"
import { CALLS } from "./provider.ts"

const STORE = { server: { socket: "/run/s.sock" }, schema: "acme_dev", stage: "acme_dev", pool: 4 }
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
    "the config is refused: secret: Unknown field; listen.host: Expected a host's name or an IP address; listen.port: Expected a whole number from 0 to 65,535"
  )
  expect(outcome(decodeHosted({ listen: HOSTED.listen, origins: [] }))).toBe("the config is refused: store: Missing key")
  expect(outcome(decodeHosted({ ...HOSTED, store: null }))).toBe("the config is refused: store: Expected object")
})

test("the login's source: a secret of AWS by its name or ARN, its region optional; every other form is refused, by its path and with no value", () => {
  for (const login of [{ aws: { secret: "acme_dev/everchat" } }, { aws: { secret: "arn:aws:secretsmanager:eu-west-1:123456789012:secret:acme_dev-AbCdEf", region: "eu-west-1" } }]) {
    expect(Effect.runSync(decodeHosted({ ...HOSTED, login }))).toEqual({ ...HOSTED, login })
  }
  const secret = "Expected a secret's name or ARN: 1 to 2,048 characters, no space"
  for (
    const [login, fault] of [
      ["environment", "login: Expected object"],
      [{}, "login.aws: Missing key"],
      [{ aws: {} }, "login.aws.secret: Missing key"],
      [{ aws: { secret: "" } }, "login.aws.secret: " + secret],
      [{ aws: { secret: "a b" } }, "login.aws.secret: " + secret],
      [{ aws: { secret: "a".repeat(2_049) } }, "login.aws.secret: " + secret],
      [{ aws: { secret: "a", region: "EU West" } }, "login.aws.region: Expected a region's name"],
      [{ aws: { secret: "a" }, password: "pw" }, "login.password: Unknown field"]
    ] as const
  ) {
    expect(outcome(decodeHosted({ ...HOSTED, login }))).toBe("the config is refused: " + fault)
  }
})

test("with a login of AWS, the two variables of the environment are deleted and not used; with none, they are the login", async () => {
  const env: Record<string, string | undefined> = { [USER_VARIABLE]: "everchat", [PASSWORD_VARIABLE]: "pw", OTHER: "kept" }
  // The SDK's client is made, and sends nothing before the first read.
  await Effect.runPromise(Effect.scoped(Layer.build(credentialsOf({ aws: { secret: "acme_dev/everchat", region: "eu-west-1" } }, env))))
  expect(env).toEqual({ OTHER: "kept" })
  const got = await Effect.runPromise(Effect.flatMap(Credentials, (one) => one.get).pipe(Effect.provide(credentialsOf(undefined, { [USER_VARIABLE]: "everchat", [PASSWORD_VARIABLE]: "pw" }))))
  expect([got.user, Redacted.value(got.password)]).toEqual(["everchat", "pw"])
})

// A key of the file is the caller's text: the entry prints a refusal on the
// standard error, so a key with a line break must add no line there, and a
// long key no more than NAME_MAX characters of it, in the store's part and
// in the entry's own.
test("a key that is not plain is quoted, escaped and cut in a refusal: no line break, no long key, in the entry's part and the store's", () => {
  const injected = "x\nhttp://127.0.0.1:1"
  const long = "k".repeat(NAME_MAX + 1000)
  const refusal = outcome(decodeHosted({ ...HOSTED, [injected]: 1, listen: { ...HOSTED.listen, [long]: 2 }, store: { ...STORE, [injected]: 3 } }))
  expect(refusal).toBe(
    `the config is refused: "x\\u000ahttp://127.0.0.1:1": Unknown field; listen."${"k".repeat(NAME_MAX)}"...: Unknown field`
  )
  expect(outcome(decodeHosted({ ...HOSTED, store: { ...STORE, [injected]: 3, server: { socket: "/s", [long]: 4 } } }))).toBe(
    `the config is refused: store."x\\u000ahttp://127.0.0.1:1": Unknown field; store.server."${"k".repeat(NAME_MAX)}"...: Unknown field`
  )
  expect(refusal).not.toContain("\n")
})

test("the instructions: a text of at most 32,768 bytes of UTF-8, or none; a refusal names the field and holds nothing of the text", () => {
  for (const instructions of ["", "Answer in French.", "x".repeat(32_768), "é".repeat(16_384)]) {
    expect(Effect.runSync(decodeHosted({ ...HOSTED, instructions })).instructions).toBe(instructions)
  }
  for (const wrong of ["x".repeat(32_769), "é".repeat(16_385)]) {
    expect(outcome(decodeHosted({ ...HOSTED, instructions: wrong }))).toBe("the config is refused: instructions: Expected a text of at most 32768 bytes")
  }
  expect(outcome(decodeHosted({ ...HOSTED, instructions: null }))).toBe("the config is refused: instructions: Expected string")
})

test("listen.host: a host's name as DNS has it, an IPv4 address or an IPv6 address with no zone, and nothing else; a refusal names the field and never the value", () => {
  for (const host of ["localhost", "app.acme.test", "a-1.b2", "x".repeat(63), ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61)].join("."), "127.0.0.1", "0.0.0.0", "::", "::1", "2001:db8::7", "::ffff:192.0.2.1"]) {
    expect({ host, ok: isListenHost(host) }).toEqual({ host, ok: true })
    expect(outcome(decodeHosted({ ...HOSTED, listen: { host, port: 0 } }))).toBe("ok")
  }
  const SECRET = "hunter2-" + crypto.randomUUID()
  for (
    const host of [
      "",
      `user:${SECRET}@db.acme.test`,
      `${SECRET}@db`,
      "db.acme.test:8080",
      "http://db.acme.test",
      "db.acme.test/x",
      "db acme",
      "-db",
      "db-",
      "db..test",
      ".db",
      "x".repeat(64),
      ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(62)].join("."),
      "256.1.1.1",
      "[::1]",
      `fe80::1%${SECRET}`,
      "fe80::1%eth0",
      "db\n",
      "db_1"
    ]
  ) {
    expect({ host, ok: isListenHost(host) }).toEqual({ host, ok: false })
    const told = outcome(decodeHosted({ ...HOSTED, listen: { host, port: 0 } }))
    expect(told).toBe("the config is refused: listen.host: Expected a host's name or an IP address")
  }
})

test("the printed address: a host's name and an IPv4 address as they are, an IPv6 address in brackets", () => {
  expect(addressOf("127.0.0.1", 8080)).toBe("http://127.0.0.1:8080")
  expect(addressOf("app.acme.test", 80)).toBe("http://app.acme.test:80")
  expect(addressOf("::1", 8080)).toBe("http://[::1]:8080")
  expect(addressOf("2001:db8::7", 1)).toBe("http://[2001:db8::7]:1")
  expect(new URL(addressOf("::1", 8080)).port).toBe("8080")
})

test("why the server could not listen: the platform's code of the error only, never its message", () => {
  const error = Object.assign(new Error("Failed to start server on user:pw@host"), { code: "EADDRINUSE" })
  expect(listenFault(error)).toBe("EADDRINUSE")
  expect(listenFault(Object.assign(new Error("x"), { code: "EADDRNOTAVAIL" }))).toBe("EADDRNOTAVAIL")
  for (const wrong of [new Error("user:pw@host"), Object.assign(new TypeError("baseURI can't have a username or password"), { code: "ERR_INVALID_ARG_TYPE" }), { code: "user:pw" }, "EADDRINUSE", null]) {
    expect(listenFault(wrong)).toBe("an error")
  }
})

test("the gateway: the address and the key of the environment, read once and deleted; with either not there, or an address that is refused, GatewayError with no value in it", () => {
  const env: Record<string, string | undefined> = { [URL_VARIABLE]: "http://127.0.0.1:9/v1/", [KEY_VARIABLE]: "k-1", OTHER: "kept" }
  const gateway = Effect.runSync(gatewayFromEnv(env))
  expect({ address: gateway.address, key: Redacted.value(gateway.key), env }).toEqual({ address: "http://127.0.0.1:9", key: "k-1", env: { OTHER: "kept" } })
  for (const given of [{ [URL_VARIABLE]: "http://127.0.0.1:9" }, { [KEY_VARIABLE]: "k-1" }, { [URL_VARIABLE]: "", [KEY_VARIABLE]: "k-1" }]) {
    const env: Record<string, string | undefined> = { ...given }
    expect(outcome(gatewayFromEnv(env))).toBe(`set ${URL_VARIABLE} and ${KEY_VARIABLE}, the address and the key of the inference gateway`)
    expect(env).toEqual({})
  }
  const told = outcome(gatewayFromEnv({ [URL_VARIABLE]: "http://user:secret-pw@127.0.0.1:9", [KEY_VARIABLE]: "k-1" }))
  expect(told).toBe("the inference gateway's address has a user name or a password")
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

test("the config of the variable: read once and deleted from the environment, also when a file is given too", async () => {
  const read = (file: string | undefined, env: Record<string, string | undefined>) =>
    Effect.runPromise(Effect.exit(readConfig(file, env)).pipe(Effect.provide(BunServices.layer)))
  const env: Record<string, string | undefined> = { [CONFIG_VARIABLE]: JSON.stringify(HOSTED), OTHER: "kept" }
  expect(await read(undefined, env)).toEqual(Exit.succeed(HOSTED))
  expect(env).toEqual({ OTHER: "kept" })
  const both: Record<string, string | undefined> = { [CONFIG_VARIABLE]: JSON.stringify(HOSTED) }
  expect(Exit.isFailure(await read("config.json", both))).toBe(true)
  expect(both).toEqual({})
})

test("the guide of a deployment (docs/deploy.md): its example of the config decodes, and its loop makes the tables in the order of the references", () => {
  const guide = fs.readFileSync(path.join(import.meta.dir, "../../../docs/deploy.md"), "utf8")
  const example: unknown = JSON.parse(/```json\n([\s\S]*?)```/.exec(guide)![1]!)
  expect(Effect.runSync(decodeHosted(example))).toEqual(example as Hosted)
  const order = /\nfor table in ([\s\S]*?); do\n/.exec(guide)![1]!.split(/[\s\\]+/)
  expect(order.map((table) => "everchat_" + table)).toEqual([...TABLES])
})

test("the guide of a deployment: no example gives a secret in a command's arguments or in the task's plain variables, the example of the image mounts the config's tls.ca, and the load balancer's idle time is between the longest silence and the host's own", () => {
  const guide = fs.readFileSync(path.join(import.meta.dir, "../../../docs/deploy.md"), "utf8")
  const shell = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map((block) => block[1]!)
  expect(shell.length).toBeGreaterThan(5)
  for (const block of shell) {
    expect(block).not.toMatch(/(-e|--execute)[ =]"[^"]*identified by/)
    expect(block).not.toMatch(/--header "authorization/i)
    expect(block).not.toMatch(/--password=|--env EVERCHAT_(?!HOST_CONFIG)/)
  }
  const [config, task] = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map((block) => JSON.parse(block[1]!))
  const names = (list: ReadonlyArray<{ readonly name: string }>) => list.map((one) => one.name).sort()
  expect(names(task.environment)).toEqual([CONFIG_VARIABLE])
  expect(names(task.secrets)).toEqual(["EVERCHAT_GATEWAY_KEY", "EVERCHAT_GATEWAY_URL", "EVERCHAT_HOST_SECRET"])
  expect(shell.find((block) => block.startsWith("docker run"))).toContain(`ca.pem:${config.store.server.tls.ca}:ro"`)
  const idle = Number(/\| idle timeout \| (\d+) s/.exec(guide)![1])
  // R5's silence, and the host's idle limit: docs/host.md, section 3, "The
  // longest silence".
  expect(idle).toBeGreaterThan(95)
  expect(idle).toBeLessThan(188)
})

test("the guide of a deployment, functions of your own: its example of the provider decodes, its key is a secret of the task, and the protocol's version and the limits are the code's", () => {
  const guide = fs.readFileSync(path.join(import.meta.dir, "../../../docs/deploy.md"), "utf8")
  const [config, , provider, secret, message] = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map((block) => JSON.parse(block[1]!))
  const whole = { ...config, ...provider }
  expect(Effect.runSync(decodeHosted(whole))).toEqual(whole)
  expect([secret.name, "valueFrom" in secret, "value" in secret]).toEqual([PROVIDER_VARIABLE, true, false])
  expect(Object.keys(message)).toEqual(["text"])
  const section = /\n## 9\. Functions of your own\n([\s\S]*?)\n## 10\./.exec(guide)![1]!
  expect(/protocol's version\*\* is (\S+),/.exec(section)![1]).toBe(VERSION)
  const limits = /### The limits\n([\s\S]*?)\n\n[^|\n]/.exec(section)![1]!
  const said = [...limits.matchAll(/^\|[^|]*\| (\d[^|]*) \|$/gm)].map((row) => row[1]!.match(/\d[\d,]*/g)!.map((number) => Number(number.replace(",", ""))))
  const mib = 1_048_576
  expect(said).toEqual([
    [FUNCTION_MAX],
    [1_024],
    [DEFAULTS.budget],
    [HOSTED_LIMITS.load / 1_000, HOSTED_ANSWERS.list / mib],
    [HOSTED_LIMITS.call / 1_000],
    [HOSTED_ANSWERS.call / mib],
    [CALLS.chat, CALLS.tenant, CALLS.process]
  ])
  // Its trials in a container: on the machine's own network for a provider at
  // 127.0.0.1, and with the file of an authority that is mounted.
  const runs = [...section.matchAll(/```sh\n(docker run [\s\S]*?)```/g)].map((block) => block[1]!)
  expect(runs.map((one) => [one.includes("--network host"), one.includes("--publish")])).toEqual([[true, false], [false, true]])
  expect(runs[1]).toContain(`:${/NODE_EXTRA_CA_CERTS=(\S+)/.exec(runs[1]!)![1]}:ro"`)
  expect(section).toContain(`"${MARK}": true`)
  expect(new Set(["guide", "my-guide"].map((name) => outcome(decodeHosted({ ...whole, provider: { ...whole.provider, name } })) === "ok"))).toEqual(new Set([true, false]))
})

test("the guide of a deployment: BUN_CONFIG_MAX_HTTP_REQUESTS sets how many requests Bun sends at one time, 256 with none", async () => {
  expect(fs.readFileSync(path.join(import.meta.dir, "../../../docs/deploy.md"), "utf8")).toMatch(/at most 256 HTTP requests[\s\S]*`BUN_CONFIG_MAX_HTTP_REQUESTS=\d+`/)
  // A process that sends 300 requests, and a server that answers none.
  const sent = async (env: Record<string, string>, want: number) => {
    let count = 0
    const all = Promise.withResolvers<void>()
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        if (++count === want) all.resolve()
        return new Promise<Response>(() => {})
      }
    })
    const proc = Bun.spawn([process.execPath, "-e", `for (let k = 0; k < 300; k++) fetch("http://127.0.0.1:${server.port}/").catch(() => {})`], { env: { PATH: process.env.PATH ?? "", ...env } })
    await all.promise
    // A moment for one more, where there would be one.
    await Bun.sleep(200)
    proc.kill("SIGKILL")
    await proc.exited
    await server.stop(true)
    return count
  }
  expect(await Promise.all([sent({}, 256), sent({ BUN_CONFIG_MAX_HTTP_REQUESTS: "300" }, 300)])).toEqual([256, 300])
})

// The guide's own text of the step, run by a shell with an `openssl` and a
// `mariadb` of the test: the client's only writes down what it gets.
test("the guide of a deployment: its step for the user's password stops at the first step that fails, with no file and no run of the client; a file user.sql that is there is not written and not run; a run that passes gives the client the statement, from a file that only its owner can read", () => {
  const guide = fs.readFileSync(path.join(import.meta.dir, "../../../docs/deploy.md"), "utf8")
  const steps = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map((block) => block[1]!).filter((block) => block.includes("create user"))
  expect(steps.length).toBe(1)
  const password = "0123456789abcdef".repeat(3)
  const step = (openssl: string, given: string | null = null) => {
    const at = fs.mkdtempSync(path.join(os.tmpdir(), "step-"))
    const program = (name: string, text: string) => fs.writeFileSync(path.join(at, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
    program("openssl", openssl)
    program("mariadb", "cat > ran")
    const file = path.join(at, "user.sql")
    if (given !== null) fs.writeFileSync(file, given, { mode: 0o644 })
    const ran = Bun.spawnSync(["bash", "-c", steps[0]!], { cwd: at, env: { PATH: `${at}:${process.env.PATH}` } })
    const read = (name: string) => (fs.existsSync(path.join(at, name)) ? fs.readFileSync(path.join(at, name), "utf8") : null)
    return { passed: ran.exitCode === 0, file: read("user.sql"), ran: read("ran"), mode: fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : null }
  }
  const nothing = { passed: false, file: null, ran: null, mode: null }
  expect(step("exit 1")).toEqual(nothing)
  expect(step(`echo ${password}; exit 1`)).toEqual(nothing)
  expect(step("exit 0")).toEqual(nothing)
  expect(step(`echo ${password}`, "an old file")).toEqual({ passed: false, file: "an old file", ran: null, mode: 0o644 })
  const statement = `create user 'everchat'@'%' identified by '${password}' require ssl;\n`
  expect(step(`[ "$*" = "rand -hex 24" ] && echo ${password}`)).toEqual({ passed: true, file: statement, ran: statement, mode: 0o600 })
})

// The entry as a process, with `args`: its code and what it printed.
const run = async (args: ReadonlyArray<string>, env: Record<string, string> = {}) => {
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "main.ts"), ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "", ...env }
  })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { code, out, err }
}

test("the process refuses to start, with code 1 and one line on the standard error that holds no secret: no config, two, more than one argument, a config that is no JSON, and a store that is not there", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hosting-"))
  const no = `everchat host: give the config: the path of its file as the one argument, or its JSON in ${CONFIG_VARIABLE}\n`
  expect(await run([])).toEqual({ code: 1, out: "", err: no })
  expect(await run([], { [CONFIG_VARIABLE]: "" })).toEqual({ code: 1, out: "", err: no })
  expect(await run(["a.json", "b.json"])).toEqual({ code: 1, out: "", err: "everchat host: give one argument at most, the path of the config file\n" })
  expect(await run([], { [CONFIG_VARIABLE]: "{ no json" })).toEqual({ code: 1, out: "", err: `everchat host: ${CONFIG_VARIABLE} is no JSON\n` })
  const bad = path.join(dir, "bad.json")
  fs.writeFileSync(bad, "{ no json")
  expect(await run([bad])).toEqual({ code: 1, out: "", err: "everchat host: the config file is no JSON\n" })
  const config = path.join(dir, "config.json")
  fs.writeFileSync(config, JSON.stringify({ ...HOSTED, store: { ...STORE, server: { socket: path.join(dir, "no.sock") } } }))
  const password = "pw-" + crypto.randomUUID()
  const secret = "cd".repeat(32)
  const gatewayKey = "gk-" + crypto.randomUUID()
  const env = { [USER_VARIABLE]: "everchat", [PASSWORD_VARIABLE]: password, [SECRET_VARIABLE]: secret, [URL_VARIABLE]: "http://127.0.0.1:9", [KEY_VARIABLE]: gatewayKey }
  const got = await run([config], env)
  expect(got).toEqual({ code: 1, out: "", err: "everchat host: the store on MariaDB: the file of server.socket is not there (ENOENT)\n" })
  for (const value of [password, secret, gatewayKey]) expect(got.err).not.toContain(value)
  // The same config in the variable, with no file: the same line. With
  // both, neither is taken.
  const text = fs.readFileSync(config, "utf8")
  expect(await run([], { ...env, [CONFIG_VARIABLE]: text })).toEqual(got)
  expect(await run([config], { ...env, [CONFIG_VARIABLE]: text })).toEqual({
    code: 1,
    out: "",
    err: `everchat host: the config is given twice, by its file and by ${CONFIG_VARIABLE}: give one\n`
  })
  // With no gateway: refused before the store, with no value.
  const none = await run([config], { [USER_VARIABLE]: "everchat", [PASSWORD_VARIABLE]: password, [SECRET_VARIABLE]: secret })
  expect(none).toEqual({ code: 1, out: "", err: `everchat host: set ${URL_VARIABLE} and ${KEY_VARIABLE}, the address and the key of the inference gateway\n` })
}, 15_000)
