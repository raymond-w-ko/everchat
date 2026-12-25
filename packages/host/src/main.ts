// The hosted entry
// ================
// The host (`@everchat/server`) on the store on MariaDB
// (`@everchat/mariadb`), for a deployment. `just host <config>` runs it from
// the source: `bun packages/host/src/main.ts <config>`; the container image
// (`Dockerfile`) runs the same line as its process 1. It is not part of
// the executable `everchat`: no module of the local build imports it.
// `docs/deploy.md` is the guide for the person who deploys it.
//
// It lives in its own package, `@everchat/host`, and not in the server's:
// the server's package imports no store, no wire, no engine and no module
// of Bun or of Node (packages/server/AGENTS.md, "Its imports"), and this
// entry needs all of them. Its stack is `./stack.ts`, which `everchat serve`
// shares; its sandbox's worker is `./worker.ts`.
//
// What it reads
//
// - Its config, JSON, which the person writes and the program only reads:
//   the file whose path is its one argument, or, with no argument, the text
//   of the variable `EVERCHAT_HOST_CONFIG` (for a container, which has no
//   simple way to get a file). Both at once, or neither, is refused
//   (`readConfig`). It is decoded with `Schema` (`decodeHosted`); a field
//   that is not in this list is refused, at any depth:
//
//     store     the config of the store on MariaDB (`@everchat/mariadb/config`:
//               `server`, `schema`, `stage`, `pool`, and `lease`, the
//               lease's times)
//     listen    `{ host, port }`: where the HTTP server listens. `host` is
//               a host's name (letters, digits, `-` and `.`, as DNS has
//               them) or an IP address (IPv4, or IPv6 with no zone), and
//               nothing else: no user, no password, no port, no path; a
//               fault names the field and never the value. `port` 0 takes
//               any free port
//     origins   the origins of the clients' pages, as `serve` takes them
//               (`HostOptions.origins`), at most 64
//     login     optional: where the store's user and password come from.
//               With none, from the environment (below). `{ aws: { secret,
//               region } }`: from AWS Secrets Manager, the secret of this
//               name or ARN, in `region` (optional: none, the one that
//               AWS's own environment gives); `@everchat/aws` says the
//               secret's form and who may read it. Only then does the
//               process load the SDK of AWS
//     instructions
//               optional: a text of the deployment's own instructions for
//               all its chats, at most 32,768 bytes of UTF-8 (`RULES_MAX`).
//               It goes into the head as the local program's `rules` do,
//               under the same title (`@everchat/core/head`), so into every
//               request of a turn and of a compaction. None, or a blank
//               one: the head has no such part. The config is read once,
//               so a change takes a restart, and holds from each chat's
//               next load. It is no secret
//     provider  optional: `{ name, url, functions }`, a service that gives
//               the chats functions of the deployment's own, over MCP:
//               `./provider.ts` says each field, and what the provider may
//               and may not be trusted with. None: the chats have the
//               built-in functions alone
//
// - The environment, read once at the start, each variable then deleted
//   from it (so that no child of the process, the sandbox's worker too,
//   gets it): `EVERCHAT_HOST_CONFIG`, the config (above), which holds no
//   secret; `EVERCHAT_MARIADB_USER` and `EVERCHAT_MARIADB_PASSWORD`, the
//   store's user and password, needed when the config has no `login`, and
//   not used when it has one; `EVERCHAT_HOST_SECRET`, the host's secret of
//   tokens, as hexadecimal digits, 32 bytes at least, which the backend
//   that makes the tokens shares (`@everchat/server/backend`);
//   `EVERCHAT_PROVIDER_KEY`, the key of the provider, needed when the config
//   has a `provider`, and not used when it has none; and
//   `EVERCHAT_GATEWAY_URL` and `EVERCHAT_GATEWAY_KEY`, the address and the
//   key of the author's inference gateway (`gatewayFromEnv`). A deployment
//   has no person's home, so the entry does not read the terminal's file of
//   the gateway (packages/local/src/gateway.ts): both variables are needed.
// - The schema's files: `schema/mariadb/everchat/<table>.sql` of the
//   repository, read once at the start, for the start's check.
//
// The password may change while the host runs, when it comes from a secret:
// the store reads the login again when the server refuses it, for its pool
// and for the lease (`packages/mariadb/src/logins.ts`), and its lines about
// that are on the standard error. A login of the environment is the same at
// each read: a new one takes a restart.
//
// Its start, in this order: the config; the secret; the gateway; the
// provider's key; the schema's files; the store's checks (`checkedFromConfig`: the client, the
// start's check of the schema, the check that the database is of the
// config's stage); the HTTP server, which listens from here on; the lease of
// the deployment (`@everchat/mariadb/lease`: while another process holds
// it, this one prints `WAITING` once on the standard error and waits); the
// stack (`hostedStack`, with the terminal's compactor); then `serve`. A
// failure of any step ends the process with code 1 and one line on the
// standard error that says why (`HostRefused`, `WrongSchema`'s differences,
// `WrongStage`, `LeaseMissing`, or for a store that the host could not use
// `connectFault`'s line, which tells a wrong certificate, name, password,
// schema, port and a server with no TLS apart), with no secret in it, and no
// value of the config's `listen.host` or of the store's address.
//
// Its health: `GET /health`, with no token, for a load balancer's check
// (`withHealth` of the server's package), from the bind to the process's
// end. `200` with `waiting` until it serves, then `200` with `serving`;
// `503` with `ending` from a SIGINT or SIGTERM on, or from the loss of the
// lease on. While it waits and while it ends, each other request gets `503
// busy` with `retry-after`. `waiting` is a good health on purpose: a deploy
// that starts the new process, waits for its health and then stops the old
// one, which holds the lease, would else never end. A host with a wrong
// config, schema or stage never listens.
//
// What it prints: on the standard output one line, the server's address
// (`http://<host>:<port>`, an IPv6 address in brackets), once it listens,
// and nothing else. On the standard error the host's diagnostics, by
// Effect's logger, in logfmt, and the reason of a failed start or of the
// end. A chat's diagnostics go into its log.
//
// Its end
//
// - SIGINT or SIGTERM interrupts it (`BunRuntime.runMain`), and the scope
//   closes in reverse: `serve`'s end (from its first step no request is
//   given to a route: `503 busy`; then each loaded chat unloaded, so each
//   turn in flight is cut and each launch ends), the wires, then the lease,
//   released (its `until` the database's now: the process that waits for it
//   takes it at its next try, within the lease's `wait`), then the server,
//   then the store's pool. This is the hand-over of a rolling deploy: the
//   new process waits for the lease, and the old one gives it back at its
//   end. The lease is renewed while the drain runs. The drain may wait on
//   the store (a chat's row that another holds), and so it has a bound:
//   the lease's time from the signal, armed in the signal's handler (so
//   also while the bind, which cannot be interrupted, holds the start; a
//   process that had not taken the lease then never takes it).
//   At the bound the lease is abandoned (`Lease.abandon`): the fence
//   refuses each write from then on; each connection of the store with a
//   statement or a transaction in flight is ended on the server (`kill
//   connection`, from the lease's own connection), so the statement that
//   waits there goes with its locks, the fence's shared lock among them;
//   then the lease is released, and the process exits with code 1 (at
//   most `LAST_MAX` after the bound). The next process takes the lease at
//   its next try, also while the chat's row is still held.
// - The loss of the lease (`Lease.lost`: a renew found it taken or ended,
//   no renew passed before its end, or a write's fence found it not this
//   process's): this process may no longer write. It prints the line
//   `everchat host: the lease of epoch <n> is lost (...)` on the standard
//   error at once, then fails, so the scope closes as above: no request is
//   given to a route from then on, each turn in flight is cut, and each
//   chat is unloaded; the fence refuses each of their writes (the launch's
//   end too), so the process writes nothing after the loss, and the next
//   holder closes its launches as crashes. The process exits with code 1.
//   A store that does not answer could hold the scope's end, so after
//   `END_MAX` the lease is abandoned as at the bound above, and the
//   process exits with code 1 whatever is left. The watch
//   starts when the lease is taken, and races the rest of the start (the
//   stack, `serve`): a loss before the address is printed ends the start
//   the same way, with no address on the standard output, and the bound
//   starts at once, also while a step of the start cannot be stopped.

import * as BunHttpServer from "@effect/platform-bun/BunHttpServer"
import * as BunRuntime from "@effect/platform-bun/BunRuntime"
import * as BunServices from "@effect/platform-bun/BunServices"
import { Cause, Console, Context, Effect, FileSystem, Layer, Logger, Path, Redacted, Ref, Runtime, Schema, SchemaIssue, Semaphore } from "effect"
import { HttpServer } from "effect/http"
import { SqlError } from "effect/sql"
import * as net from "node:net"
import * as os from "node:os"
import { RULES_MAX } from "@everchat/core/head"
import { Chats, type Pick } from "@everchat/core/store"
import { KEY_VARIABLE, PASSWORD_VARIABLE, PROVIDER_VARIABLE, SECRET_VARIABLE, URL_VARIABLE, USER_VARIABLE } from "@everchat/core/variables"
import { connectFault } from "@everchat/mariadb/client"
import { type Config as StoreConfig, Credentials, CredentialsFailed, decodeConfig, fieldPath } from "@everchat/mariadb/config"
import { Lease, LeaseLost, TIMING } from "@everchat/mariadb/lease"
import { checkedFromConfig } from "@everchat/mariadb/store"
import { TABLES } from "@everchat/mariadb/tables"
import { openaiLayer } from "@everchat/openai"
import { address, Gateway, GatewayError } from "@everchat/openai/gateway"
import { type Health, type HostOptions, serve, serverOptions, withHealth } from "@everchat/server"
import { hostedStack, LIMITS, WORKER } from "@everchat/stack"
import { type Provider, providerFunctions, ProviderSchema } from "./provider.ts"

// The version of the entry, in each launch's row.
export const VERSION = "0.1.0"

// The compactor's pick: the terminal's compactor model
// (packages/local/src/main.ts, `COMPACTOR`), at a low effort.
export const COMPACTOR: Pick = { vendor: "openai", model: "gpt-6-luna", effort: "low", speed: "slow" }

// The most time from the loss of the lease to the process's end, in ms.
export const END_MAX = 10_000

// The line on the standard error while another process holds the lease.
export const WAITING = "everchat host: another process holds the lease: this one waits for it, and answers only GET /health before"

// The variables of the environment that it reads, and deletes: the config's
// path, and the secrets (variables.ts of the core).
export const CONFIG_VARIABLE = "EVERCHAT_HOST_CONFIG"
export { KEY_VARIABLE, PASSWORD_VARIABLE, PROVIDER_VARIABLE, SECRET_VARIABLE, URL_VARIABLE, USER_VARIABLE }

// The least bytes of the secret.
export const SECRET_MIN = 32

// The least characters of the provider's key, a random text such as that of
// `openssl rand -hex 32`. So long a text is no part of an ordinary answer:
// taking it out of what the provider answers changes nothing else.
export const PROVIDER_KEY_MIN = 32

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
  readonly login?: LoginSource | undefined
  readonly instructions?: string | undefined
  readonly provider?: Provider | undefined
}

// Where the store's login comes from, when not from the environment.
export interface LoginSource {
  readonly aws: { readonly secret: string; readonly region?: string | undefined }
}

// A host's name as DNS has it: labels of letters, digits and `-`, not at a
// label's ends, joined by `.`, 253 characters at most.
const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
const HOST_NAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`)

// Whether `host` is a host's name or an IP address (IPv6 with no zone). A
// name of digits and dots only is an IPv4 address, or nothing.
export const isListenHost = (host: string): boolean =>
  (HOST_NAME.test(host) && !/^[0-9.]+$/.test(host)) || net.isIPv4(host) || (net.isIPv6(host) && !host.includes("%"))

// The address of the server at `host` and `port`: an IPv6 address in
// brackets.
export const addressOf = (host: string, port: number): string => `http://${net.isIPv6(host) ? `[${host}]` : host}:${port}`

// The secret's name or ARN (AWS's own bound of its length), and a region.
const LoginSchema = Schema.Struct({
  aws: Schema.Struct({
    secret: Schema.String.check(Schema.makeFilter((id) => (/^[\x21-\x7e]{1,2048}$/.test(id) ? undefined : "Expected a secret's name or ARN: 1 to 2,048 characters, no space"))),
    region: Schema.optionalKey(Schema.String.check(Schema.makeFilter((name) => (/^[a-z0-9-]{1,64}$/.test(name) ? undefined : "Expected a region's name"))))
  })
})

const HostedSchema = Schema.Struct({
  store: Schema.Unknown,
  listen: Schema.Struct({
    host: Schema.String.check(Schema.makeFilter((host) => (isListenHost(host) ? undefined : "Expected a host's name or an IP address"))),
    port: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }, { message: "Expected a whole number from 0 to 65,535" }))
  }),
  origins: Schema.Array(Schema.String).check(Schema.isMaxLength(ORIGINS_MAX, { message: `Expected at most ${ORIGINS_MAX} origins` })),
  login: Schema.optionalKey(LoginSchema),
  instructions: Schema.optionalKey(
    Schema.String.check(Schema.makeFilter((text) => (Buffer.byteLength(text) <= RULES_MAX ? undefined : `Expected a text of at most ${RULES_MAX} bytes`)))
  ),
  provider: Schema.optionalKey(ProviderSchema)
})

const format = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => (issue._tag === "UnexpectedKey" ? "Unknown field" : SchemaIssue.defaultLeafHook(issue))
})

// The config of the hosted entry of `input` (a value of JSON), or why not:
// each fault the field's path and what is wrong, the store's with `store.`.
// A name of the file's own is shown by `fieldPath` (quoted, escaped and
// cut), so a key with a line break adds no line to the standard error.
export const decodeHosted = (input: unknown): Effect.Effect<Hosted, HostRefused> =>
  Effect.gen(function*() {
    const decoded = Schema.decodeUnknownExit(HostedSchema)(input, { errors: "all", onExcessProperty: "error" })
    if (decoded._tag === "Failure") {
      const error = decoded.cause.reasons.find((reason) => reason._tag === "Fail")?.error
      const faults = error === undefined
        ? ["Expected one object"]
        : format(error.issue).issues.map((issue) => {
          const at = fieldPath((issue.path ?? []).map((part) => (typeof part === "object" ? part.key : part)))
          return at === "" ? issue.message : at + ": " + issue.message
        })
      return yield* new HostRefused({ reason: "the config is refused: " + faults.join("; ") })
    }
    const store = yield* decodeConfig(decoded.value.store, ["store"]).pipe(
      Effect.mapError((refused) => new HostRefused({ reason: "the config is refused: " + refused.faults.join("; ") }))
    )
    const { store: _, ...rest } = decoded.value
    return { store, ...rest }
  })

// The value of a variable, deleted from the environment; none when it is
// not set or empty.
const take = (env: Record<string, string | undefined>, name: string): string | undefined => {
  const value = env[name]
  delete env[name]
  return value === undefined || value === "" ? undefined : value
}

// The config as it is written, a value of JSON: of the file at `file`, or of
// the environment's variable, which is read and deleted either way. An empty
// variable is none.
export const readConfig = (file: string | undefined, env: Record<string, string | undefined> = process.env): Effect.Effect<unknown, HostRefused, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const given = take(env, CONFIG_VARIABLE)
    if (file !== undefined && given !== undefined) {
      return yield* new HostRefused({ reason: `the config is given twice, by its file and by ${CONFIG_VARIABLE}: give one` })
    }
    if (file === undefined && given === undefined) {
      return yield* new HostRefused({ reason: `give the config: the path of its file as the one argument, or its JSON in ${CONFIG_VARIABLE}` })
    }
    const text = file === undefined ? given! : yield* Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(file)).pipe(
      Effect.mapError((error) => new HostRefused({ reason: `the config file could not be read (${error.reason._tag})` }))
    )
    return yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: () => new HostRefused({ reason: `${file === undefined ? CONFIG_VARIABLE : "the config file"} is no JSON` })
    })
  })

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

// The credentials of `login`, or of the environment with none. The two
// variables are deleted either way. The SDK of AWS is loaded only here.
export const credentialsOf = (login: LoginSource | undefined, env: Record<string, string | undefined> = process.env): Layer.Layer<Credentials, CredentialsFailed> => {
  if (login === undefined) return credentialsFromEnv(env)
  delete env[USER_VARIABLE]
  delete env[PASSWORD_VARIABLE]
  const { region, secret } = login.aws
  return Layer.unwrap(Effect.map(Effect.promise(() => import("@everchat/aws/credentials")), ({ secretCredentials }) => secretCredentials({ id: secret, region })))
}

// The host's secret of the environment, read and deleted.
export const secretFromEnv = (env: Record<string, string | undefined> = process.env): Effect.Effect<Redacted.Redacted<Uint8Array>, HostRefused> =>
  Effect.suspend(() => {
    const text = take(env, SECRET_VARIABLE)
    if (text === undefined || !/^(?:[0-9a-fA-F]{2})+$/.test(text) || text.length < 2 * SECRET_MIN) {
      return Effect.fail(new HostRefused({ reason: `set ${SECRET_VARIABLE} to the host's secret of tokens: hexadecimal digits, ${SECRET_MIN} bytes at least` }))
    }
    return Effect.succeed(Redacted.make(Uint8Array.from(text.match(/../g)!, (pair) => Number.parseInt(pair, 16))))
  })

// The gateway of the environment's two variables, read and deleted.
export const gatewayFromEnv = (env: Record<string, string | undefined> = process.env): Effect.Effect<typeof Gateway.Service, GatewayError> =>
  Effect.gen(function*() {
    const url = take(env, URL_VARIABLE)
    const key = take(env, KEY_VARIABLE)
    if (url === undefined || key === undefined) {
      return yield* new GatewayError({ message: `set ${URL_VARIABLE} and ${KEY_VARIABLE}, the address and the key of the inference gateway` })
    }
    return Gateway.of({ address: yield* address(url), key: Redacted.make(key) })
  })

// The provider's key of the environment, read and deleted, also with no
// `provider` in the config, which then uses none.
export const providerKeyFromEnv = (provider: Provider | undefined, env: Record<string, string | undefined> = process.env): Effect.Effect<Redacted.Redacted<string> | undefined, HostRefused> =>
  Effect.suspend(() => {
    const key = take(env, PROVIDER_VARIABLE)
    if (provider === undefined) return Effect.succeed(undefined)
    if (key === undefined || key.length < PROVIDER_KEY_MIN || !/^[\x21-\x7e]+$/.test(key)) {
      return Effect.fail(new HostRefused({ reason: `set ${PROVIDER_VARIABLE} to the key of the config's provider: ${PROVIDER_KEY_MIN} characters at least, in ASCII, no space` }))
    }
    return Effect.succeed(Redacted.make(key))
  })

// Why the server could not listen: the platform's code of the error (such
// as `EADDRINUSE`), never its message, which may hold the host.
export const listenFault = (error: unknown): string => {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined
  return typeof code === "string" && /^E[A-Z0-9]{1,30}$/.test(code) ? code : "an error"
}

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

// The most time that the bound's last step (`last`: the lease's
// `abandon`) may take, in ms.
export const LAST_MAX = 2_000

// Whether the bound on the end was reached: the process's code is then 1,
// also when its end comes while `last` runs (`run`'s teardown).
let bounded = false

// What a test may give in place of the process's own: the HTTP server
// that listens at `listen.host` and `listen.port`, the credentials of the
// store, the start of the bound on the end, and the pauses of a chat's load
// again (the server's `HostOptions.again`). `SEAMS` are the process's.
export interface Seams {
  readonly server: (listen: Hosted["listen"]) => Layer.Layer<HttpServer.HttpServer, unknown>
  readonly credentials: (login: Hosted["login"]) => Layer.Layer<Credentials, CredentialsFailed>
  readonly limit: (ms: number, last: () => Promise<void>) => void
  readonly again?: HostOptions["again"]
}

export const SEAMS: Seams = {
  server: (listen) => BunHttpServer.layer({ hostname: listen.host, port: listen.port, ...serverOptions(LIMITS) }),
  credentials: credentialsOf,
  // After `ms`, whatever is left of its end: `last` (`LAST_MAX` at most),
  // then the process exits with code 1. The timer does not hold the
  // process up.
  limit: (ms, last) => {
    setTimeout(() => {
      bounded = true
      void Promise.race([last(), new Promise((resolve) => setTimeout(resolve, LAST_MAX))]).finally(() => process.exit(1))
    }, ms).unref()
  }
}

// The hosted host, from the config file at `file` (with none, from the
// environment's config), until an interruption or the lease's loss ends it.
export const hosting = (file: string | undefined, seams: Seams = SEAMS): Effect.Effect<never, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.scoped(Effect.gen(function*() {
    const config = yield* Effect.flatMap(readConfig(file), decodeHosted)
    // The bound's last step: once the lease is held, its `abandon` (this
    // process's statements ended on the server, so that none keeps its
    // locks, the fence's among them, after the process's end; then the
    // lease released).
    let abandon: Effect.Effect<void> = Effect.void
    const last = () => Effect.runPromise(Effect.suspend(() => abandon))
    // At SIGINT or SIGTERM the bound starts at the signal itself, in the
    // signal's handler, also while a step that cannot be interrupted (the
    // bind) holds the start: the drain (`serve`'s end, each chat unloaded)
    // may wait on the store (a chat's row that another holds), while the
    // lease, renewed until the release, keeps the next process waiting. So
    // the drain has the lease's time at most; then `abandon`, and code 1.
    // From that moment on the health is not good either.
    let health: Health = "waiting"
    const signalled = () => {
      health = "ending"
      seams.limit((config.store.lease ?? TIMING).time, last)
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        process.once("SIGINT", signalled)
        process.once("SIGTERM", signalled)
      }),
      () =>
        Effect.sync(() => {
          process.off("SIGINT", signalled)
          process.off("SIGTERM", signalled)
        })
    )
    const secret = yield* secretFromEnv()
    const gateway = yield* gatewayFromEnv()
    const providerKey = yield* providerKeyFromEnv(config.provider)
    const texts = yield* schemaTexts
    // For the host's whole life: the store reads them again.
    const credentials = yield* Layer.build(seams.credentials(config.login))
    const checked = yield* checkedFromConfig(config.store, texts).pipe(Effect.provideContext(credentials))
    // The port opens once the config, the schema and the stage are right,
    // and before the lease: a host that waits answers its health, and a
    // host that can never serve answers nothing. Its scope is around the
    // lease's: at the end the lease is released while the port still
    // answers `503`, so no open connection holds the next process back.
    const server = yield* Layer.build(seams.server(config.listen)).pipe(
      Effect.catchCause((cause) =>
        Effect.fail(new HostRefused({ reason: `the server could not listen at listen.host, port ${config.listen.port} (${listenFault(Cause.squash(cause))})` }))
      )
    )
    const http = yield* withHealth(Context.get(server, HttpServer.HttpServer), config.origins, () => health)
    const store = yield* checked.take(Console.error(WAITING))
    abandon = Context.get(store, Lease).abandon
    // From here the lease is held, and its loss may come at any time: in
    // the build of the stack, or while the host serves. So the start and
    // the watch race: the first to end ends the other. At the loss the
    // health turns and the line comes at once, then the bound on the end,
    // then the failure, which closes the scope; the address is printed only
    // when no loss came before it (one lock for both lines, so neither comes
    // between the other's check and its print).
    const lines = yield* Semaphore.make(1)
    const gone = yield* Ref.make(false)
    const serving = Effect.gen(function*() {
      const port = (http.address as { readonly port: number }).port
      const wire = openaiLayer.pipe(Layer.provide(Layer.succeed(Gateway, gateway)))
      const provider = config.provider === undefined || providerKey === undefined ? undefined : yield* providerFunctions(config.provider, providerKey)
      const stack = yield* hostedStack({ compactor: COMPACTOR, hub: LIMITS.hub, rules: config.instructions, wire, worker: WORKER, provider })
      yield* Layer.build(
        serve({ stack, launch: { pid: process.pid, host: os.hostname(), cwd: process.cwd(), version: VERSION }, secret, origins: config.origins, limits: LIMITS, again: seams.again }).pipe(
          Layer.provide(Layer.succeed(Chats, Context.get(store, Chats))),
          Layer.provide(Layer.succeed(HttpServer.HttpServer, http))
        )
      )
      // A signal or a loss that came before keeps its `ending`.
      if (health === "waiting") health = "serving"
      // The address alone on the standard output, for a script.
      yield* lines.withPermit(Effect.flatMap(Ref.get(gone), (lost) => (lost ? Effect.void : Console.log(addressOf(config.listen.host, port)))))
      return yield* Effect.never
    })
    const watch = Effect.gen(function*() {
      const lost = yield* Effect.flip(Context.get(store, Lease).lost)
      health = "ending"
      yield* lines.withPermit(Ref.set(gone, true).pipe(Effect.andThen(Console.error("everchat host: " + lost.message))))
      yield* Effect.sync(() => seams.limit(END_MAX, last))
      return yield* lost
    })
    return yield* Effect.raceFirst(serving, watch)
  })).pipe(Effect.provide(STDERR))

// The reason of a failed start, as one line or more: the error's message,
// or, for the driver's error, its code and what it says (`connectFault`);
// never a defect's stack.
const reason = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause)
  if (SqlError.isSqlError(error)) return connectFault(error)
  return error instanceof Error ? error.message : String(error)
}

// The process, with `argv`'s argument, the config file's path, or none, and
// `seams` (a test's program gives its own); its code by
// `BunRuntime.runMain`: 1 at a failed start or at the lease's loss, 130 at
// SIGINT or SIGTERM.
export const run = (argv: ReadonlyArray<string>, seams: Seams = SEAMS): void => {
  const program = argv.length > 3
    ? Console.error("everchat host: give one argument at most, the path of the config file").pipe(Effect.andThen(Effect.fail("usage")))
    : hosting(argv[2], seams).pipe(
      // The loss of the lease was told at once (`hosting`).
      Effect.tapCause((cause) => (Cause.hasInterruptsOnly(cause) || Cause.squash(cause) instanceof LeaseLost ? Effect.void : Console.error("everchat host: " + reason(cause))))
    )
  BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)), {
    disableErrorReporting: true,
    // Code 1 once the bound was reached, whatever ended the program then.
    teardown: (exit, onExit) => Runtime.defaultTeardown(exit, (code) => onExit(bounded ? 1 : code))
  })
}

if (import.meta.main) run(process.argv)
