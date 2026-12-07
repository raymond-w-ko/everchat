// The writes that tests use to set a chat up, each through the members that
// the program uses (`commit`, `beginTurn`), so that a test writes a chat's
// rows as the program writes them: one event, one transaction. `Store` has
// no member that writes one table's rows alone (packages/core/AGENTS.md,
// "The store's writes"); a test that needs a row that no event writes (a
// pick, a goal, an image) writes it with plain SQL (the harness's `write`).
// It imports `effect`, the core and the files beside it, and nothing of a
// database: every test may use it, on every store.

import { Effect } from "effect"
import type { Message, NewMessage, NewNode, NewUsage, Store, StoreError, Turn, TurnStart, View } from "@everchat/core/store"
import { change } from "./harness.ts"

type Writer = typeof Store.Service

// Pages of the log, with no event (the memory's rows of a change with no
// event): the next ids, as written. `key`: the sender's key of the first.
export const append = (store: Writer, messages: ReadonlyArray<NewMessage>, key: string | null = null): Effect.Effect<Array<Message>, StoreError> =>
  Effect.map(store.commit(change({ messages, key })), (committed) => committed.messages)

// A turn, whose first message is `firstMsg`, and its `start` event
// (`beginTurn`): its row.
export const startTurn = (store: Writer, start: TurnStart & { readonly firstMsg: number }): Effect.Effect<Turn, StoreError> =>
  Effect.map(store.beginTurn({ head: start.head, steps: start.steps ?? null, tokens: start.tokens ?? null }, start.firstMsg), (begun) => begun.turn)

// The end of a turn, with its `end` event, as the turn loop writes it
// after its last page (a `logged` commit with no page).
export const endTurn = (store: Writer, turn: number, status: "done" | "stopped" | "failed", why: string | null = null): Effect.Effect<void, StoreError> =>
  Effect.asVoid(store.commit(change({ event: { _tag: "logged", then: [{ _tag: "endTurn", turn, status, why }] } })))

// The tree's nodes, the views and the usage of a change with no event.
export const putNodes = (store: Writer, nodes: ReadonlyArray<NewNode>): Effect.Effect<void, StoreError> => Effect.asVoid(store.commit(change({ nodes })))
export const putView = (store: Writer, view: View): Effect.Effect<void, StoreError> => Effect.asVoid(store.commit(change({ views: [view] })))
export const addUsage = (store: Writer, usage: NewUsage): Effect.Effect<void, StoreError> => Effect.asVoid(store.commit(change({ usage: [usage] })))

// The note that tells the chat of the end of the approval `approval`, with
// the write that marks the row told (`tellApproval`): its first page.
export const tellApproval = (store: Writer, approval: number, text = `Approval ${approval} ended.`): Effect.Effect<Message, StoreError> =>
  Effect.map(
    store.commit(change({ messages: [{ kind: "note", text }], event: { _tag: "logged", then: [{ _tag: "tellApproval", approval }] } })),
    (committed) => committed.messages[0]!
  )
