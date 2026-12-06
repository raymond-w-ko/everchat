// The client
// ==========
// The driver's client of a MariaDB server: the layer of
// `@effect/sql-mysql2`'s `MysqlClient`, and so of `effect`'s generic
// `SqlClient`, a pool of connections. `client(options)` names the server,
// the user, the password (a `Redacted` text, or none for a user with no
// password), the schema (or none: the caller then names a table with its
// schema) and the size of the pool. No option has a default but the pool's
// size: no user, schema, path or host is in the code; they come from the
// caller.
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
// fails the build with the driver's `SqlError` (its reason a
// `ConnectionError`, or an `AuthenticationError` for a wrong password), not
// a defect, and the pool is closed with the layer's scope. The password
// goes to the driver only, as its `Redacted` value: it is in no error's
// text.
//
// What it is not: no setting of the session (the store's: R13), and no SQL
// of its own: the store is `./store` (`@everchat/sqlite/sql`, with
// MariaDB's dialect).

import { MysqlClient } from "@effect/sql-mysql2"
import { Context, Effect, Layer, type Redacted } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, SqlError } from "effect/sql"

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

export type Options = Server & {
  // The user's name.
  readonly user: string
  // The user's password; none for a user with no password.
  readonly password?: Redacted.Redacted | undefined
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

// The driver's config for `options`: a socket's path, or a host and a port
// with verified TLS, and the pool's size.
export const driverConfig = (options: Options): MysqlClient.MysqlClientConfig => {
  const common = {
    username: options.user,
    password: options.password,
    database: options.schema,
    maxConnections: options.pool ?? POOL
  }
  if ("socket" in options) return { ...common, poolConfig: { socketPath: options.socket } }
  return {
    ...common,
    host: options.host,
    port: options.port,
    poolConfig: {
      ssl: {
        ...(options.tls.ca === undefined ? {} : { ca: options.tls.ca }),
        rejectUnauthorized: true,
        verifyIdentity: true,
        minVersion: TLS_MIN
      }
    }
  }
}

// The layer of the driver's client over the server: `MysqlClient` and
// `SqlClient`, one pool. Its build fails with the driver's `SqlError` when
// an option is refused (`checked`), or the server does not answer
// `select 1`.
export const client = (options: Options): Layer.Layer<MysqlClient.MysqlClient | SqlClient.SqlClient, SqlError.SqlError> =>
  Layer.effectContext(
    Effect.andThen(
      checked(options),
      Effect.map(
        MysqlClient.make(driverConfig(options)),
        (made) => Context.make(MysqlClient.MysqlClient, made).pipe(Context.add(SqlClient.SqlClient, made))
      )
    )
  ).pipe(Layer.provide(Reactivity.layer))
