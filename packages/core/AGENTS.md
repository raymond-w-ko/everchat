`packages/core/` (`@everchat/core`): the core.
The root `AGENTS.md` holds the rules for every file.

## Files and entries

- `packages/core/` (`@everchat/core`): the core. Its modules, flat, are in
  `packages/core/src/`: the memory, the turn loop, requests, the cache, the
  head and the prompt, the cap of a result, and the tags of the seams (the
  store, the sandbox, the functions). It has no runtime API (see
  "The boundaries of the core" below). `packages/core/tsconfig.core.d.ts`
  declares, for the core's own type check only, what it may use beyond
  `ESNext`. Its entries: `.` (the turn loop) and one for each module that
  another package imports.
- `packages/core/src/tables.ts` (the entry `./tables`): the one
  description of the tables, from which SQLite's schema
  (`@everchat/sqlite/schema`) and MariaDB's files (`@everchat/mariadb/tables`,
  `just schema`) are made: each table's purpose, columns (a small set of
  types, `not null`, a default, a simple check, whether it `changes`), key,
  references, unique keys, indexes and deletes. It is data, with no
  import, in the core because both stores read it. The columns that
  `changes` names are the only ones that a rule may change (the shared
  store's `transition`) and, on MariaDB, that the store's user may update
  (`schema/mariadb-admin/grants.sql`; `grants.test.ts` of `mariadb` holds
  the two lists equal).
- `packages/core/src/variables.ts` (the entry `./variables`): the names of the
  environment's variables that hold a secret, of the local program and of the
  hosted entry, and the list of all of them (`SECRETS`), which no command of
  the shell gets. Both read their variables by these names. A new variable with a
  secret goes there; a test of `host` fails when the entry reads one that is not
  in the list.
- A test goes with the code that it tests, so
  four tests named after a module of the core are in other packages:
  `sandbox.test.ts` in `codemode` (the engine of `thread.ts`),
  `store.test.ts` in `sqlite` (the store in `sqlite.ts`), and in `local`
  `functions.test.ts` (the local functions; the core's functions and the
  hosted set are tested in the core's own `functions.test.ts`) and
  `limit.test.ts` (most of it the files of `limitfile.ts`). The tests of the
  core reach the SQLite store and the shared test code by the names of their
  packages, as development dependencies of the core (`@everchat/sqlite/bun`,
  `@everchat/local/testing`).

## Code mode is the only primary tool

How it is built (`packages/core/src/sandbox.ts`,
`packages/codemode/src/thread.ts`, `packages/core/src/functions.ts`,
`packages/local/src/localfunctions.ts`):

- The tool's description lists the functions as TypeScript declarations
  (`packages/core/src/head.ts`), in the order of `DECLARATIONS` in
  `packages/local/src/localfunctions.ts`. That order is part of the prompt
  cache's key. To add a function that needs only the memory and the store, add
  its declaration, its arguments' schema, and its code to `core` in
  `packages/core/src/functions.ts`. To add a local one (the shell, the files,
  the work directory), add them in `packages/local/src/localfunctions.ts`.
  Either way, give it its place in `DECLARATIONS`, and add a test. A function
  that a host's chat has (one that needs only the memory and the store) also
  gets its place in `HOSTED` in `packages/core/src/functions.ts`:
  `hostedLayer` builds the functions of a host's chat from it, in its order,
  and that order is part of the prompt cache's key of a host's chat. The
  functions of a hosted deployment's provider come after them
  (`hostedLayer(declarations, more, absent)`).
- An absent function is a name that a program may know from an older head,
  and whose function is not there now: a turn that goes on after a restart
  keeps the head of its row and gets the functions of the new load. `make`
  takes such names (`absent`). They are in `Functions.names` and in no
  declaration, so no head shows them; a call gets a row, fails with "<name> is
  not there now: ..." and never stops the turn. A name that the stack does
  not know of gets the engine's own error ("<namespace> is not defined").

## One system prompt for every kind of request

The chat's turns, its compactions, and its subagents all send the same system
prompt and the same tool list. The system prompt names each kind of request
and holds its rules. A block after the view says which kind this request is
(for example, one that starts `Subagent task:`). Each stack makes the head
one time, at the load, from its list of functions (`head` in
`packages/core/src/head.ts`), and gives that one value to the turn loop and to
the compactor: the option `head` of `Turns.layer` and of `Compactor.layer`.

The reason is the prompt cache: a request can read another request's cache
only when both start with the same bytes. With one prompt, a subagent reads
the view that the chat already sent, and does not pay for it again.

Two rules follow:

- Do not give a role its own system prompt. Add a section to the shared one.
- The prompt does not enforce what a role may do. The code does: a function
  that a subagent may not use returns an error.

The person sets two fields of the prompt, and nothing more. The fixed text
(`PROMPT` in `packages/core/src/prompt.ts`) cannot be replaced: no file and
no option does it.

- The name: `head(declarations, rules, name)` puts it in place of each
  "EverChat" of the fixed text (16 places, `named` of `prompt.ts`), and
  nowhere else. A name is 1 to 64 characters: letters and digits (`\p{L}`,
  `\p{N}`), and between two of them one space, `.`, `_` or `-`; so it starts
  and ends with a letter or a digit, and has no line end and no control
  character. `nameFault` says why a name is refused; `named` and `head`
  throw for one (a defect of the host). `named(NAME)` is `PROMPT`.
- The rules: the person's own instructions, appended at the end under
  "# The user's instructions". A blank text is none. They come from the
  file that the local config names (`rules`), or from the hosted entry's
  config (`instructions`), each of at most `RULES_MAX` (32,768) bytes of
  UTF-8, which the host checks.

With neither field the head keeps the bytes of a head with none (the hash
case of `compactor.test.ts`). A host gives both at the load, so a change
applies at the next load.

A computer task is the exception. It has no view and another tool, so it
keeps its own prompt.

## The memory

Keep what is EverChat's own idea: the memory (the log, the tree of summaries,
and the view that each request shows the model), and the prompt-cache rule in
`ref/src/askai.ts`.
When a library replaces code that these depend on, make sure the behavior
stays the same, and test it.

The close of the turn loop's layer (`Turns.layer`) first cuts the turn that
runs and the memory's compactions at one time (`Memory.cut`): no compaction
starts from then on, and a compaction's write that waits for the memory's
lock is cut as the close begins, not after the turn's call in flight. A
write that holds the lock ends first. A node whose compaction was cut stays
not built, and the next launch's load asks for it again.

A turn whose read or write of the store fails stops the turn loop for the
launch, and its row stays running. From then on `Turns.stopped` gives the
fault, and `say` and `ready` fail with it before they write, so no second
turn starts beside the one that runs; a key that the chat has still gives
`repeat`. The owner builds the stack again over the store, which goes on
with the turn. A host does it by itself (`docs/host.md`, section 2, "A loop
that stopped"). So that it can bound the requests that it repeats, every
request to a model, a turn's or a compaction's, each try too, first runs
`BeforeSend` (`packages/core/src/ask.ts`), an effect that the owner may give
when it builds the stack: there the host counts, and holds each request
until the load is whole. A path to a wire that does not go through `Ask`
would go around that count: add none.

At each commit, a message that is not answered has a turn that runs: a
turn's end and the next turn of a message that waits are one transaction
(`endTurn` with `next`), under the loop's lock. So a new process finds all
that it has to go on with in the turns that run: `Chats.running` gives
their chats, of every tenant, each with the count of the crashes since the
turn began (`docs/host.md`, section 2, "The turns that the last process
left").

## The store's writes: one event, one flat transaction

The store (`packages/core/src/store.ts`, a seam) owns each transaction.
Each member that writes is one flat transaction (no savepoint), short, and
sequential: its steps run in order on one connection. A caller never
passes an effect into a transaction; there is no `transaction` member.

- The writes of one event are data. The memory's change and its event go
  to `commit` (`Change`, with `Logged`: `logged` and its `Then` writes,
  `accepted`, `offered`); a note's write is a `NoteWrite`, a source's an
  `OfferWrite`. The other writes of more than one step have their own
  member: `beginTurn` (a turn with its `start`; only tests call it, to set
  a chat up), `startProgram` (a program's call, with its `call` event) and
  `takeIn` (a turn's item of the person's messages, with `taken`).
- Nothing of a caller runs inside the transaction: no fork, no stream, no
  side effect. A publish goes after the commit (the memory's `then`, the
  turn loop's `publish`).
- An error that ends the transaction fails the whole member; nothing in
  the store catches it and goes on. No member runs twice.
- An interrupted member rolls back and leaves no transaction open.
- `Store` has no member that writes one table's rows alone: a caller
  cannot split one event's rows into separate transactions. The writes
  that a test needs to set a chat up go through `commit` and `beginTurn`
  too (`@everchat/sqlite/contract/writes`). A restart's cut turn goes on
  with its `start` event by `resumeTurn`, which refuses a turn that does
  not run.

## The rules of the rows that change

A row that changes after its insert (a turn's end, a call's end and its
process group, a call that waits for an answer, an approval's states, a
wake-up's slots, fires, counts and stop, the chat's switch of its
wake-ups) changes by a rule of the core, never by SQL:

- A rule is a pure, synchronous function, `(row, input, now) => row'` or
  a refusal (`Ruled` of `packages/core/src/rules.ts`): it reaches nothing
  outside its arguments, so it cannot fork, stream, publish or read the
  clock. `rules.ts` (the entry `./rules`) holds the turns', the calls',
  the approvals' and the chat's; `wake.ts` (the entry `./wake`) the
  wake-ups'.
- The store reads the row by its key under the chat's lock, reads the
  clock after that read (a read that took a while is judged at the time
  when its row was known: an answer at `WAIT` whose read ends past it
  expires), calls the rule, and writes only the columns that changed, as
  bound values, in the member's one transaction (the shared store's
  `transition`, `@everchat/sqlite/sql`). A change of many rows
  (`expireApprovals`, `cutApprovals`) is one select of its candidates (the
  expiry's: the pending rows made before `WAIT` ago, by the range of the
  index (chat, status, created)), the rule over them in memory as the
  final check of each, and one update by their keys for each set of equal
  changes, at most 500 keys each (`transitionAll`). How a write reads a refusal is the write's: a
  failure (`pendCall`, and the steps `tellApproval` and `fireWake` of a
  commit, and `resumeTurn` by `resumeFault`), or "nothing changed" (the
  step `endTurn`, `endCall`, `setCallPgid`, `pendWake`, `settleWake`,
  `stopWake`, `setWakeups`, `answerApproval`'s `closed`, `startApproval`,
  `endApproval`). `pendCall` asks `waitFault` before it calls the
  caller's `output`: a call that may not wait never calls it. `makeWake`
  asks `full` of its count of active rows.
- Each input of a member that writes is decoded first, at the store's
  edge, before its transaction, with the Schemas of `inputs.ts` (the
  entry `./inputs`, `decodeInput`): a field missing or of another type, a
  word outside its list (a turn's, a call's, an approval's or a
  wake-up's end, a turn's item's kind), and a number that its column
  cannot hold. Every number of every input is decoded by one rule
  (`whole`): an integer (`Schema.Int`) within the range of the type of the
  column that takes it, read from the description of the tables (an
  `int8`, an `int32`, an `int64` within the safe integers); the
  description has no column of a real number. The entries decode their
  inputs too, before any transaction: `Chats.make`, `Chats.store` and
  `Chats.reads` (the tenant, the chat's UUID, which the caller of `make`
  chooses, the pick, the launch), and
  the local store's layer (`@everchat/sqlite/bun`: its pick and its
  launch). A caller that casts past the types gets the same typed
  `StoreError` on every store, never a defect, and nothing is written
  (ec-11.6, ec-11.9). The checks below run next.
- The checks of an input (`...Fault`: `ceilingFault`, `answerFault`,
  `makeFault`, `newCallFault`, `eventFault`, `pendFault`, `readFault`,
  `stopFault`) say why a store refuses an input before its transaction.
  The rules across a row's columns are here only, not in the database's
  checks or triggers (since the mark 10): `makeFault` holds a wake-up's
  shape (a routine or a reminder, a reminder's first slot, its turn and
  call), `newCallFault` a call's vendor's id, and `eventFault` an event's
  messages (both pages or neither, read as given and not as the type
  says, and in order). An approval that expires loses its who and its
  text, whatever the pending row held. The tests' properties start from
  every row that the checks of mark 9 accepted, not only the rows that
  today's callers make (ec-11.4). `numberFault` is the one check
  of a number that a store writes: a whole number up to 2^53, and one of
  32 bits for a column of 32 bits (a node's level, a turn's `steps`, a
  call's `pgid`, a wake-up's counts of fires and failures, which `fire`
  and `settle` refuse past it). So every store refuses the same numbers, with the same
  `StoreError`.
- The tests of the rules run in memory, once, with no store
  (`rules.test.ts`, `wake.test.ts`): fixed cases of each rule, the
  property that each row a rule gives keeps the table's rules across its
  columns and changes only the columns that change (the description), and the
  comparison of the wake-ups' rules with a model of the page's states over
  seeded sequences. The contract's suites keep a case of each member on
  each database, for the wiring.

## A message from outside a turn: the source

The turn loop (`packages/core/src/turn.ts`) has one way in besides the
person's message: a source (`Source`, a seam), whose message starts a turn
of its own and never steers a turn that runs. Its first user is the result
of a call that ran after a person's yes (the kind `late`); the second is a
wake-up that came due (the kind `wake`). The core knows only a kind, a text
and a write: no timer, no table and no approval.

- The shape: `Source { next }` gives an `Offer { kind, text, write }` or
  null. The kind is a key of `HEADS` but `user` and `work` (`late` and
  `wake`); another is a defect. The source decides before `next` returns;
  its `write` only marks its own row, and is data, not an effect
  (`OfferWrite` of `store.ts`: `tellApproval` or `fireWake`).
- More than one source: `Source.inOrder(...layers)` joins the layers of
  several into one `Source`. It builds each in its own scope, in the order
  given, with the one memo map of its build (as `Layer.mergeAll` does), so
  a layer that two sources, or a source and the rest of the stack, share
  is built one time, and the finalizers run one time, when that scope
  closes; its `next` asks each `next` in that order and gives the first
  offer that is not null (the sources after it are not asked); a `next`
  that fails fails it, and the sources after it are not asked; with none
  it gives null. Its type keeps the layers' errors and needs.
- Who asks, and when: the loop, under its lock, at two places. At a
  turn's end: after a done turn when no message of the person waits (a
  message that waits starts its own turn first), and after a failed turn
  always; and in `Turns.ready`, which the source's owner calls when it has
  something: with no turn running the offer starts its turn at once; while
  one runs it does nothing, and that turn's end asks. Not after a stop:
  the offer waits for the next end or the next `ready`. A person's
  message (`say`), and `idle`, that come before a stopped turn's end is
  written wait for that end: the message's turn starts after it.
- A source's turn takes the messages that wait. One rule for every source:
  a message of the person that waits (after a failed turn) does not hold
  an offer back, and the offer's turn takes it in, in its first item,
  before the offer's message. With nothing offered the row rests: the
  person must speak again.
- One transaction (the store's `commit`) holds the offer's message (its
  pages and their `message` events), the new turn and its `start`, and the
  source's `write` with the
  message's first page and that turn. A failed write fails it all, and
  stops the memory for the launch, as every failed write does.
- The turn's first item takes the messages after `taken` of the kinds of
  `HEADS` (`user`, `work`, `late`, `wake`), in the order of the messages,
  in one block under the header of the kind of the turn's first message
  (`HEAD`, `LATE`, `WAKE`); a message of another kind is given as
  `<kind>: <text>`. A turn that the person's message starts is as before,
  byte for byte. Only `user` and `work` steer a turn, and only they start
  one by themselves.
- The ceiling of a wake turn: an offer may carry `ceiling: { steps,
  tokens }`, both whole numbers over 0, steps of 32 bits (`ceilingFault`;
  another is a defect of the source, before anything is written); the offer's `commit` keeps it on the turn's
  row in the offer's transaction, and the row keeps it through a restart. Before
  each request `run` counts the turn's steps (its items of the kind
  `turn`) and its tokens (`input + cacheRead + cacheWrite + output` over
  its usage rows, read with `usage({ turn })` at each check, so a restart
  counts the same way). At either one the turn ends `stopped` with the why
  and note `CEILING`, which names no number; no interrupt, no new status.
  The loop then goes on as after a done turn: a waiting message of the
  person starts its turn, else the source is asked. A person's message
  that the turn takes or that steers it runs under the same ceiling. A
  turn at its ceiling takes no steer (`after`, by the same read-only test
  as before a request, `atCeiling`): the message is not written into the
  turn, `taken` stays, and after the stop (or the done end of a step with
  no call) it starts the person's turn, whose first request holds it. The
  first step always runs; a step whose results end the turn ends it done.
  A turn with no ceiling (a person's, or an offer with none) reads nothing
  more from the store; one with a ceiling reads its usage for a steer only
  when a message waits and its steps are under theirs.
- What a chat with no source pays: one `Effect.serviceOption` at the
  layer's build (`Turns.layer` needs nothing more), and one test at each
  turn's end; `ready` does nothing.

Two notes that approval needs, and the wake-ups' notes, all written by the
turn loop, which alone writes a message with its event:

- After each program, in the transaction that logs its `tool` and `echo`
  and after them: one `note` for each call of it that waits for a person's
  yes or no (`store.approvalsOf(<the program's call>)`, in the order of the
  approvals' numbers). The text is `waits(approval)` (`functions.ts`, beside
  `pending`): `Approval <n> waits for a person's yes or no: <fn>(<input>).
  The call did not run.`, the input with no outer brackets, cut at 500
  characters with `…` and never inside a pair. A program with no such call
  logs what it logged before, with one more read. The notes do not steer
  the turn: its next request is as for any program, and a later turn reads
  them in its view.
- After those, in the same transaction: one `note` for each wake-up that a
  call of the program made or stopped (`store.wakesOf(<the program's
  call>)`, in the order of those calls; a row made and stopped by one
  program gets both). The text is `wakeNote` (`functions.ts`, beside
  `waits`): `Wake-up <id> set: next <the row's first on its wall clock>`,
  from `first`, never `due` (`wallClock`: `2026-11-16 09:00
  Europe/Berlin`; a zone that the engine does not know gives UTC), or
  `Wake-up <id> stopped.` for a stop by the model; a stop by the person
  gets none here. A cut program's restart gives them too. One more read at
  each program's end, in every stack.
- `Turns.note(text, write?)`: a note from outside a turn (a no, an
  expiry), logged with its `message` event under the loop's lock, whether a
  turn runs or not; it gives the note's first page. `write`, if given (data:
  `NoteWrite` of `store.ts`, `tellApproval`, `settleWake`, `stopWake` or
  `setWakeups`), is written with that first page in the note's one
  transaction, after its pages and their events, as a source's `write` is
  in an offer's: a `write` that
  fails fails it all, with no page and no event of the note written (and
  the memory stops for the launch, as after every failed write). It starts
  no turn and steers none. Not from inside the loop's lock (a source's
  `next`): it would wait for itself.

## Approval

A function may need a person's yes before each run. The whole path:

- The flag: `Entry.approval` (`functions.ts`); `Functions.approval` holds
  the names. It is not in the declaration, so the head's bytes do not
  change with a setting.
- The gate, in the sandbox's calls (`packages/codemode/src/calls.ts`,
  `invoke`): a program's call of a gated function does not run. Its row is
  written, and `store.pendCall` makes, in one transaction, the approval's
  row from the call's own row (its turn, `fn` and `input`) and ends the
  call `pending`, with `pending(n)` as what the program got. The turn loop
  logs the note `waits(approval)` after the program (above).
- The row (`Approval`, `store.ts`; the table `everchat_approval`), kept for
  ever: `pending`, then `yes`, `no` or `expired`; `yes` to `running`;
  `running` to `done`, `failed` or `cut`. The run is recorded on the
  approval's row only: the call's row stays `pending`, and `result(<call>)`
  reads the run's output from the approval (`functions.ts`, `read`); before
  the run's end, or after a no or an expiry, it is an error that says
  which. `msg` is the first page of the message that told the chat of the
  end, set one time.
- The service: `Approvals` (`packages/core/src/approval.ts`, the entry
  `./approval`). `waiting`: the `pending` rows. `answer(n, { yes, who,
  text? })`: the store's `answerApproval`; it returns when the answer is
  recorded (and a no's note is logged). `Approvals.layer` needs `Store`,
  `Functions` and `Turns`; `Approvals.source` is the turn loop's `Source`,
  over `Store` and `Limit`, given below `Turns.layer`.
- The run, after a yes: in one worker, a fiber of the layer's scope, one
  at a time for a chat, in the order of the answers as the store keeps
  them. A yes (and a load) only wakes the worker; at each wake, and after
  each run, it reads `approvals(["yes"])` and runs the row with the least
  `answered`, and of rows with one time the least number, until no `yes`
  row is left; a row that `startApproval` refuses is passed. A read that
  fails, or a start that fails, is a diagnostic, and the worker waits for
  its next wake (an answer, or the next load). `startApproval` makes the row
  `running` only from `yes`, so the recorded call runs at most one time,
  whatever comes between (two answers, a stop, a crash, a second launch).
  It calls `Functions.call(fn, JSON.parse(input), caller)` with the row's
  own `fn` and `input`, nothing that a program or a model gave later, and
  the caller of the recorded call (its turn, its program, its row). Then
  `endApproval`: `done` with the result's text (a `Shortened`: its
  `whole`), `failed` with the error's message (a defect as `calls.ts`
  words it), `cut` when the run is interrupted (the layer's scope ends:
  `CUT_RUN`). Then `Turns.ready`: a request, not a promise; an offer that
  it does not take stays untold in the store, and a later turn's end, a
  later `ready` or the next load takes it.
- The two messages. A run's end is a message of the kind `late`, from the
  source: `Approval <n>: <fn>(<input>) ran after a yes by <who>.`, then
  `Result:` and the output, or `It failed:` and the message, or the cut's
  sentence; an output over the limit is shown as every result is
  (`Limit.show`: its head, its tail and the line of `result(<call>)`). It
  waits until the chat is idle and starts a turn of its own; its `write`
  sets `msg` (`tellApproval`) in the transaction that logs it. A no and an
  expiry are a note (`Turns.note`), which starts no turn: `Approval <n>:
  <who> said no to <fn>(<input>).` with the person's words after it, if
  any, in quotes; `Approval <n> expired after 7 days with no answer:
  <fn>(<input>). The call did not run.` Its `write` is `tellApproval` with
  the note's first page, in the note's one transaction: a row is told
  exactly when its note is in the log, and a note that fails (a
  diagnostic) is given by the next load. The input is shown as `waits`
  shows it.
- Each note of an approval (`waits`, a no's, an expiry's, the first line
  of a run's end) shows the arguments through `visible` (`functions.ts`,
  by `shownInput`, after its cut): each code point of the General_Category
  `Cc`, `Cf`, `Cs`, `Co`, `Cn`, `Zl` or `Zp`, or with the property
  `Default_Ignorable_Code_Point`, is an escape, `\xNN` below U+0100 and
  else `\u{<hex>}` (small letters, no leading zero, as `\u{202e}`); the
  call's row keeps its `input` exact.
- The 7 days (`WAIT`) are checked at a load and at each answer: nothing
  waits in memory, so an unload, a crash or an upgrade loses no approval.
  An answer after them is `expired`, and is told as an expiry.
- A load (the build of `Approvals.layer`), in this order: `cutApprovals`
  (a run that an earlier launch left is `cut`, never run again); the
  expiries, each with its note; the worker is woken for the rows still
  `yes`; each `no` and `expired` row not told yet gets its note; then
  `Turns.ready`, for a run that ended and was not told.

## The boundaries of the core

- The core has no runtime API, with one exception: `createHash` from
  `node:crypto`, which runs the same on Bun, Node and `workerd` [Q45].
- The tests of the core use `node:test` and `node:assert`, so that they run
  on Bun and on Node: `test`, `beforeEach` and `afterEach` from `node:test`,
  each assertion from `node:assert/strict` (`import * as assert`), and a
  timeout as `test(name, { timeout: 60_000 }, fn)`. A helper module for the
  tests in `packages/core/src/` is not a test: it is in the core's own type
  check, which has no Node types, and under the list of built-ins of the
  core's files, so a helper that imports `node:test` or `node:assert` fails
  both checks; a helper that needs neither passes. A test of the core
  that imports `@everchat/sqlite` or `@everchat/local` (the SQLite store,
  the shared test code) reaches `bun:sqlite`, so it runs on Bun only for
  now.

## The port

- The kind of EverChat's own messages is `asst` (short for "assistant") in the
  new code. Upstream says `unii` and the old code says `ever`. Keep it at 4
  letters: the model reads each message as `<kind>: <text>`, and that whole
  line counts toward a node's 512 bytes. A longer word changes which messages
  need a compaction. When you port a test, change only this word.
- Port the memory algorithm (the tree, the views, the merge order, the
  retries, the cache marks), do not reinvent it. Its invariant tests and its
  golden test move with it. They show that the port did not change what the
  algorithm does.
