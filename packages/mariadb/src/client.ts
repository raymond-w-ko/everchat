// The client
// ==========
// The driver's client of a MariaDB server: the layer of
// `@effect/sql-mysql2`'s `MysqlClient`, and so of `effect`'s generic
// `SqlClient`, a pool of connections. `client(options)` names the server,
// the login (a user with a password, a `Redacted` text, or with none; or
// `logins`, whose password can change: `./logins`), the schema (or none: the
// caller then names a table with its schema) and the size of the pool. No
// option has a default but the pool's size: no user, schema, path or host is
// in the code; they come from the caller.
//
// The server, one of two:
//
// - `socket`: the path of its socket file, on this machine. A path that
//   is not absolute is refused before the driver sees it: the driver takes
//   an empty one as TCP to port 3306 with no TLS (lead, ec-sv4aet, J1).
// - `host`, `port` and `tls`: a server over TCP, always with TLS, always
//   verified (`driverConfig`): the server's certificate must chain to a
//   certificate authority (the PEM text `tls.ca`, or the system's list
//   with none), and name the host (`verifyIdentity`; mysql2 checks the name
//   only with it), with TLS 1.2 at least. A server that offers no TLS is
//   refused by the driver. No option turns the check off. A host that is
//   empty, or a port that is not a whole number from 1 to 65,535, is
//   refused before the driver sees it, as a socket's relative path is.
//
// The pool holds at most `pool` connections (10 with none). The layer's
// build runs the driver's `select 1` once: a server that does not answer
// fails the build with the driver's `SqlError` (its reason an
// `AuthenticationError` for a wrong password, an `AuthorizationError` for a
// schema with no right, a `ConnectionError` for no answer in time, else an
// `UnknownError` whose cause has the code), not a defect, and the pool is
// closed with the layer's scope.
//
// The login. The driver's config holds one user and one password for ever,
// and a password may change while the pool lives. So the config names
// neither: it has mysql2's `stream`, the function that opens each
// connection's socket and gets that connection's own config. It opens the
// socket as mysql2 does, and writes the login of now into that config,
// which mysql2 reads when the server has greeted it. The pool's
// connections and the driver's one-off ones (`KILL QUERY`) all go through
// it. While the login is refused (`Logins.next` gives none), the socket
// that it gives is closed at once, with the server's own error of a refused
// login (1045), and no connection is made. The build tries again when
// `Logins.refused` says so; so does the store's client, for each
// connection after it (`./session`). A password is in no error's text.
//
// `connectFault(error)` says why a build failed, in one line for the
// administrator who starts a host: what to look at, by the config's field,
// and the error's code. The code alone tells the faults apart (a server that
// took the connection and says nothing has none: Effect's own bound on the
// build, 5 s, gives its own text, `TIMEOUT`); the driver's text goes nowhere,
// since it names the user and the address.
//
// What it is not: no setting of the session (the store's: R13), and no SQL
// of its own: the store is `./store` (`@everchat/sqlite/sql`, with
// MariaDB's dialect).

import { MysqlClient } from "@effect/sql-mysql2"
import { Context, Effect, Layer, Redacted } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, SqlError } from "effect/sql"
import net from "node:net"
import { fixedLogin, type Given, type Logins } from "./logins.ts"

// The TLS of a server over TCP: the certificate authorities, as PEM text;
// none: the system's list.
export interface Tls {
  readonly ca?: string | undefined
}

// A server on this machine, by its socket file.
export interface Socket {
  // The path of the server's socket file: an absolute path, or the build
  // fails before the driver is called (an empty one would be TCP to it).
  readonly socket: string
}

// A server over TCP, with verified TLS.
export interface Tcp {
  readonly host: string
  readonly port: number
  readonly tls: Tls
}

export type Server = Socket | Tcp

// The login of the connections: one that does not change, or the logins of
// the store's process, which are read again when the server refuses one.
export type Access = Given | { readonly logins: Logins }

export type Options = Server & Access & {
  // The schema that the connections use; none when the caller names none.
  readonly schema?: string | undefined
  // The most connections of the pool; none: `POOL`.
  readonly pool?: number | undefined
}

// The pool's size with none given (mysql2's own default).
export const POOL = 10

// The least version of TLS.
export const TLS_MIN = "TLSv1.2"

// The refusal of a server before the driver is called. The failure has the
// form of the driver's for a server that is not there: an `UnknownError`
// of the operation "connect". Its text names no option's value.
const refused = (why: string): Effect.Effect<never, SqlError.SqlError> =>
  Effect.fail(
    new SqlError.SqlError({
      reason: new SqlError.UnknownError({
        cause: new Error(why),
        message: "MysqlClient: " + why,
        operation: "connect"
      })
    })
  )

// The checks of the options that the driver would take otherwise: a
// socket's path that does not start with "/" (the empty text, spaces, a
// relative path: mysql2 takes a socket only for a path that is not empty,
// and goes to TCP on port 3306 of `localhost`, with no TLS, for an empty
// one), an empty host (mysql2 goes to `localhost`), a port out of range,
// and a pool's size that is not a whole number over 0.
const checked = (options: Options): Effect.Effect<void, SqlError.SqlError> => {
  if (options.pool !== undefined && !(Number.isSafeInteger(options.pool) && options.pool > 0)) {
    return refused("the pool's size is not a whole number over 0")
  }
  if ("socket" in options) {
    return options.socket.startsWith("/") ? Effect.void : refused("the socket's path is not an absolute path: the client connects only over a socket file or TCP with TLS")
  }
  if (options.host.trim() === "" || options.host !== options.host.trim()) return refused("the host is empty, or has spaces at its ends")
  if (!Number.isSafeInteger(options.port) || options.port < 1 || options.port > 65_535) return refused("the port is not a whole number from 1 to 65,535")
  return Effect.void
}

// The logins of `options`.
export const loginsOf = (options: Access): Logins => ("logins" in options ? options.logins : fixedLogin(options))

// The error number of a login that the server refused.
const REFUSED = 1045

// Whether the server refused the login of a connection.
export const loginRefused = (error: SqlError.SqlError): boolean => {
  const cause: unknown = error.reason.cause
  return typeof cause === "object" && cause !== null && "errno" in cause && cause.errno === REFUSED
}

// What `stream` gets of a connection that opens: its own config.
interface Opening {
  readonly config: {
    user?: string | undefined
    password?: string | undefined
    readonly socketPath?: string | undefined
    readonly host: string
    readonly port: number
  }
}

// The socket of a connection that opens, with the login of now in its
// config (see the head). The options of the socket are mysql2's own.
const opened = (logins: Logins) => ({ config }: Opening): net.Socket => {
  const login = logins.next()
  if (login === undefined) {
    const error = new Error("the server refused this login a moment ago: it is not tried again yet")
    return new net.Socket().destroy(Object.assign(error, { code: "ER_ACCESS_DENIED_ERROR", errno: REFUSED }))
  }
  config.user = login.user
  config.password = login.password === undefined ? undefined : Redacted.value(login.password)
  if (config.socketPath !== undefined) return net.connect(config.socketPath)
  const socket = net.connect(config.port, config.host)
  socket.on("connect", () => socket.setKeepAlive(true))
  return socket.setNoDelay(true)
}

// The driver's config for `options`: a socket's path, or a host and a port
// with verified TLS, the pool's size, and the login of each connection.
export const driverConfig = (options: Options): MysqlClient.MysqlClientConfig => {
  const common = {
    database: options.schema,
    maxConnections: options.pool ?? POOL
  }
  const stream = opened(loginsOf(options))
  if ("socket" in options) return { ...common, poolConfig: { stream, socketPath: options.socket } }
  return {
    ...common,
    host: options.host,
    port: options.port,
    poolConfig: {
      stream,
      ssl: {
        ...(options.tls.ca === undefined ? {} : { ca: options.tls.ca }),
        rejectUnauthorized: true,
        verifyIdentity: true,
        minVersion: TLS_MIN
      }
    }
  }
}

// What each code of an error at the start says to an administrator. The
// codes are the server's names (mysql2 gives each error of the server its
// name), mysql2's own and the platform's.
const FAULTS: Readonly<Record<string, string>> = {
  ER_ACCESS_DENIED_ERROR: "the server refused the user or the password",
  ER_DBACCESS_DENIED_ERROR: "the user has no right on the schema that the config names, or the schema is not there",
  ER_BAD_DB_ERROR: "the schema that the config names is not there",
  ER_TABLEACCESS_DENIED_ERROR: "the user has not each right that the store needs (schema/mariadb-admin/grants.sql)",
  ER_CON_COUNT_ERROR: "the server has no connection left",
  ER_OPTION_PREVENTS_STATEMENT: "the server is read-only, as a replica is: the config must name the server that takes the writes",
  ER_USER_LIMIT_REACHED: "the user has no connection left",
  ER_TOO_MANY_USER_CONNECTIONS: "the user has no connection left",
  HANDSHAKE_NO_SSL_SUPPORT: "the server offers no TLS",
  ERR_BORINGSSL: "the file of server.tls.ca holds no certificate that can be read",
  ECONNREFUSED: "nothing listens at the server's address",
  ENOTFOUND: "the server's host has no address",
  EAI_AGAIN: "the name of the server's host could not be looked up for now: the name service does not answer",
  ENOENT: "the file of server.socket is not there",
  ETIMEDOUT: "the server does not answer",
  PROTOCOL_CONNECTION_LOST: "the server closed the connection"
}

// The driver gives every failed TLS handshake this code. The platform's
// error of a certificate that does not name the host holds that
// certificate; no other does.
const TLS_FAULT = "HANDSHAKE_SSL_ERROR"

// The text of `@effect/sql-mysql2` for a pool that no server answered in
// time (5 s): its error has no code.
const TIMEOUT = "MysqlClient: Connection timeout"

// Why the store could not be reached, or a statement of the start failed:
// one line with the error's code, and none of the driver's text.
export const connectFault = (error: SqlError.SqlError): string => {
  const cause: unknown = error.reason.cause
  const found: { readonly code?: unknown; readonly errno?: unknown } = typeof cause === "object" && cause !== null ? cause : {}
  const code = typeof found.code === "string" && /^[A-Z][A-Z0-9_]{1,60}$/.test(found.code)
    ? found.code
    : typeof found.errno === "number"
    ? `errno ${found.errno}`
    : undefined
  if (code === undefined && error.reason.message === TIMEOUT) return `the store on MariaDB: ${FAULTS["ETIMEDOUT"]} (no answer in time)`
  // The reason's own text is Effect's or this module's, never the driver's.
  if (code === undefined) return `the store on MariaDB: ${error.reason.message}`
  const what = code === TLS_FAULT
    ? "cert" in found
      ? "the server's certificate does not name server.host"
      : "the server's certificate could not be verified: no authority of server.tls.ca (or of the system's list) signed it, or its time is over"
    : FAULTS[code] ?? error.reason.message
  return `the store on MariaDB: ${what} (${code})`
}

// `attempt`, which opens a connection, tried again while the server refuses
// its login and `logins` has another one.
export const withLogins = <A, R>(logins: Logins, attempt: Effect.Effect<A, SqlError.SqlError, R>): Effect.Effect<A, SqlError.SqlError, R> =>
  Effect.suspend(() => {
    const version = logins.version()
    return Effect.catchIf(attempt, loginRefused, (error) =>
      Effect.flatMap(logins.refused(version), (again) => (again ? withLogins(logins, attempt) : Effect.fail(error))))
  })

// The layer of the driver's client over the server: `MysqlClient` and
// `SqlClient`, one pool. Its build fails with the driver's `SqlError` when
// an option is refused (`checked`), or the server does not answer
// `select 1`.
export const client = (options: Options): Layer.Layer<MysqlClient.MysqlClient | SqlClient.SqlClient, SqlError.SqlError> =>
  Layer.effectContext(
    Effect.andThen(
      checked(options),
      Effect.map(
        withLogins(loginsOf(options), MysqlClient.make(driverConfig(options))),
        (made) => Context.make(MysqlClient.MysqlClient, made).pipe(Context.add(SqlClient.SqlClient, made))
      )
    )
  ).pipe(Layer.provide(Reactivity.layer))
