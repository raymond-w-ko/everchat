// Tests of the config of the store on MariaDB (config.ts), with no server:
// the two forms of a server, the TLS settings and their refusals (no TLS
// over TCP, TLS turned off or not verified, by any field), the schema's
// name, the stage's name, the pool's size and the lease's times, the faults' texts (a path and what is wrong,
// never a value; a name that is not plain quoted, escaped and cut), and the
// fixed credentials.

import { expect, test } from "bun:test"
import { Effect, Exit, Redacted } from "effect"
import { type Config, ConfigRefused, Credentials, decodeConfig, fieldName, fieldPath, NAME_MAX, POOL_MAX } from "./config.ts"

// The decoded config, or the faults of its refusal.
const decoded = (input: unknown): Config | ReadonlyArray<string> => {
  const exit = Effect.runSyncExit(decodeConfig(input))
  if (Exit.isSuccess(exit)) return exit.value
  const reason = exit.cause.reasons[0]
  if (reason?._tag !== "Fail" || !(reason.error instanceof ConfigRefused)) throw new Error("not a refusal: " + String(exit.cause))
  return reason.error.faults
}

const SOCKET = { server: { socket: "/run/mysqld/mysqld.sock" }, schema: "acme_dev", stage: "acme_dev", pool: 8 }
const TCP = { server: { host: "db.acme.test", port: 3306, tls: {} }, schema: "acme_dev", stage: "acme_dev", pool: 8 }

test("a socket's form and a TCP form with TLS decode as they are written; tls.ca is the path of the authorities' file, else the system's list", () => {
  expect(decoded(SOCKET)).toEqual(SOCKET)
  expect(decoded(TCP)).toEqual(TCP)
  const withCa = { ...TCP, server: { ...TCP.server, tls: { ca: "/etc/acme/ca.pem" } } }
  expect(decoded(withCa)).toEqual(withCa)
  expect(decoded({ ...SOCKET, pool: 1 })).toEqual({ ...SOCKET, pool: 1 })
  expect(decoded({ ...SOCKET, pool: POOL_MAX, schema: "A_b9" })).toEqual({ ...SOCKET, pool: POOL_MAX, schema: "A_b9" })
})

test("TLS without verification is refused: tls is required with a host, may not be false, and no field turns the check off", () => {
  expect(decoded({ ...TCP, server: { host: "db.acme.test", port: 3306 } })).toEqual([
    "server.tls: Expected tls with host: the store connects over TCP only with verified TLS"
  ])
  expect(decoded({ ...TCP, server: { ...TCP.server, tls: false } })).toEqual(["server.tls: Expected object"])
  expect(decoded({ ...TCP, server: { ...TCP.server, tls: null } })).toEqual(["server.tls: Expected object"])
  for (const field of ["rejectUnauthorized", "verifyIdentity", "verify", "insecure", "ssl", "minVersion"]) {
    expect(decoded({ ...TCP, server: { ...TCP.server, tls: { [field]: false } } })).toEqual([`server.tls.${field}: Unknown field`])
    expect(decoded({ ...TCP, server: { ...TCP.server, tls: { ca: "/etc/acme/ca.pem", [field]: true } } })).toEqual([`server.tls.${field}: Unknown field`])
  }
  expect(decoded({ ...TCP, server: { ...TCP.server, ssl: false } })).toEqual(["server.ssl: Unknown field"])
  expect(decoded({ ...TCP, server: { ...TCP.server, tls: { ca: "" } } })).toEqual(["server.tls.ca: Expected a path that is not empty"])
})

test("the server's form: socket or host, not both and not neither; a socket's path is absolute; port and tls only with a host; a host with no space; a port from 1 to 65,535", () => {
  expect(decoded({ ...SOCKET, server: {} })).toEqual(["server: Expected socket (a server on this machine) or host, port and tls (a server over TCP)"])
  expect(decoded({ ...SOCKET, server: { socket: "/s", host: "db", port: 1, tls: {} } })).toEqual(["server.host: Expected socket or host, not both"])
  expect(decoded({ ...SOCKET, server: { socket: "/s", port: 3306, tls: {} } })).toEqual(["server.port: Expected only with host", "server.tls: Expected only with host"])
  expect(decoded({ ...SOCKET, server: { socket: "s.sock" } })).toEqual(["server.socket: Expected an absolute path"])
  expect(decoded({ ...SOCKET, server: { socket: "" } })).toEqual(["server.socket: Expected an absolute path"])
  expect(decoded({ ...TCP, server: { host: "db.acme.test", tls: {} } })).toEqual(["server.port: Expected a port with host"])
  for (const host of ["", " db", "db .test", "db\n"]) {
    expect(decoded({ ...TCP, server: { ...TCP.server, host } })).toEqual(["server.host: Expected a host's name, not empty, with no space"])
  }
  for (const port of [0, 65_536, -1]) {
    expect(decoded({ ...TCP, server: { ...TCP.server, port } })).toEqual(["server.port: Expected a whole number from 1 to 65,535"])
  }
  expect(decoded({ ...TCP, server: { ...TCP.server, port: 3306.5 } })).toEqual(["server.port: Expected an integer"])
  expect(decoded({ ...TCP, server: { ...TCP.server, port: "3306" } })).toEqual(["server.port: Expected number"])
})

test("the schema's name, the pool's size, a field more and the whole: each fault names its path and what is wrong, never the value", () => {
  for (const schema of ["", "acme-dev", "acme dev", "`x`", "a".repeat(65)]) {
    expect(decoded({ ...SOCKET, schema })).toEqual(["schema: Expected 1 to 64 letters, digits or _"])
  }
  for (const pool of [0, POOL_MAX + 1]) {
    expect(decoded({ ...SOCKET, pool })).toEqual([`pool: Expected a whole number from 1 to ${POOL_MAX}`])
  }
  expect(decoded({ ...SOCKET, pool: 1.5 })).toEqual(["pool: Expected an integer"])
  expect(decoded({ ...SOCKET, password: "hunter2-secret" })).toEqual(["password: Unknown field"])
  expect(decoded({ server: { socket: "/s" } })).toEqual(["schema: Missing key", "stage: Missing key", "pool: Missing key"])
  expect(decoded(null)).toEqual(["Expected object"])
  // A value is in no fault, and so in no message.
  const exit = Effect.runSyncExit(decodeConfig({ ...TCP, server: { ...TCP.server, host: "secret host", tls: { ca: "/secret/path", rejectUnauthorized: false } } }))
  expect(Exit.isFailure(exit)).toBe(true)
  const text = JSON.stringify(exit) + String(Exit.isFailure(exit) ? exit.cause : "")
  expect(text).not.toContain("secret host")
  expect(text).not.toContain("/secret/path")
})

// A field's name is the caller's text. One that is not plain is quoted,
// each character outside printable ASCII escaped, and cut at NAME_MAX
// characters, so a key with a line break, a sign of the terminal or a fake
// path adds no line and no field to the fault.
test("a field's name that is not plain is quoted, escaped and cut: a key with a line break adds no line, a long key is bounded", () => {
  const injected = "x\neverchat host: listening at http://evil.test"
  const faults = decoded({ ...SOCKET, [injected]: 1 })
  expect(faults).toEqual(['"x\\u000aeverchat host: listening at http://evil.test": Unknown field'])
  expect(String(faults)).not.toContain("\n")
  const long = "k".repeat(NAME_MAX + 1000)
  expect(decoded({ ...SOCKET, server: { socket: "/s", [long]: 1 } })).toEqual([`server."${"k".repeat(NAME_MAX)}"...: Unknown field`])
  expect(decoded({ ...SOCKET, ["a".repeat(NAME_MAX)]: 1 })).toEqual([`${"a".repeat(NAME_MAX)}: Unknown field`])
  expect(decoded({ ...SOCKET, "a.b": 1, 'q"\\': 2, "\u001b[2J\r": 3, "\u2028\u{1f600}": 4, "": 5, "1x": 6 })).toEqual([
    '"a.b": Unknown field',
    '"q\\"\\\\": Unknown field',
    '"\\u001b[2J\\u000d": Unknown field',
    '"\\u2028\\ud83d\\ude00": Unknown field',
    '"": Unknown field',
    '"1x": Unknown field'
  ])
  expect([fieldName(0), fieldName("pool"), fieldName("_x9"), fieldName(Symbol("s"))]).toEqual(["0", "pool", "_x9", "?"])
  expect(fieldPath(["store", "server", "x\ny"])).toBe('store.server."x\\u000ay"')
})

test("the stage's name: required, 1 to 64 letters, digits, _, . or -; it may differ from the schema's; a fault never holds the value", () => {
  const { stage: _, ...none } = SOCKET
  expect(decoded(none)).toEqual(["stage: Missing key"])
  for (const stage of ["acme_qa", "acme-qa.2", "a".repeat(64)]) expect(decoded({ ...SOCKET, stage })).toEqual({ ...SOCKET, stage })
  for (const stage of ["", " acme_qa", "acme_qa\n", "a".repeat(65), "é"]) {
    expect(decoded({ ...SOCKET, stage })).toEqual(["stage: Expected 1 to 64 letters, digits, _, . or -"])
  }
})

test("the fixed credentials give the user and the password that they were made with", async () => {
  const login = await Effect.runPromise(Effect.gen(function*() {
    return yield* (yield* Credentials).get
  }).pipe(Effect.provide(Credentials.fixed({ user: "everchat", password: Redacted.make("pw") }))))
  expect({ user: login.user, password: Redacted.value(login.password) }).toEqual({ user: "everchat", password: "pw" })
})

test("the lease's times: none by default; given, each a whole number in its range, renew at most half of time; each fault names its path", () => {
  expect(decoded(SOCKET)).toEqual(SOCKET)
  const lease = { time: 3_000, renew: 500, wait: 100 }
  expect(decoded({ ...SOCKET, lease })).toEqual({ ...SOCKET, lease })
  expect(decoded({ ...SOCKET, lease: { time: 999, renew: 99, wait: 60_001 } })).toEqual([
    "lease.time: Expected a whole number from 1000 to 600000",
    "lease.renew: Expected a whole number from 100 to 300000",
    "lease.wait: Expected a whole number from 50 to 60000"
  ])
  expect(decoded({ ...SOCKET, lease: { time: 3_000, renew: 1_501, wait: 100 } })).toEqual(["lease.renew: Expected at most half of time"])
  expect(decoded({ ...SOCKET, lease: { time: 3_000, renew: 500 } })).toEqual(["lease.wait: Missing key"])
  expect(decoded({ ...SOCKET, lease: { ...lease, every: 1 } })).toEqual(["lease.every: Unknown field"])
})
