// The contract's harness on MariaDB
// =================================
// A `Harness` of the store's contract (`@everchat/sqlite/contract/harness`;
// packages/sqlite/AGENTS.md, "The contract's suites") over the private
// servers of `./server.ts`, so that the suites that SQLite's store passes
// run, from the same text, on the store on MariaDB (`../src/mariadb.ts`).
//
// - A place is a schema's name, random, of the test (`t_` and 16 hexadecimal
//   digits). `newFile()` only gives the name; the schema is made at the
//   place's first use by another member: each table's file in the order of
//   `TABLES`, then the seed, as `make` of `./schema.ts` does.
// - `withStore(place, effect, opts)`: the place's one tenant and one chat,
//   made by its first launch as SQLite's local layers make them (`Chats.make`
//   with a fixed tenant and `opts.pick`), then `Chats.store` with
//   `opts.launch`, in one scope, with `Store` given to `effect`. A place with
//   a tenant (made by `Chats` in a case) and no chat gets its chat in that
//   tenant; a place with two tenants, or a tenant with two chats, is a
//   defect, as on SQLite. `withChats`: the tag `Chats` over the place.
//   `withReads`: `Chats.reads` of the place's one chat; with none, a
//   `StoreError` (op `open`), as SQLite's reads. `alive` is not read: the
//   store on MariaDB has no probe of a pid; its `ownerLive` is false.
// - The lease: each place's making sets the lease's row (the seed's) to
//   the harness's holding (`OWNER`, `EPOCH`, `until` far ahead), and each
//   store's layer has that holding (`HELD`), with the real fence: every
//   write of the suites runs its locking read of the row first.
// - The store's layers connect as the store's user (`USER` of
//   `./server.ts`), with the rights of `schema/mariadb-admin/grants.sql`,
//   which each place's making runs; `rows`, `write` and `copy` as root.
// - `rows`, `write`: plain SQL in the place, as the server's root, a blob
//   back as a `Uint8Array`. `copy(from)`: a new schema from the files, with
//   every row of `from`, ids too: each table's rows in the order of
//   `TABLES`, with the server's check of references on; InnoDB's next id of
//   a table goes on after its highest. It copies a place in which no write
//   is in flight, as the contract asks (no store has `from` open): its
//   statements are one for each table, not one snapshot, so a write that
//   commits between two of them can leave the copy a row whose reference
//   it did not copy.
// - `has.version` is false: the store on MariaDB has no `Reads.version`.
// - A place's schema is made one time: the first call on the place starts
//   the making, and every call shares its one promise, so a call during the
//   making waits for it and a call after it finds the place made; a making
//   that failed fails each later call with its error, as making it again
//   would fail at `create database` on what the first one left.
// - A failed `open` leaves nothing: when a statement after the connection's
//   reservation fails, `open` closes its scope (and so the connection)
//   before it fails, and `close` after it has nothing to close.
//
// The cost: no client process for each call. For each server the harness
// keeps one connection of the driver as root, with the store's session
// (`SESSION` of `../src/session.ts`), for `rows`, `write`, `copy` and the
// making of a schema, its calls one after another (each starts with a `use`
// of its schema); and each `withStore`, `withChats` and `withReads` builds a
// store's layer (its pool) for the place, closed when the call ends. That
// connection gives a DECIMAL (MariaDB's `sum` of integers) as a number, as
// SQLite gives a sum, where the driver's default is a text: a sum of a
// query is compared as a number.
//
// The server: started by `./server.ts`, with its `STORAGE` (where and when
// InnoDB writes to its files); the harness sets nothing of its own on it.
//
// Two versions, one harness: the suites keep their harness in a module's
// variable, so a test file gives them one object for every server. `open`
// (a `describe`'s `beforeAll`, after its server started) makes that
// server's connection and the server of the places that `newFile` names
// from then on; each call goes to the server of its place; `close` (the
// `afterAll`, before the server's stop) closes the connection.

import { MysqlClient } from "@effect/sql-mysql2"
import { Effect, Exit, Layer, Option, Redacted, Scope } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, type SqlConnection } from "effect/sql"
import { Chats, type Options, Reads, Store, StoreError } from "@everchat/core/store"
import { type Harness, options } from "@everchat/sqlite/contract/harness"
import { uuidText } from "@everchat/sqlite/sql"
import { holding, Lease } from "../src/lease.ts"
import { chatsLayerNoDatabase } from "../src/mariadb.ts"
import { SESSION, session } from "../src/session.ts"
import { TABLES } from "../src/tables.ts"
import { grants, seed, texts } from "./schema.ts"
import { PASSWORD, type Server, USER } from "./server.ts"

// The holding of the lease of every place of the harness, which its
// making writes in the lease's row: a place is a schema of its own, and
// the suites open a place's reads inside its store (two layers at once),
// which a take for each layer (`takeLease`, one process at a time) would
// make wait; the lease's own tests prove the take.
export const OWNER = "harness"
export const EPOCH = 1
// The lease's `until` of a place: far ahead (ms).
export const FAR = 9_000_000_000_000_000

// The lease of a store's layer of the harness: the holding of `OWNER` and
// `EPOCH`, with the real fence, and no renew.
export const HELD = Layer.effect(Lease, Effect.map(holding(OWNER, EPOCH), (held) => held.lease))

// The statement that gives a place's lease to the harness's holding.
export const HOLD = `update everchat_lease set owner = '${OWNER}', epoch = ${EPOCH}, until = ${FAR} where id = 1`

// The tenant of a place's first launch, as the local file's is made once.
export const TENANT = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c"

// A new place's name: a schema's name of the test.
const named = () => "t_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16)

// A server's connection as root: its runs one after another.
interface Root {
  readonly server: Server
  readonly scope: Scope.Closeable
  readonly conn: SqlConnection.Connection
  // The end of the last run: the next one starts after it.
  last: Promise<unknown>
}

// A place: its server's connection, and the making of its schema, once it
// started (one promise for every call).
interface Place {
  readonly root: Root
  made: Promise<void> | undefined
}

// A row as `rows` gives it: a `Buffer` as a plain `Uint8Array`.
const plain = (row: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Buffer.isBuffer(value) ? new Uint8Array(value) : value]))

// Runs `body` on the root's connection after the run before it.
const serial = <A>(root: Root, body: () => Promise<A>): Promise<A> => {
  const run = root.last.then(body, body)
  root.last = run.catch(() => undefined)
  return run
}

// One statement (or several in one text: a table's file, the seed) on the
// root's connection: the rows that it gives.
const statement = (root: Root, text: string, params: ReadonlyArray<unknown> = []): Promise<ReadonlyArray<unknown>> =>
  Effect.runPromise(root.conn.executeUnprepared(text, params, undefined))

// The text of a schema's name in a statement: the names of this file only.
const quoted = (name: string) => {
  if (!/^t_[0-9a-f]{16}$/.test(name)) throw new Error(`${JSON.stringify(name)} is no place of the harness`)
  return "`" + name + "`"
}

// The harness, and the opening and closing of the server that its new
// places are on.
export const mariadbHarness = () => {
  const places = new Map<string, Place>()
  let current: Root | undefined

  const placeOf = (name: string): Place => {
    const place = places.get(name)
    if (place === undefined) throw new Error(`${JSON.stringify(name)} is no place that newFile gave`)
    return place
  }

  // Makes the schema `name` with each table's file, the seed when `seeded`,
  // and the grants to the store's user. On the root's connection, inside a
  // run of `serial`.
  const makeSchema = async (root: Root, name: string, seeded: boolean) => {
    await statement(root, `create database ${quoted(name)} default character set utf8mb4 collate utf8mb4_nopad_bin`)
    await statement(root, `use ${quoted(name)}`)
    await statement(root, "set foreign_key_checks = 1")
    const files = texts()
    for (const table of TABLES) {
      try {
        await statement(root, files[table])
      } catch (cause) {
        throw new Error(`The file of ${table} failed in the schema ${name}: ${String(cause)}`)
      }
    }
    if (seeded) {
      await statement(root, seed())
      await statement(root, HOLD)
    }
    await statement(root, grants())
  }

  // The place's schema, made at its first use. The making is read and set
  // before the call's first wait, so calls at once share the one making.
  const ready = async (name: string): Promise<Place> => {
    const place = placeOf(name)
    place.made ??= serial(place.root, () => makeSchema(place.root, name, true))
    await place.made
    return place
  }

  // Runs `text` in the place's schema: the rows that it gives.
  const inPlace = async (name: string, text: string, params: ReadonlyArray<unknown> = []) => {
    const place = await ready(name)
    return serial(place.root, async () => {
      await statement(place.root, `use ${quoted(name)}`)
      return statement(place.root, text, params)
    })
  }

  // The store's layer over the place, as the store's user: `Chats`, and
  // the store's client.
  const layer = (name: string) =>
    chatsLayerNoDatabase.pipe(
      Layer.provide(HELD),
      Layer.provideMerge(session({ socket: placeOf(name).root.server.socket, user: USER, password: Redacted.make(PASSWORD), schema: name }))
    )

  // The place's one tenant, and its one chat when it has one, by the
  // store's client (as SQLite's local layers find the file's chat).
  const theChat = (sql: SqlClient.SqlClient) =>
    Effect.gen(function*() {
      const tenants = yield* sql<{ id: Uint8Array }>`select id from everchat_tenant`
      if (tenants.length > 1) return yield* Effect.die(new Error(`a place of the harness holds one tenant, and this one holds ${tenants.length}`))
      const tenant = tenants[0]
      if (tenant === undefined) return { tenant: TENANT, chat: Option.none<string>() }
      const chats = yield* sql<{ uuid: Uint8Array }>`select uuid from everchat_chat where tenant = ${tenant.id}`
      if (chats.length > 1) return yield* Effect.die(new Error(`a place of the harness holds one chat, and this one holds ${chats.length}`))
      return { tenant: uuidText(tenant.id), chat: Option.map(Option.fromUndefinedOr(chats[0]), (chat) => uuidText(chat.uuid)) }
    })

  const harness: Harness = {
    newFile: () => {
      if (current === undefined) throw new Error("no server is open: a describe's beforeAll opens one")
      const name = named()
      places.set(name, { root: current, made: undefined })
      return name
    },
    withStore: async (place, effect, opts: Options = options()) => {
      await ready(place)
      return Effect.runPromise(
        Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const chats = yield* Chats
          const found = yield* theChat(sql)
          const chat = Option.isSome(found.chat) ? found.chat.value : yield* chats.make(found.tenant, crypto.randomUUID(), opts.pick)
          const store = yield* chats.store(found.tenant, chat, opts.launch)
          return yield* Effect.provideService(effect, Store, store)
        }).pipe(Effect.scoped, Effect.provide(layer(place)))
      )
    },
    withChats: async (place, effect) => {
      await ready(place)
      return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(layer(place))))
    },
    withReads: async (place, effect) => {
      await ready(place)
      return Effect.runPromise(
        Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const chats = yield* Chats
          const found = yield* theChat(sql)
          if (Option.isNone(found.chat)) {
            return yield* new StoreError({ op: "open", cause: new Error("the place has no chat yet: a launch makes it") })
          }
          const reads = yield* chats.reads(found.tenant, found.chat.value)
          return yield* Effect.provideService(effect, Reads, reads)
        }).pipe(Effect.scoped, Effect.provide(layer(place)))
      )
    },
    rows: async <A = Record<string, unknown>>(place: string, query: string) =>
      (await inPlace(place, query)).map((row) => plain(row as Record<string, unknown>)) as Array<A>,
    write: async (place, text, params) => {
      await inPlace(place, text, params ?? [])
    },
    copy: async (from) => {
      const source = await ready(from)
      const root = source.root
      const to = named()
      await serial(root, async () => {
        await makeSchema(root, to, false)
        for (const table of TABLES) {
          // The columns that take a value: not a generated one.
          const columns = (await statement(
            root,
            "select column_name as name from information_schema.columns where table_schema = ? and table_name = ? and is_generated = 'NEVER' order by ordinal_position",
            [from, table]
          )).map((row) => "`" + String((row as { name: unknown }).name) + "`").join(", ")
          await statement(root, `insert into ${quoted(to)}.${table} (${columns}) select ${columns} from ${quoted(from)}.${table}`)
        }
      })
      places.set(to, { root, made: Promise.resolve() })
      return to
    },
    has: { version: false }
  }

  // Opens the connection of `server`, whose places `newFile` names from now
  // on. When it fails, it first closes what it opened.
  const open = async (server: Server) => {
    const scope = await Effect.runPromise(Scope.make())
    const conn = await Effect.runPromise(
      Effect.gen(function*() {
        const driver = yield* MysqlClient.make({
          username: "root",
          maxConnections: 1,
          poolConfig: { socketPath: server.socket, decimalNumbers: true }
        })
        const conn = yield* driver.reserve
        yield* conn.executeUnprepared(SESSION, [], undefined)
        return conn
      }).pipe(
        Scope.provide(scope),
        Effect.provide(Reactivity.layer),
        Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void))
      )
    )
    current = { server, scope, conn, last: Promise.resolve() }
  }

  // Closes the connection of the server that is open.
  const close = async () => {
    const root = current
    current = undefined
    if (root === undefined) return
    await root.last
    await Effect.runPromise(Scope.close(root.scope, Exit.void))
  }

  return { harness, open, close }
}
