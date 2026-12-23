// The config of the store on MariaDB
// ==================================
// What a hosted build needs to reach its MariaDB server (docs/design.md,
// "The database"), decoded with `Schema` at the boundary (`decodeConfig`),
// and the interface of the user's name and password (`Credentials`). The
// person writes the config by hand; the program only reads it. It holds no
// secret: the password comes through `Credentials`.
//
// The form, every field required unless it says so:
//
//   server   one of two:
//            { socket }            the absolute path of the server's
//                                  socket file, on this machine
//            { host, port, tls }   a server over TCP: `host` its name (not
//                                  empty, no spaces), `port` a whole number
//                                  from 1 to 65,535, and `tls`, an object:
//                                  `ca`, optional, the path of a PEM file of
//                                  the certificate authorities (none: the
//                                  system's list)
//   schema   the schema's name: 1 to 64 letters, digits or `_`
//   stage    the name of the stage that the host serves, 1 to 64 letters,
//            digits, `_`, `.` or `-`: the one that the database names, or
//            the start ends (`./stage`)
//   pool     the most connections of the store, a whole number from 1 to
//            `POOL_MAX`
//   lease    optional: the lease's times in ms (`./lease`, `Timing`; none:
//            its `TIMING`, 30 s renewed every 5 s, a take tried every 1 s):
//            { time, renew, wait }, each a whole number, `time` from 1,000
//            to 600,000, `renew` from 100 to half of `time`, `wait` from
//            50 to 60,000. The lease's own connection is one more than
//            `pool`.
//
// TLS over TCP is always on and always verified: the server's certificate
// must chain to a certificate authority and name the host (`./client`).
// No field turns it off: `tls` is required with `host`, and a field that
// is not in this list is refused, at any depth (`rejectUnauthorized`,
// `verify`, `insecure` too), as are `tls: false` and a `tls` with a socket.
// A fault names the field's path and what is wrong, never a value; a
// field's name that is not plain is quoted, escaped and cut (`fieldName`).
//
// `Credentials`: the user and the password, through one interface, read at
// the start and again when the server refuses them (`./logins`). One
// implementation reads AWS Secrets Manager (`@everchat/aws`); the hosted
// entry's own reads its environment. `Credentials.fixed` gives fixed ones,
// for the tests and for a caller that read them itself.

import { Context, Effect, Layer, type Redacted, Schema, SchemaIssue } from "effect"
import type { Timing } from "./lease.ts"

// The most connections of a pool.
export const POOL_MAX = 256

// A schema's name, as the config takes it: no quoting is needed.
export const SCHEMA_NAME = /^[A-Za-z0-9_]{1,64}$/

// A stage's name, as the config takes it.
export const STAGE_NAME = /^[A-Za-z0-9_.-]{1,64}$/

// A host's name: no space, no control character.
const HOST = /^[^\s\x00-\x1f\x7f]{1,255}$/

const Path = Schema.String.check(Schema.isMinLength(1, { message: "Expected a path that is not empty" }))

const TlsSchema = Schema.Struct({
  ca: Schema.optionalKey(Path)
})

// The two forms of a server in one struct, so that each field's fault has
// its own path; the check says which fields go together.
const ServerSchema = Schema.Struct({
  socket: Schema.optionalKey(Schema.String.check(Schema.makeFilter((socket) => (socket.startsWith("/") ? undefined : "Expected an absolute path")))),
  host: Schema.optionalKey(Schema.String.check(Schema.makeFilter((host) => (HOST.test(host) ? undefined : "Expected a host's name, not empty, with no space")))),
  port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }, { message: "Expected a whole number from 1 to 65,535" }))),
  tls: Schema.optionalKey(TlsSchema)
}).check(Schema.makeFilter((server) => {
  if (server.socket === undefined && server.host === undefined) {
    return "Expected socket (a server on this machine) or host, port and tls (a server over TCP)"
  }
  if (server.socket !== undefined) {
    if (server.host !== undefined) return { path: ["host"], issue: "Expected socket or host, not both" }
    const wrong = (["port", "tls"] as const).filter((field) => server[field] !== undefined)
    return wrong.length === 0 ? undefined : wrong.map((field) => ({ path: [field], issue: "Expected only with host" }))
  }
  const missing = (["port", "tls"] as const).filter((field) => server[field] === undefined)
  return missing.length === 0 ? undefined : missing.map((field) => ({
    path: [field],
    issue: field === "tls" ? "Expected tls with host: the store connects over TCP only with verified TLS" : "Expected a port with host"
  }))
}))

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }, { message: `Expected a whole number from ${minimum} to ${maximum}` }))

const LeaseSchema = Schema.Struct({
  time: between(1_000, 600_000),
  renew: between(100, 300_000),
  wait: between(50, 60_000)
}).check(Schema.makeFilter((lease) => (lease.renew * 2 <= lease.time ? undefined : { path: ["renew"], issue: "Expected at most half of time" })))

const ConfigSchema = Schema.Struct({
  server: ServerSchema,
  schema: Schema.String.check(Schema.makeFilter((name) => (SCHEMA_NAME.test(name) ? undefined : "Expected 1 to 64 letters, digits or _"))),
  stage: Schema.String.check(Schema.makeFilter((name) => (STAGE_NAME.test(name) ? undefined : "Expected 1 to 64 letters, digits, _, . or -"))),
  pool: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: POOL_MAX }, { message: `Expected a whole number from 1 to ${POOL_MAX}` })),
  lease: Schema.optionalKey(LeaseSchema)
})

// A server as the config gives it.
export type ConfigServer =
  | { readonly socket: string }
  | { readonly host: string; readonly port: number; readonly tls: { readonly ca?: string | undefined } }

export interface Config {
  readonly server: ConfigServer
  readonly schema: string
  readonly stage: string
  readonly pool: number
  readonly lease?: Timing | undefined
}

// The config could not be used. Each fault is one line: the field's path
// and what is wrong, never a value.
export class ConfigRefused extends Schema.TaggedError<ConfigRefused>()("ConfigRefused", {
  faults: Schema.Array(Schema.String)
}) {
  override get message() {
    return "the config of the store on MariaDB is refused: " + this.faults.join("; ")
  }
}

// The default messages but the unknown field's. None of them holds the
// input: the parse does not report it.
const format = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => (issue._tag === "UnexpectedKey" ? "Unknown field" : SchemaIssue.defaultLeafHook(issue))
})

// The most characters of a field's name that a fault shows.
export const NAME_MAX = 64

// A field's name as a fault shows it. A plain name (a letter or `_`, then
// letters, digits or `_`, at most `NAME_MAX`) and an index stay as they
// are. Any other name is the caller's text: it is quoted, each character
// outside printable ASCII, and `"` and `\`, escaped (`\u000a`), and cut
// at `NAME_MAX` characters, with `...` after the quote. So a name with a
// line break, a sign of the terminal or a fake path adds no line and no
// field to the fault.
export const fieldName = (part: PropertyKey): string => {
  if (typeof part === "number") return String(part)
  if (typeof part === "symbol") return "?"
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(part) && part.length <= NAME_MAX) return part
  const shown = part.slice(0, NAME_MAX).replace(/[^\x20-\x7e]|["\\]/g, (one) =>
    one === "\"" || one === "\\" ? "\\" + one : "\\u" + one.charCodeAt(0).toString(16).padStart(4, "0"))
  return "\"" + shown + "\"" + (part.length > NAME_MAX ? "..." : "")
}

// A field's path as a fault shows it: each name by `fieldName`, joined by
// `.`.
export const fieldPath = (path: ReadonlyArray<PropertyKey>): string => path.map(fieldName).join(".")

const line = (path: ReadonlyArray<PropertyKey>, what: string) => (path.length === 0 ? what : fieldPath(path) + ": " + what)

// The config of `input` (a value of JSON), or its faults; a fault's path
// starts with `at`, the config's place in a larger file.
export const decodeConfig = (input: unknown, at: ReadonlyArray<string> = []): Effect.Effect<Config, ConfigRefused> => {
  const decoded = Schema.decodeUnknownExit(ConfigSchema)(input, { errors: "all", onExcessProperty: "error" })
  if (decoded._tag === "Success") {
    const { lease, pool, schema, server, stage } = decoded.value
    const made: ConfigServer = server.socket !== undefined
      ? { socket: server.socket }
      : { host: server.host!, port: server.port!, tls: server.tls!.ca === undefined ? {} : { ca: server.tls!.ca } }
    const common = { server: made, schema, stage, pool }
    return Effect.succeed(lease === undefined ? common : { ...common, lease: { time: lease.time, renew: lease.renew, wait: lease.wait } })
  }
  const error = decoded.cause.reasons.find((reason) => reason._tag === "Fail")?.error
  const faults = error === undefined
    ? [line(at, "Expected one object")]
    : format(error.issue).issues.map((issue) => line([...at, ...(issue.path ?? []).map((part) => (typeof part === "object" ? part.key : part))], issue.message))
  return Effect.fail(new ConfigRefused({ faults }))
}

// The user and the password of the store's connections.
export interface Login {
  readonly user: string
  readonly password: Redacted.Redacted
}

// The credentials could not be read. `reason` names what failed, never a
// value.
export class CredentialsFailed extends Schema.TaggedError<CredentialsFailed>()("CredentialsFailed", {
  reason: Schema.String
}) {
  override get message() {
    return "the credentials of the store on MariaDB could not be read: " + this.reason
  }
}

export class Credentials extends Context.Service<Credentials, {
  // The user and the password as they are now: each run reads them again.
  readonly get: Effect.Effect<Login, CredentialsFailed>
}>()("@everchat/mariadb/config/Credentials") {
  // Fixed credentials: a test's, or ones that the caller read itself.
  static readonly fixed = (login: Login): Layer.Layer<Credentials> => Layer.succeed(Credentials, Credentials.of({ get: Effect.succeed(login) }))
}
