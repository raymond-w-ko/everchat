# What EverChat is

This page is for an agent that is new to this repository. It says what
EverChat is, how it works, and what exists today. The rules for a change are
in [AGENTS.md](../AGENTS.md), and the exact words in
[GLOSSARY.md](../GLOSSARY.md).

## In short

EverChat is an AI agent with one chat that never ends. **The chat itself is
the memory.** There is no "new chat" button, and EverChat never deletes anything
from the log. (In a hosted deployment, an administrator can delete a whole
chat or tenant.)

- A cheap model, the compactor, turns each long message into one line, and
  merges the lines in pairs into a tree.
- Each request shows the model the whole chat: recent messages in detail, old
  ones as a few broad lines.
- When the model needs detail, it zooms: it opens a line into the two lines
  below it, down to the original message.

EverChat is a hard fork of [UniiChat](https://github.com/VictorTaelin/uniichat),
written again in TypeScript with [Bun](https://bun.sh) and
[Effect](https://effect.website). It is not released.

## The memory

```mermaid
flowchart TB
  root["one line for messages 0 to 3"]
  a["one line for 0 and 1"]
  b["one line for 2 and 3"]
  m0["message 0"]
  m1["message 1"]
  m2["message 2"]
  m3["message 3"]
  root -->|zoom| a
  root -->|zoom| b
  a -->|zoom| m0
  a -->|zoom| m1
  b -->|zoom| m2
  b -->|zoom| m3
```

- A line, called a node, has at most 512 bytes. It is written once and never
  changes.
- A view is the list of lines that a request shows. It covers the whole chat.
  Past 128,000 bytes, its oldest lines merge until it is half as large.
- Between two such merges, a view changes only at its end. So the start of
  each request stays the same, and the vendor's prompt cache keeps working.

The code is `packages/core/src/memory.ts`.
[memory.html](memory.html) explains it with pictures.

## A turn

A turn is one loop of the model: from a message, through steps and programs,
until a step that runs no program.

```mermaid
sequenceDiagram
  participant P as Person
  participant E as EverChat
  participant D as Database
  participant M as Model
  participant S as Sandbox
  P->>E: message
  E->>D: write the message
  loop until a step runs no program
    E->>M: head, view, and the turn so far
    M-->>E: text, or a program to run
    E->>D: write the step
    opt the model wrote a program
      E->>S: run the program
      S->>E: call functions such as zoom or shell
      E-->>S: results
      S-->>E: result of the program
      E->>D: write the result
    end
  end
  E-->>P: reply
```

- **Code mode is the model's only tool.** The model writes a program, and a
  sandbox runs it. The program has no files and no network of its own. It
  reaches the world only through EverChat's functions.
- **Each step is in the database before the next one starts.** After a crash,
  a cut turn goes on at the next launch.

The code is `packages/core/src/turn.ts`.

## Two ways to run it

| | Local | Hosted |
| --- | --- | --- |
| For | one person, on their own machine | many tenants, behind a company's own backend |
| Interface | a terminal; `everchat serve` adds a web page for development | HTTP and WebSocket |
| Database | SQLite, one file | MariaDB 10.11 or 11.8 |
| Functions | shell, files, MCP servers, reminders, the memory | the memory, the date, and those of the company's own service, over MCP |
| Entry | `packages/local/src/main.ts` | `packages/host/src/main.ts` |

```mermaid
flowchart LR
  subgraph local [Local]
    terminal[Terminal] --> lp[EverChat process]
    lp --> sqlite[(SQLite file)]
  end
  subgraph hosted [Hosted]
    browser[Browser] -->|HTTP or WebSocket, with a token| hp[EverChat host]
    backend[Company's backend] -->|gives a token| browser
    backend -->|makes chats, reads token use| hp
    hp --> maria[(MariaDB)]
    next[Next host in a deploy] -.->|waits for the lease| maria
  end
  lp --> gateway[Inference gateway]
  hp --> gateway
  hp -->|calls functions, over MCP| provider[Company's provider]
  gateway --> model[Model]
```

One hosted process at a time may write. It holds a lease, one row in the
database, and each write checks it first. In a rolling deploy, the next
process waits for the lease and then takes over. While it waits, it answers
a load balancer's health check and nothing else. The same row names the
stage of the database, and a host of another stage refuses to start on it.

## The packages

An arrow means "imports". Every package also imports `core`, which imports
only `effect`.

```mermaid
flowchart TD
  local --> server
  local --> stack
  local --> openai
  local --> sqlite
  local --> codemode
  local --> mcp
  local --> wakeups
  host --> server
  host --> stack
  host --> openai
  host --> mariadb
  host --> mcp
  host --> aws
  aws --> mariadb
  mariadb --> sqlite
  stack --> codemode
```

| Package | What it holds |
| --- | --- |
| `core` | the memory, the turn loop, requests, the rules |
| `openai` | the code for OpenAI's API |
| `sqlite`, `mariadb` | the two stores |
| `aws` | the store's login from AWS Secrets Manager, when a deployment asks for it |
| `codemode` | the sandbox for the model's programs |
| `mcp` | the client of functions from outside |
| `wakeups` | reminders and routines |
| `server` | many chats over HTTP and WebSocket |
| `stack` | what a served chat is made of |
| `local`, `host` | the two programs |

Each package has its own `AGENTS.md`. `just check` fails on an import that
breaks these borders.

## What works today

- **Works:** the memory, turns, code mode, the terminal, reminders, approval
  of a call in the terminal, the web page for development, and the hosted
  process on MariaDB with its lease, where a backend makes chats and reads
  their token use over HTTP. The hosted process has a container image, a health
  check, and a password that can change while it runs. Its chats can call
  functions of the company's own, whose answers are the same for everyone,
  such as a search in help texts (`tools/providerexample.ts` is an example);
  [deploy.md](deploy.md) is the guide to deploy it.
- **Not built yet:**
  - in a hosted deployment: a proof of the person, which functions that read
    or change a person's own things wait for, and approval of a call;
  - subagents, hooks, images, Anthropic's API, and the Cloudflare build.
- **Not done yet:** a first real deployment. The image and the guide were tried
  on a MariaDB in Docker only.

## Where to read next

1. [AGENTS.md](../AGENTS.md): the rules, the layout, and the checks. Read it
   before you change anything.
2. [GLOSSARY.md](../GLOSSARY.md): one name for each thing.
3. [design.md](design.md): the decisions, with their reasons.
4. [host.md](host.md): the hosted interface.
5. [deploy.md](deploy.md): how an administrator deploys the hosted process.
6. [schema.html](schema.html): the database.

To check a change, run `just full` (about a minute). The tests send nothing to
a real model. A run with a real model needs the owner's yes first.
