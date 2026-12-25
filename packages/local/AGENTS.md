`packages/local/` (`@everchat/local`): the rest, the local build.
The root `AGENTS.md` holds the rules for every file.

## Files and entries

- `packages/local/` (`@everchat/local`): the rest, the local build. Its
  modules, flat, are in `packages/local/src/`: the terminal, pipe mode, the
  shell and the file functions, the inspector, the command
  `everchat serve` (`packages/local/src/serve.ts`, over the stack of a
  host's chat of `@everchat/stack`: "The command `everchat serve`"),
  the reading of the address and the key from the environment and a file,
  the worker thread's program (`packages/local/src/worker.ts`, see "Code
  mode is the only primary tool" in `packages/core/AGENTS.md`), and the
  entry of the program. The hosted entry, the host on MariaDB, is
  `@everchat/host`'s (`packages/host/AGENTS.md`): no file of `local`
  reaches the store on MariaDB or the hosted entry (`tools/graph.ts`,
  local's row), and no package that `local` depends on depends on
  `mariadb`. Its
  entries: `./limitfile`,
  `./localfunctions`, `./shell`, `./testing` (`packages/local/tests/help.ts`),
  and the one for that reading.
- `packages/local/tests/`: tests of the whole program, or of many modules
  at once, or that need a second process. `packages/local/tests/help.ts`
  holds what the tests share, and exports again the helpers of
  `packages/sqlite/tests/help.ts`. `packages/local/tests/screen.ts` is a
  terminal in memory, `packages/local/tests/pty.ts` runs a process in a real
  pseudo-terminal, and `packages/local/tests/vendor.ts` is a fake vendor for
  a whole process (see "The terminal and pipe mode").
- `packages/local/src/main.ts`: the program's entry. `just run` starts it
  from its source, and `just build` makes the executable `everchat`.
  `just test-build` builds it and runs the tests of the whole program on
  it.
- `packages/local/src/inspector.html`: the inspector's page (see "The
  inspector"). It is the one file of the packages that a browser runs.

## What the factory needs

So the local build must (see `docs/factory.md`):

- Work fully as an interactive terminal program in a PTY, as one process. No
  separate server to start, and no browser sign-in.
- Have hooks, like the hooks in `claude` and `codex`. We have not built them
  yet. A hosted chat has none.

## The terminal and pipe mode

- It draws on the terminal's main screen, not on the alternate one.
- A row that a component gives must not be wider than the screen: `pi-tui`
  fails on such a row. `Wrapped` and `Row` in `packages/local/src/paint.ts`
  keep to that.

A turn loop that stopped for a fault of the store (`Turns.stopped`,
`packages/core/AGENTS.md`) takes no message more in that launch, and the next
launch goes on with the turn. The terminal says so in a line of its own, and
gives a message that was refused back to the input. Pipe mode writes what
the log has, reads no line more, and ends with the reason and the exit code
1. `everchat serve` loads the chat again by itself, as every host.

What holds for both:

- No control character of a text reaches the terminal or the standard output
  (`clean` in `packages/local/src/paint.ts`). Use it for every text that you
  show.

The terminal's answers to approvals (`packages/local/src/terminal.ts`;
pipe mode has no commands, and none of this):

- `/approvals` lists the calls that wait: for each its number, the
  function, its arguments on one line (cut at 100 characters, with their
  length) and when it expires; with none, one line says so.
  `/approvals <n>` shows one whole: every character of its arguments, on
  as many rows as they need.
- `/approve <n> [text]` and `/deny <n> [text]` answer it, the rest of the
  line being the answer's text, as `the person in the terminal` (`WHO`).
  The number is a whole number of 1 or more, in digits; another, or none,
  gives the command's usage and asks nothing. The answer's line says what
  became of it (`Approvals.answer`): a yes, a no, no such approval, answered
  already (with that answer), expired. Each is a line of the terminal's
  own, not a message.
- At each turn's end, when calls wait, one dim line: `1 approval waits:
  /approvals`, `<k> approvals wait: /approvals`.
- The terminal calls the service `Approvals` only (no store member of its
  own), and the commands run in their own fiber: all of it works while a
  turn runs, as with none.
- Every text of an approval that the terminal shows (`fn`, the arguments
  cut and whole, `who`, an answer's text) was written by a model or a
  server, and the person decides on it. Each code point in it that draws
  as nothing, or that can move the cursor, change the order on the screen
  or hide a part, is shown as an escape (`visible`, before `clean`): those
  of the General_Category `Cc` (C0, DEL, C1), `Cf` (the bidi controls, the
  zero-width ones, U+FEFF, the soft hyphen, the tags), `Cs` (a surrogate
  with no pair), `Co`, `Cn`, `Zl` and `Zp` (U+2028, U+2029), and each one
  with the property `Default_Ignorable_Code_Point` (the variation
  selectors, the fillers such as U+3164, U+034F), matched by code point.
  The escape: below U+0100 `\x1b`, else `\u{202e}` (small letters, no
  leading zero). So the person sees exactly what they approve, and no text
  can move the cursor or hide a part. Shown as they are: the spaces of
  `Zs`, a mark that joins a letter, and the letters of a script written
  from right to left (their order on the screen is the terminal's); an
  emoji that needs U+FE0F or U+200D is shown in parts, with the escapes
  between. No other text of the terminal is changed by this. The rule is
  the core's, in one place: `visible` in `packages/core/src/functions.ts`,
  which the terminal imports. The notes that the log keeps of an approval
  (a call that waits, a no, an expiry, the first line of a run's end) have
  the arguments with the same escapes, from the core (`shownInput`: the
  cut first, then `visible`), for every reader; the approval's row keeps
  its `input` exact.

The terminal's command for the wake-ups (`/wakeups`; docs/wakeups.md,
section 9; pipe mode has none):

- Four forms, through the wake-ups' service (`Wakeups`,
  `@everchat/wakeups/commands`) only: `/wakeups` lists the rows,
  `/wakeups stop <id>` stops one, `/wakeups off` and `/wakeups on` turn
  the chat's wake-ups off and on. A stop, off and on are each a note in the
  log, with its write in the note's transaction; the note is the answer,
  shown as each message of the log is. One that finds the state already so
  writes nothing and says one line: `No wake-up 9.`, `Wake-up 3 is not
  active.`, `The wake-ups are off already.`, `The wake-ups are on
  already.`
- `/wakeups`: a first line when the chat's wake-ups are off (`WAKEUPS_OFF`),
  then a line for each row, the active ones first (`wakeLine`): its id, its
  text on one line (cut at 100 characters as an approval's arguments are,
  then `visible`), `when`, the zone, `next` and `last` on the row's wall
  clock (or `none`), the missed count when it is not 0, and `active` or
  `stopped (<why>)`; each text of the row goes through `visible`. With no
  row, one line: `This chat has no wake-up.`
- `/wakeups` with another argument (`stop` with no whole number of 1 or
  more, `stop 3 4`, `later`) says the line of the four forms
  (`WAKEUPS_USAGE`) and calls nothing. A fault of the service is the line
  of each command's fault.
- The terminal reads the service with `Effect.serviceOption` at its build:
  `Terminal.layer` does not need it. With none (the config file turns the
  wake-ups off), each form says one line, `NO_WAKEUPS`: "The config file
  turns the wake-ups off: this launch has none to list or stop."

How to test them:

- `packages/local/tests/pipe.test.ts` runs the whole program in pipe mode, as a
  process with pipes, against a fake vendor on this machine
  (`packages/local/tests/vendor.ts`). Use it first for anything that does not
  need the screen or the keys: a turn, a program, a restart, a signal, the
  arguments, the exit code.
- `packages/local/tests/screen.ts` is a terminal in memory (xterm.js with no
  window). A test gives it to the terminal's layer, types with `type`, and
  reads the rows that a person would see. Use it for what the screen shows and
  what a key does (`packages/local/tests/terminal.test.ts`).
- `packages/local/tests/pty.ts` runs the whole program as a process in a real
  pseudo-terminal (`packages/local/tests/main.test.ts`). Use it for what only a
  real terminal shows: the launch of the screen, the signals, a closed window.
- `just test-build` runs the whole-program files on the executable
  (`EVERCHAT_BIN=<file>` names the program to start).

## The config file

- The place: `config.json` in the home (`EVERCHAT_HOME`, default
  `~/.everchat`). The person writes it by hand, and the program only reads
  it. `packages/local/src/config.ts` reads and decodes it with `Schema`, and
  `packages/local/src/config.test.ts` tests it.
- Only the command `everchat` (the terminal and pipe mode) reads it, one
  time, at its start, before the database is opened. `everchat inspect` and
  `everchat serve` do not. No file, and the file `{}`, set nothing.
  A `config.json` that is a link whose target does not exist is a fault
  that names the file ("a link to no file"), not the defaults.
- The form: one JSON object, every field optional.
  - `model`, `effort`, `compactor`: texts, each as its flag. A flag of the
    launch wins over the file, and the file over the fixed defaults.
  - `limit`: the output limit in characters, a whole number from 2,000 to
    1,000,000.
  - `servers`: the connectors, at most 16 MCP servers by name. A name is an identifier
    (`^[A-Za-z_$][A-Za-z0-9_$]*$`), the namespace of the server's
    functions. A server is `{ command, args?, env?, cwd? }` (a program on
    stdio) or `{ url, headers? }` (HTTP, an `http:` or `https:` address):
    one of the two; an empty `command` is a fault at its path. Each may
    have `approval` (`"auto"`, `"ask"` or `"deny"`, for each of its tools) and `tools` (a tool's name to one of
    the three, which wins for that tool); with none, a tool is `"auto"`.
    A launch loads them ("The connectors").
  - `name`: the agent's name in the system prompt, in place of "EverChat"
    (the form: `nameFault` of `packages/core/src/prompt.ts`, and
    `packages/core/AGENTS.md`). It changes no other text of the program:
    not the terminal, not an error's sentence, not `--help`. A name is
    given in composed form: "Zoë" with its one character `ë` is taken, and
    "Zoe" followed by the combining mark U+0308 is refused.
  - `rules`: the path of a file of the person's own instructions, 1 to 4,096
    characters. A relative path is resolved against the work directory, not
    the home. `~` is not expanded: a `rules` of `~/x.md` is the path
    `<work directory>/~/x.md`. `rulesOf` of `config.ts` reads the file one time, right after
    the config, at most 32,768 bytes (`RULES_MAX` of
    `@everchat/core/head`) of UTF-8; a blank file
    gives no rules. Its text joins the system prompt of every request (the
    turns, the compactions and the subagents), under its own heading at the
    end. A file that is missing, not a file, unreadable, over the cap or not
    UTF-8 is a fault of the start that names the field `rules`, never a
    part of the content.
  - The name and the rules make the launch's one head: a change of either
    applies at the next launch. Neither takes `${NAME}`.
  - `wakeups`: the wake-ups' section (`docs/wakeups.md`, section 9), an
    object with two optional fields. `on`, a boolean: the wake-ups are on
    unless the file says `on: false`, which is how the factory turns them
    off. `zone`, a text: the IANA name of the person's zone for the
    wake-ups. The settings hold `wakeups: { on, zone }`, with `zone` the
    named zone that the check gives (`america/new_york` is
    `America/New_York`), or null; with no section, `{ on: true, zone: null }`.
    The zone is checked by `zone` of `@everchat/wakeups/time`, the one check
    that the function `wake` runs, so the file takes no zone that `wake`
    would refuse: bounds first (over `ZONE_MAX`, 100, the fault gives the
    length and no part of it), then the IANA form and the engine's zones.
    `on: false` does not skip the check. A bad zone is a fault of the start
    at `wakeups.zone`, with the check's own text, which shows the zone
    between double quotes with the core's `visible` escapes, on one line. A
    zone is no secret and takes no `${NAME}`. The zone of a wake-up is the
    function's argument, else this field, else the machine's; the machine's
    is not read here. An unknown field of the section is refused, and a
    build older than the section refuses a file that has it.
  - A field that is not in this list is refused, at any depth.
- The faults: a file that cannot be read, a link to no file, that is not
  JSON or not one object, a field of a wrong type or out of its bounds, a
  `wakeups.zone` that the wake-ups' check refuses, an unknown field, an unset variable or the gateway's key, a rules file that cannot be used. Each fault stops the start: the program writes it as one
  line on the standard error, with the file's path and the field's path,
  and ends with the code 1, before the screen is up and before the database
  is opened.
- Secrets: a secret goes into the file only as `${NAME}`, a variable of the
  environment. It is replaced at the start in each text of a server's
  `args`, `env`, `url` and `headers`, and nowhere else; a variable that is
  not set refuses the start. No other form: no default, no escape. Never
  put a secret in the file itself. No fault, message or test output holds a
  value of the file or a replaced one: a fault names the field and the
  variable only. Keep that rule when you add a field. The one exception is
  `wakeups.zone`, which is no secret: its fault shows the zone, escaped.
- The gateway's key is no variable of the file: `${EVERCHAT_GATEWAY_KEY}`
  (`KEY_VARIABLE` of `gateway.ts`) in any of the four places is a fault,
  set or not, that names the field and the variable, and it is never
  replaced, since nothing that EverChat starts gets the key of the
  author's inference gateway.

## The connectors

- What a launch starts: each launch of `everchat` (the terminal and pipe
  mode) loads the servers of `config.json` one time, in `layer` of
  `packages/local/src/main.ts`, after the store and the diagnostics and
  before the layers that take the chat's list of functions.
  `packages/local/src/connectors.ts` makes each server's transport: a
  program on stdio is started as a child, with its `command`, `args` and
  `cwd` (the work directory when none); an HTTP address is reached with its
  `url` and `headers`, through the client's own transport
  (`httpTransport` of `@everchat/mcp/http`; `packages/mcp/AGENTS.md`, "The
  connection over HTTP"). `everchat inspect` and `everchat serve` start none.
  The SDK starts each program on stdio two times for a load (its version
  probe runs on a sibling process), so a server with effects at its start
  has them twice. A program on stdio shares EverChat's session and
  terminal: it is the person's own program, with the person's rights, and
  it can write to the terminal and read its keys.
- The list: the built-ins first (`DECLARATIONS`), then the servers'
  functions, `<server>.<tool>`, sorted by name. The member after the dot is
  the tool's name made an identifier (`toCodemodeIdentifier` of
  `packages/mcp/src/client.ts`), so it is not always the name as the server
  wrote it; a call still sends the server its own name. The head is made
  one time from that list, so it changes only at the next launch. With no server,
  the head keeps its bytes, and a start loads no module of the client
  (`@everchat/mcp`, the SDK): `main.ts` imports them only when the file
  names a server. The executable still holds them.
- A server that does not answer within the load's limit (10 s), or that
  fails, gives no function, and the chat loads without it. Nothing is
  written to the terminal for it: each refusal is a warning in the log
  (the table `everchat_log`, the source `mcp`),
  and names the server and the tool by their names only.
- When it ends: the connections and the children live in the launch's
  scope, and end with it, at a quit, at a signal, at a failure, and when
  the input of pipe mode ends. The client closes a program's input, then
  sends SIGTERM, then SIGKILL; that close signals only the one process
  that it started, and its last steps run on timers that an exit drops.
- The run tag: each program on stdio carries the launch's run tag in its
  environment (`EVERCHAT_RUN`, `TAG` of `shell.ts`), as a command of the
  shell does, and so does each process that it starts. The load has an end
  of its own (`swept` of `connectors.ts`), registered before the load, so
  it runs after the client has closed the connections: one synchronous
  `sweep` of the tag, which waits for no timer of the SDK and kills what
  is left: a server that did not end, and each process that a server
  started. The shell's layer is built before the load, so its own sweep
  of the tag, at its end, also comes after the client's close.
- A server refused at the load is closed at once by the SDK. One that hears
  neither the end of its input nor SIGTERM lives until the SDK's last step
  or the sweep at the launch's end, whichever comes first.
- A launch that was killed: the next launch's sweep of the ended run tags
  (the shell's layer) stops its servers and their helpers too.
- A sweep (`sweep` of `shell.ts`, for the shell's end, the connectors' end
  and the start's sweep of what a crash left) lists the processes with the
  tag, kills them, and lists again, with no wait, until a list holds none
  that it has not killed, and at most 8 times (`SCANS`): a process born
  while it runs, of a parent that it then kills, is in the next list.
- The limits, as the shell's: a process that takes the variable out of its
  environment is not found, and a program that starts new processes faster
  than 8 lists find them leaves the last ones. Both are left for the next
  launch's sweep of the ended run tags.
- The child's environment: the SDK's short list of variables (`HOME`,
  `LOGNAME`, `PATH`, `SHELL`, `TERM`, `USER`), the server's `env` over it,
  and the run tag over both: a config's `env` can neither replace the tag
  nor take it away. Never the whole environment of EverChat. Its standard
  error is dropped: a line there would break the screen.
- The settings of a tool (`approval`, `tools`): `deny` leaves the tool out
  of the list; `ask` leaves it out too, until approval is built; with none,
  `auto`: the tool is in the list, and a program calls it with no
  question.
- An HTTP server that fails, or that repeats a header: the program and the
  log get the status and EverChat's own words, never the text of the HTTP
  error. And each value that a header takes from a variable is a secret,
  whatever its length, with its parts, whatever the header (`Bearer <key>`: the
  key too; a part of fewer than 8 characters only of a cookie and of an
  authorization). It is taken out of each result, error and definition, and one
  that holds it where that cannot be done, or that holds a secret of fewer than 8
  characters, is refused (`packages/mcp/AGENTS.md`, "The secrets"). So write a key as
  `${NAME}` in `headers`, and write what is no secret as itself. A value in the
  file's own text is a secret too in a `cookie`, and in a header with `key`,
  `token`, `secret`, `auth`, `password`, `passwd`, `passphrase` or `cred` in its
  name (any letter case); in another header, and in the `url`, a key is not looked for. EverChat reads at most 128 MiB
  of one answer (`LOCAL_ANSWERS`).
- A function whose name, `<server>.<tool>`, has more than 64 characters is
  refused, with a warning in the log that gives the name.
- A large result: more than 64 MiB (`HARD`) is refused with its size. More
  than 1,048,576 characters (`MAX`) is shortened: the program gets the
  head, a line that names `result(<call>, from, to)`, and the tail; the
  call's row keeps the whole, and `result(id, from, to)` gives a part of it.
- The example: `tools/mcpexample.ts`, a server with `add` and `send`, run
  by `just mcp-example` (stdio) or `just mcp-example --port 4682` (HTTP on
  127.0.0.1). Its head comment has the lines of `config.json` that name it;
  a program of the chat then calls `example.add({ a: 2, b: 3 })` and gets
  `{ sum: 5 }`.
- The tests: `packages/local/src/connectors.test.ts` (the transports) and
  `packages/local/tests/connectors.test.ts` (a launch: the list, a call, a
  server that never answers, no client with no server, no child left: of
  a server that starts a helper, and of one that hears neither the end of
  its input nor SIGTERM, at the end, at a signal, and during the load).

## Approvals at a launch

- Each launch of `everchat` (the terminal and pipe mode) builds the
  approvals in `layer` of `packages/local/src/main.ts`: `Approvals.source`
  below the turn loop, `Approvals.layer` over it
  (`packages/core/src/approval.ts`; `packages/core/AGENTS.md`, "Approval").
  `everchat serve` and `everchat inspect` do not.
- At its start, after the turn loop's own restart: a run of an approved
  call that the last launch left at work is `cut` (it may or may not have
  finished, and it never runs again); each approval past its 7 days
  expires, with a note in the chat; each yes whose run had not started
  runs, one time; each no or expiry that the chat was not told of gets its
  note; and a run that ended and was not told starts its turn.
- The launch's end cuts a run at work: its row says so, and the next
  launch tells the chat.
- A gated function comes from a server whose config sets `approval: "ask"`
  ("The config file"). The person answers in the terminal ("The terminal
  and pipe mode": `/approvals`, `/approve`, `/deny`).

## The wake-ups at a launch

- The config file's `wakeups` ("The config file") gives `layer` of
  `packages/local/src/main.ts` its option (`WakeupsOption`, from
  `wakeupsOf`), in each branch of the test of the terminal. Three states:
  - none (the config's `on: false`): no function, no source, no firer and
    no service of the wake-ups; the launch is as it was before them, and
    the head is today's (the hash `TODAY` of
    `packages/local/tests/connectors.test.ts`);
  - `"functions"` (pipe mode, on): the three functions only;
  - `"all"` (the terminal, on): the functions, the source, the firer and
    the service of `/wakeups`.
- What each stack has (`docs/wakeups.md`, section 10): the terminal has
  `wake`, `wakes` and `unwake`, the wake-ups' source after the approvals',
  the firer and `/wakeups`; pipe mode has the three functions only (its end
  waits for the loop's idle, so a source there would chain a wake turn into
  it: a wake-up made there, or one that comes due, fires at the next start
  of the terminal); `everchat serve` and `everchat inspect` get nothing.
- The one list of the chat's functions, for the head of the turns, the
  compactor's head and the sandbox: the built-ins, then `wake`, `wakes`
  and `unwake`, then the functions from outside, with the entries in that
  same order in `functionsLayer`'s `more`. The entries
  (`@everchat/wakeups/functions`, `entries(store, { zone })`, with the
  config's zone) need the store's service: they are made in the
  `Layer.unwrap` step where the store is up, with no server too. The load
  of the servers gets the built-ins and the three as `beside`, so a server
  named `wake` (or `wakes`, `unwake`) is refused with the client's
  diagnostic, and the launch goes on.
- The sources, below the turn loop, in the terminal:
  `Source.inOrder(Approvals.source, source)`: an approval's result that
  waits starts its turn before a wake-up's fire. Above it, beside
  `Approvals.layer`: the firer's layer (`@everchat/wakeups/firer`), whose
  fiber ends with the launch's scope, before the store closes, and
  `Wakeups.layer` (`@everchat/wakeups/commands`), which the terminal reads
  at its build. Pipe mode keeps `Approvals.source` alone.
- The head changes on purpose with the default (on): its hash is `WAKING`
  in `packages/local/tests/connectors.test.ts`.

## The inspector

- The page (`packages/local/src/inspector.html`): one file with its style and
  its script, no framework and no build step.

The rules that it keeps:

- It only reads. Do not add a route that changes the chat: to send a
  message from a browser is a third interface, and that needs its own
  design.
- The chat is private, and a port is not. The server listens on
  127.0.0.1 only, and every path starts with a token that is new at each
  start. Keep both.
- The page puts every text of the chat on the page as text, never as HTML
  (`h` in the page's script makes each element).

How to test it:

- `packages/local/src/inspect.test.ts` asks the read module about a chat that a
  fake wire made (`withChat` in `packages/local/tests/help.ts`).
- `packages/local/src/inspector.test.ts` asks the server: who may read, and
  what each route answers.
- `packages/local/tests/page.test.ts` runs the page's script in a browser with
  no window (the library `happy-dom`) against the real server, and reads what a
  person would see. That browser has no layout. After a change to how the page
  looks, look at it in a real browser: `just sample <home>` makes a chat to
  look at, with no model.
- `packages/local/tests/inspect.test.ts` runs `everchat inspect` as a process,
  next to a launch of the chat. `just test-build` runs it on the executable
  too.

## The command `everchat serve`

- It is the host on this machine (`@everchat/server`), for the reference
  client's page (`packages/server/src/client.html`), for development only:
  the backend of the page, not a hosted deployment. `docs/host.md`, section
  7, is its design.
- Its port is 4681 (`--port <n>`; 0 for any free port). It listens on
  127.0.0.1 only and takes only `127.0.0.1:<port>` as the `Host`. It
  refuses the port 80, where a browser gives no port in `Host`. It
  prints one line on the standard output, the page's address with a start
  value that is new at each start, and its own diagnostics go to the
  standard error.
- Its file is `serve.db` in the home, next to `everchat.db`, with one
  local tenant. Its secret is new at each start and held in memory only, so
  a token of an earlier start opens nothing.
- The page's list of chats is the browser's, kept in its `localStorage` for
  the address's origin (`client.html`, `loadChats`): a start on a port that
  this browser has not used (`--port 0` too, which takes a new one at each
  start) shows an empty list; a port that it used before shows that origin's
  list, and the chats stay in the home's database.
- Run one `everchat serve` for a home: the command does not lock its file.
  A second one on another port gets `409 chat_elsewhere` for a chat that the
  first has loaded, and its clients get no live event of that chat.
- `packages/local/src/main.ts` loads it by a dynamic import, as the
  inspector: a launch of the chat or of the inspector loads no module of the
  host. `packages/local/tests/serve.test.ts` runs it as a process, and
  `just test-build` runs it on the executable too.
- Its stack is the stack's package's (`hostedStack` of
  `@everchat/stack`, which the hosted entry shares), with the
  terminal's wire over the inference gateway (`./gateway.ts`) and the
  terminal's worker (`./worker.ts`, which the executable needs next to
  main.ts). `packages/local/src/stacks.test.ts` runs the terminal's stack
  and that one side by side, over the fake vendor: the same log and events
  for the same answers, and each stack's one list of functions.

## Effect in the local build

- The arguments are read with `effect/cli`, and the standard input, the
  standard output, the file system and the paths in
  `packages/local/src/main.ts` and `packages/local/src/pipe.ts` are Effect's
  services (`Stdio`, `FileSystem`, `Path`), from `@effect/platform-bun`. Import
  one module of that package (`@effect/platform-bun/BunServices`), not its
  index: the index loads all of it, and each start pays for that.
