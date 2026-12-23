// Tests of the store's tag (store.ts): `unreached`, which tells a database
// that was not reached from each other failure of a store.

import * as assert from "node:assert/strict"
import { test } from "node:test"
import * as SqlError from "effect/sql/SqlError"
import { StoreError, unreached } from "./store.ts"

test("unreached: the driver's ConnectionError in a StoreError, also inside an error that holds it as its cause; not another class of the driver's error, not another cause", () => {
  const failed = (cause: unknown) => new StoreError({ op: "events", cause })
  const gone = new SqlError.SqlError({ reason: new SqlError.ConnectionError({ cause: { code: "ECONNREFUSED" } }) })
  assert.deepEqual([gone, failed(gone), new Error("a stack that did not build", { cause: failed(gone) })].map(unreached), [true, true, true])
  const others = [
    failed(new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause: { errno: 1064 } }) })),
    failed(new SqlError.SqlError({ reason: new SqlError.AuthenticationError({ cause: { errno: 1045 } }) })),
    failed(new Error("ECONNREFUSED")),
    failed(undefined),
    "ConnectionError",
    null
  ]
  assert.deepEqual(others.map(unreached), others.map(() => false))
})
