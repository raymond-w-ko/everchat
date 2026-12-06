// Hosting
// =======
// The hosted entry: the host (`@everchat/server`) on the store on MariaDB
// (`@everchat/mariadb`), for a deployment. `just host <config>` runs it from
// the source: `bun packages/local/src/hosting.ts <config>`. It is not part
// of the executable `everchat`: no module of the local build imports it.
//
// It lives in `local` because the stack of a host's chat does
// (`./hosted.ts`: the wire over the inference gateway, and the sandbox's
// worker, `./worker.ts`), and the host's package imports no store, no wire
// and no engine (packages/server/AGENTS.md, "Its imports"). When the stack
// moves to the server's package, this entry goes with it.
//
// What it reads
//
// - Its one argument: the path of the config file, JSON, which the person
//   writes and the program only reads, decoded with `Schema`
//   (`decodeHosted`); a field that is not in this list is refused, at any
//   depth:
//
//     store     the config of the store on MariaDB (`@everchat/mariadb/config`:
//               `server`, `schema`, `pool`)
//     listen    `{ host, port }`: where the HTTP server listens; `port` 0
//               takes any free port
//     origins   the origins of the clients' pages, as `serve` takes them
//               (`HostOptions.origins`), at most 64
//
// - The environment, read once at the start, each variable then deleted
//   from it (so that no child of the process, the sandbox's worker too,
//   gets it): `EVERCHAT_MARIADB_USER` and `EVERCHAT_MARIADB_PASSWORD`, the
//   store's user and password (`Credentials`; the design's first
//   implementation reads AWS Secrets Manager, a later task's: this one
//   stands in for it), and `EVERCHAT_HOST_SECRET`, the host's secret of
//   tokens, as hexadecimal digits, 32 bytes at least, which the backend
//   that makes the tokens shares (`@everchat/server/backend`). The wire's
//   address and key: as the terminal's (`./gateway.ts`).
// - The schema's files: `schema/mariadb/everchat/<table>.sql` of the
//   repository, read once at the start, for the start's check.
//
// Its start, in this order: the config; the secret; the schema's files; the
// store's layer (`chatsFromConfig`: the client, the start's check, then the
// guard, so a second process on the same schema does not start); the HTTP
// server; the stack (`hostedStack`, with the terminal's compactor); then
// `serve`. A failure of any step ends the process with code 1 and one line
// on the standard error that says why (`HostRefused`, `WrongSchema`'s
// differences, `GuardTaken`), with no secret in it.
//
// What it prints: on the standard output one line, the server's address
// (`http://<host>:<port>`), once it listens, and nothing else. On the
// standard error the host's diagnostics, by Effect's logger, in logfmt, and
// the reason of a failed start. A chat's diagnostics go into its log.
//
// Its stop: SIGINT or SIGTERM interrupts it (`BunRuntime.runMain`), and the
// scope closes in reverse: `serve`'s end (each loaded chat unloaded, so each
// launch ends), the wires, the server, the guard (its lock freed), then the
// store's pool.

import * as BunHttpServer from "@effect/platform-bun/BunHttpServer"
import * as BunRuntime from "@effect/platform-bun/BunRuntime"
import * as BunServices from "@effect/platform-bun/BunServices"
import { Cause, Console, Context, Effect, FileSystem, Layer, Logger, Path, Redacted, Schema, SchemaIssue } from "effect"
import { HttpServer } from "effect/http"
import * as os from "node:os"
import { Chats } from "@everchat/core/store"
import { type Config as StoreConfig, Credentials, CredentialsFailed, decodeConfig } from "@everchat/mariadb/config"
import { chatsFromConfig } from "@everchat/mariadb/store"
import { TABLES } from "@everchat/mariadb/tables"
import { serve, serverOptions } from "@everchat/server"
import { hostedStack } from "./hosted.ts"
import { COMPACTOR, VERSION } from "./main.ts"
import { LIMITS } from "./serve.ts"

// The variables of the environment that it reads, and deletes.
export const USER_VARIABLE = "EVERCHAT_MARIADB_USER"
export const PASSWORD_VARIABLE = "EVERCHAT_MARIADB_PASSWORD"
export const SECRET_VARIABLE = "EVERCHAT_HOST_SECRET"

// The least bytes of the secret.
export const SECRET_MIN = 32

// The most origins.
export const ORIGINS_MAX = 64

// The directory of the schema's files, from this file.
export const SCHEMA_DIR = new URL("../../../schema/mariadb/everchat/", import.meta.url)

// The start was refused: what is wrong, never a value of a secret.
export class HostRefused extends Schema.TaggedError<HostRefused>()("HostRefused", {
  reason: Schema.String
}) {
  override get message() {
    return this.reason
  }
}

export interface Hosted {
  readonly store: StoreConfig
  readonly listen: { readonly host: string; readonly port: number }
  readonly origins: ReadonlyArray<string>
}

const HostedSchema = Schema.Struct({
  store: Schema.Unknown,
  listen: Schema.Struct({
    host: Schema.String.check(Schema.isMinLength(1, { message: "Expected a host that is not empty" })),
    port: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }, { message: "Expected a whole number from 0 to 65,535" }))
  }),
  origins: Schema.Array(Schema.String).check(Schema.isMaxLength(ORIGINS_MAX, { message: `Expected at most ${ORIGINS_MAX} origins` }))
})

const format = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => (issue._tag === "UnexpectedKey" ? "Unknown field" : SchemaIssue.defaultLeafHook(issue))
})

// The config of the hosted entry of `input` (a value of JSON), or why not:
// each fault the field's path and what is wrong, the store's with `store.`.
export const decodeHosted = (input: unknown): Effect.Effect<Hosted, HostRefused> =>
  Effect.gen(function*() {
    const decoded = Schema.decodeUnknownExit(HostedSchema)(input, { errors: "all", onExcessProperty: "error" })
    if (decoded._tag === "Failure") {
      const error = decoded.cause.reasons.find((reason) => reason._tag === "Fail")?.error
      const faults = error === undefined
        ? ["Expected one object"]
        : format(error.issue).issues.map((issue) => {
          const at = (issue.path ?? []).map((part) => String(typeof part === "object" ? part.key : part)).join(".")
          return at === "" ? issue.message : at + ": " + issue.message
        })
      return yield* new HostRefused({ reason: "the config is refused: " + faults.join("; ") })
    }
    const store = yield* decodeConfig(decoded.value.store, ["store"]).pipe(
      Effect.mapError((refused) => new HostRefused({ reason: "the config is refused: " + refused.faults.join("; ") }))
    )
    return { store, listen: decoded.value.listen, origins: decoded.value.origins }
  })

// The value of a variable, deleted from the environment; none when it is
// not set or empty.
const take = (env: Record<string, string | undefined>, name: string): string | undefined => {
  const value = env[name]
  delete env[name]
  return value === undefined || value === "" ? undefined : value
}

// The credentials of the environment's two variables, read and deleted at
// the layer's build.
export const credentialsFromEnv = (env: Record<string, string | undefined> = process.env): Layer.Layer<Credentials, CredentialsFailed> =>
  Layer.effect(
    Credentials,
    Effect.gen(function*() {
      const user = take(env, USER_VARIABLE)
      const password = take(env, PASSWORD_VARIABLE)
      if (user === undefined || password === undefined) {
        return yield* new CredentialsFailed({ reason: `set ${USER_VARIABLE} and ${PASSWORD_VARIABLE}` })
      }
      return Credentials.of({ get: Effect.succeed({ user, password: Redacted.make(password) }) })
    })
  )

// The host's secret of the environment, read and deleted.
export const secretFromEnv = (env: Record<string, string | undefined> = process.env): Effect.Effect<Redacted.Redacted<Uint8Array>, HostRefused> =>
  Effect.suspend(() => {
    const text = take(env, SECRET_VARIABLE)
    if (text === undefined || !/^(?:[0-9a-fA-F]{2})+$/.test(text) || text.length < 2 * SECRET_MIN) {
      return Effect.fail(new HostRefused({ reason: `set ${SECRET_VARIABLE} to the host's secret of tokens: hexadecimal digits, ${SECRET_MIN} bytes at least` }))
    }
    return Effect.succeed(Redacted.make(Uint8Array.from(text.match(/../g)!, (pair) => Number.parseInt(pair, 16))))
  })

// The text of each table's file, by its name.
const schemaTexts = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* path.fromFileUrl(SCHEMA_DIR)
  const entries = yield* Effect.forEach(TABLES, (table) => Effect.map(fs.readFileString(path.join(dir, table + ".sql")), (text) => [table, text] as const))
  return Object.fromEntries(entries)
}).pipe(Effect.mapError(() => new HostRefused({ reason: "the schema's files could not be read (schema/mariadb/everchat of the repository)" })))

// The host's own diagnostics: to the standard error, in logfmt.
const STDERR = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)])

// The hosted host, from the config file at `file`, until an interruption
// ends it.
export const hosting = (file: string): Effect.Effect<never, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.scoped(Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file).pipe(Effect.mapError((error) => new HostRefused({ reason: `the config file could not be read (${error.reason._tag})` })))
    const json = yield* Effect.try({ try: (): unknown => JSON.parse(text), catch: () => new HostRefused({ reason: "the config file is no JSON" }) })
    const config = yield* decodeHosted(json)
    const secret = yield* secretFromEnv()
    const texts = yield* schemaTexts
    const chats = Context.get(yield* Layer.build(chatsFromConfig(config.store, texts).pipe(Layer.provide(credentialsFromEnv()))), Chats)
    const server = yield* Layer.build(BunHttpServer.layer({ hostname: config.listen.host, port: config.listen.port, ...serverOptions(LIMITS) })).pipe(
      Effect.catchCause((cause) => {
        const error = Cause.squash(cause)
        return Effect.fail(new HostRefused({ reason: `the server could not listen on port ${config.listen.port} (${error instanceof Error ? error.message : String(error)})` }))
      })
    )
    const port = (Context.get(server, HttpServer.HttpServer).address as { readonly port: number }).port
    const stack = yield* hostedStack({ compactor: { vendor: "openai", model: COMPACTOR, effort: "low", speed: "slow" }, hub: LIMITS.hub })
    yield* Layer.build(
      serve({ stack, launch: { pid: process.pid, host: os.hostname(), cwd: process.cwd(), version: VERSION }, secret, origins: config.origins, limits: LIMITS }).pipe(
        Layer.provide(Layer.succeed(Chats, chats)),
        Layer.provide(Layer.succeedContext(server))
      )
    )
    // The address alone on the standard output, for a script.
    yield* Console.log(`http://${config.listen.host}:${port}`)
    return yield* Effect.never
  })).pipe(Effect.provide(STDERR))

// The reason of a failed start, as one line or more: the error's message,
// never a defect's stack.
const reason = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause)
  return error instanceof Error ? error.message : String(error)
}

if (import.meta.main) {
  const file = process.argv[2]
  const program = file === undefined || process.argv.length !== 3
    ? Console.error("everchat host: give one argument, the path of the config file").pipe(Effect.andThen(Effect.fail("usage")))
    : hosting(file).pipe(Effect.tapCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.void : Console.error("everchat host: " + reason(cause)))))
  BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)), { disableErrorReporting: true })
}
