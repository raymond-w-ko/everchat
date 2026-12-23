// The stage
// =========
// One copy of a product is a stage (`acme_dev`, `acme_qa`), each with its
// own schema. The lease's one row holds the name of the stage that the
// schema belongs to (`everchat_lease.stage`), which the administrator's
// seed writes, and the host's config holds the name of the stage that the
// host serves (`./config`, `stage`). `checkStage(stage)` compares the two
// at the start, after the check of the schema and before the take of the
// lease (`./store`, `checkedStore`): a host of `acme_qa` on a copy of the
// database of `acme_dev` ends there, and has written nothing.
//
// The two names are compared as they are written, letter case too. No
// statement of the store writes the name, and its user has no right to
// (`schema/mariadb-admin/grants.sql`): an administrator clears a copy by an
// update of it (the package's `AGENTS.md`, "The stage").

import { Effect, Schema } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { fieldName } from "./config.ts"
import { LeaseMissing, ROW } from "./lease.ts"

// The database is not of the config's stage: `found` is the name in it,
// empty when it has none.
export class WrongStage extends Schema.TaggedError<WrongStage>()("WrongStage", {
  wanted: Schema.String,
  found: Schema.String
}) {
  override get message() {
    // The name in the database is an administrator's text: one that is not
    // plain is quoted, escaped and cut, so it adds no line.
    const has = this.found === "" ? "names no stage" : `is of the stage ${fieldName(this.found)}`
    return `the database ${has}, and the config's stage is ${fieldName(this.wanted)}: this host does not work on it until an administrator changes the name in everchat_lease.stage`
  }
}

const Row = Schema.Struct({ stage: Schema.String })

// Ends with nothing when the lease's row names `stage`, and fails with
// `WrongStage` when it names another or none, or with `LeaseMissing` when
// the row is not there. It writes nothing.
export const checkStage = (stage: string): Effect.Effect<void, WrongStage | LeaseMissing | SqlError.SqlError, SqlClient.SqlClient> =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`select stage from everchat_lease where id = ${ROW}`
    if (rows.length === 0) return yield* new LeaseMissing()
    const { stage: found } = yield* Effect.orDie(Schema.decodeUnknownEffect(Row)(rows[0]))
    if (found !== stage) return yield* new WrongStage({ wanted: stage, found })
  })
