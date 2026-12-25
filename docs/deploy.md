# Deploy the hosted EverChat

This page is for the administrator who runs EverChat for many tenants: one
process, the host (`packages/host/src/main.ts`), on a MariaDB database, behind
a load balancer, next to a backend of your own. It holds the steps in their
order, and then what to do later: a new release, a new password, a copy of the
database, a deletion.

The examples have two stages, `acme_dev` and `acme_qa`. Each stage has a schema,
a user, a secret and a host of its own.

1. [What you need](#1-what-you-need)
2. [The schema](#2-the-schema)
3. [The seed, the user and its rights](#3-the-seed-the-user-and-its-rights)
4. [The config and the environment](#4-the-config-and-the-environment)
5. [Run the host](#5-run-the-host)
6. [The health, and a rolling deploy](#6-the-health-and-a-rolling-deploy)
7. [On Amazon ECS](#7-on-amazon-ecs)
8. [What the backend does](#8-what-the-backend-does)
9. [Functions of your own](#9-functions-of-your-own)
10. [Later](#10-later)

## 1. What you need

- **MariaDB 10.11 or 11.8**, reached over TCP with TLS, or by a socket on the
  same machine.
  - Its certificate names the host by which you reach it. The host checks the
    name and the authority, and no setting turns that off.
  - With the binary log on, `binlog_format` is `ROW` or `MIXED`. The host
    refuses `STATEMENT` at its start.
  - The server does not run with `--sysdate-is-now`: the lease needs the time
    of now, and the host cannot see this option.
  - The host connects to the server that takes the writes, not to a replica.
- **An address for the models.** The host sends each request to a model in the
  form of OpenAI's Responses API: `POST <address>/v1/responses`, answered as a
  stream, with a key as the bearer token. The address must serve each model that
  your backend names for a chat, and `gpt-6-luna`, which writes the summaries.
- **A backend**: your service that knows the persons. It makes the chats, and
  gives each browser an access token ([section 8](#8-what-the-backend-does)).
- **A client**: the host serves no web page. [host.md](host.md), section 3, is
  the interface for one.
- A clone of this repository, for the schema's files and the container image.

One host at a time serves a schema. It holds the lease, a row of the database.
A second host on the same schema waits, and takes over when the first one
ends. So a second host is for a deploy, and never for more load. A host that
waits says on its health route that it is healthy, and answers all else with
`503`: do not leave one behind the load balancer as a standby, where it would get
a share of the requests ([section 6](#6-the-health-and-a-rolling-deploy)).

## 2. The schema

The host never makes or changes a table. You apply the files of
`schema/mariadb/everchat/`, one for each table. At each start the host compares
the tables with its own files, and ends with the differences if there are any.

Give the tables a schema of their own. They all start with `everchat_`, so they
can be in a schema that holds other tables, and `skeema` leaves those alone. But
`skeema push` also sets the default collation of the schema, to
`utf8mb4_nopad_bin`. The tables that are there keep theirs, but each table that
someone makes later in that schema with no collation of its own then compares
texts by their bytes: `A` is not `a`.

Every command of this page runs in a shell such as bash, in the root of the clone.

**With [skeema](https://www.skeema.io/)**, which also changes them at a later
release (tried with 1.13.2 and 1.14.2):

```sh
export EVERCHAT_DB_HOST=db.acme.test EVERCHAT_DB_PORT=3306 EVERCHAT_DB_USER=admin
export EVERCHAT_DB_SCHEMA=acme_dev EVERCHAT_SKEEMA_TMP=_skeema_tmp
(cd schema/mariadb && skeema diff --password --ssl-mode=required)   # shows what a push would do
(cd schema/mariadb && skeema push --password --ssl-mode=required)   # makes the schema, if it is not there, and the tables
```

`--password` asks for the administrator's password, on a terminal only. Where
there is none, as in a pipeline, leave it out and give the password in the
variable `MYSQL_PWD`. `--ssl-mode=required` encrypts the connection, and does not
check the server's certificate; `skeema` has no mode that does. So run it over a
network that you trust.

**By hand**, for a new schema only. The order matters: each table is there
before one that refers to it.

```sh
mariadb -e "create database acme_dev default character set utf8mb4 collate utf8mb4_nopad_bin"
for table in tenant pick kind chat launch head turn turn_item call msg image \
  msg_image node view usage log event approval wake lease; do
  cat "schema/mariadb/everchat/everchat_$table.sql"
done | mariadb acme_dev
```

Here and below, `mariadb` is the server's own client, as an administrator. Give it
your `--host` and `--user`; `--password` with no value, which asks for it, or
`MYSQL_PWD`; and over TCP `--ssl-verify-server-cert --ssl-ca=ca.pem`, which
encrypts the connection and checks the server's certificate.

## 3. The seed, the user and its rights

Run these once, after the tables and in this order. The seed and the grants can
run again: they change nothing that is there.

**The seed** writes the kinds of message and the one row of the lease. The name
of the stage is in a variable, with no default:

```sh
mariadb --init-command="set @everchat_stage = 'acme_dev'" acme_dev < schema/mariadb-admin/seed.sql
```

**The user.** The host has one, and its connections are made with TLS. A secret
in a command's arguments is there for each user of the machine to see, and stays
in the shell's history. So the statement, with a new password, goes into a file
that only you can read, and from there to the client:

```sh
(
  set -euC; umask 077
  password=$(openssl rand -hex 24)
  [ ${#password} -eq 48 ] || { echo "openssl gave no password: nothing is done" >&2; exit 1; }
  printf "create user 'everchat'@'%%' identified by '%s' require ssl;\n" "$password" > user.sql
  mariadb < user.sql
)
```

Run it as one command, with its parentheses. It stops at the first step that
fails, so no user is made with an empty password. It also stops when there is a
file `user.sql` already: then nothing is written and nothing is run. When only the
client failed, run `mariadb < user.sql` again.

Leave `require ssl` out when the host connects by a socket. The host needs the
password too ([section 4](#4-the-config-and-the-environment)); delete `user.sql`
once it is there.

**The rights**, on each table by its name. The host can add to the log of a
chat, and it cannot change or delete it:

```sh
mariadb acme_dev < schema/mariadb-admin/grants.sql
```

`grants.sql` names the user `everchat` (`'everchat'@'%'`). For another name or
another host part, run a copy with yours in its place. Two stages on one server
need two users.

**Room for connections.** The user needs room for 3 × (`pool` + 1) connections:
in a rolling deploy two hosts are up, each with its pool and one connection for
the lease, and a host that ends needs as many again to stop its statements. With
`pool` 8 that is 27. Check the server's `max_connections`,
`max_user_connections`, and the user's own `max_user_connections`.

## 4. The config and the environment

The config is JSON. You write it, and the host only reads it. It holds no secret:

```json
{
  "store": {
    "server": {
      "host": "db.acme.test",
      "port": 3306,
      "tls": { "ca": "/etc/everchat/ca.pem" }
    },
    "schema": "acme_dev",
    "stage": "acme_dev",
    "pool": 8
  },
  "listen": { "host": "0.0.0.0", "port": 8080 },
  "origins": ["https://app.acme.test"],
  "instructions": "You help the people who use the Acme app. Answer in their language."
}
```

| Field | Meaning |
| --- | --- |
| `store.server` | `host`, `port` and `tls`, or `{ "socket": "/path" }`. `tls.ca` is the path of a PEM file with the authorities that may sign the server's certificate. With `"tls": {}`, the public authorities that Bun knows |
| `store.schema` | the schema's name |
| `store.stage` | the stage that this host serves. The database must name the same one |
| `store.pool` | the most connections of the store, 1 to 256. In our tests, 100 chats at work were as fast with 4 as with 16 |
| `store.lease` | optional, the lease's times in ms: `{ "time": 30000, "renew": 5000, "wait": 1000 }`, the values with none |
| `listen` | where the host listens. In a container, `0.0.0.0` |
| `origins` | the origins of the web pages that may use the host, at most 64 |
| `login` | optional: `{ "aws": { "secret": "<name or ARN>", "region": "<region>" } }` takes the user and the password from AWS Secrets Manager |
| `instructions` | optional: your own instructions for every chat, at most 32,768 bytes |
| `provider` | optional: `{ "name": "guide", "url": "https://tools.acme.test/mcp", "functions": ["search", "read"] }`, a service that gives every chat [functions of your own](#9-functions-of-your-own) |

A field that is not in this list is refused. `packages/host/AGENTS.md` and
`packages/mariadb/AGENTS.md` hold each rule.

Give the config in **one** of two ways: a file, whose path is the host's one
argument, or its text in the variable `EVERCHAT_HOST_CONFIG`. Both at once is a
fault.

The rest of the environment. The host reads each variable once at its start and
deletes it from its environment:

| Variable | Value |
| --- | --- |
| `EVERCHAT_MARIADB_USER`, `EVERCHAT_MARIADB_PASSWORD` | the store's user. Not needed with `login` |
| `EVERCHAT_HOST_SECRET` | the secret that signs the tokens, in hexadecimal digits, 32 bytes at least (`openssl rand -hex 32`). The backend has the same one |
| `EVERCHAT_GATEWAY_URL`, `EVERCHAT_GATEWAY_KEY` | the address for the models, and its key |
| `EVERCHAT_PROVIDER_KEY` | the key of the `provider`, 32 characters at least (`openssl rand -hex 32`; [section 9](#9-functions-of-your-own)). Not needed with none |

All but the user's name are secrets, the address for the models too: keep them
where your system keeps secrets. To try the host on one machine, write them with
an editor into a file `secrets.env`, one `NAME=value` on a line with no quotes,
after `touch secrets.env && chmod 600 secrets.env`. No such file goes into a commit.

With `login`, the secret is JSON with `username` and `password`, the form that
RDS writes. The process finds its credentials for AWS as every program with
AWS's SDK does; on ECS that is the task's role, not the execution role. It needs
`secretsmanager:GetSecretValue` on the secret, and `kms:Decrypt` if the secret
has a key of your own.

## 5. Run the host

Build the container image, then push it to a registry of yours:

```sh
just container-image acme/everchat-host:1
```

The image holds Bun, the host's sources, their packages and the schema's files,
and no config. The host is process 1 in it and runs as the user 1000. It writes
no file, so the file system may be read-only. The image has no file for `tls.ca`.
It comes from a volume, or from an image of your own on top, and the user 1000
must be able to read it (`chmod 644 ca.pem`: it holds no secret):

```dockerfile
FROM acme/everchat-host:1
COPY ca.pem /etc/everchat/ca.pem
```

To try it, with `ca.pem`, `config.json` and `secrets.env` in the directory:

```sh
docker run --rm --read-only --publish 8080:8080 \
  --volume "$PWD/ca.pem:/etc/everchat/ca.pem:ro" \
  --env EVERCHAT_HOST_CONFIG="$(cat config.json)" --env-file secrets.env \
  acme/everchat-host:1
```

With no container, the same host runs from a clone, with a `tls.ca` that is on
this machine:

```sh
bun install --frozen-lockfile
(set -a; . ./secrets.env; exec just host config.json)
```

**What it prints.** On the standard output, its address, once it serves. On the
standard error, one line with the reason when it cannot start, and its
diagnostics as `key=value` lines. No line holds a password, a token or a text of
a chat. What a chat's own work has to say is in the table `everchat_log`.

**Something must start it again.** The host ends itself, with code 1, when it can
no longer be sure that it is the only writer: it lost its lease, for example
because the database was away for longer than `lease.time`. It also ends with
code 1, and does not wait, when it cannot use the database at its start. So run
it under something that starts it again after every end, with a pause of some
seconds: an ECS service, a Deployment of Kubernetes, `docker run --restart
always`, or systemd with `Restart=always` and `RestartSec=5`. An end by `SIGTERM`
gives code 130, or 1 when it had to be cut short.

**Requests at one time.** Bun sends at most 256 HTTP requests of a process at one time: the
requests to the models, and the calls of [your own functions](#9-functions-of-your-own), 64
at most. The next one waits until one ends. For a host where more than about 200 chats wait
for a model at one time, set another number in its environment, such as
`BUN_CONFIG_MAX_HTTP_REQUESTS=1024`.

**When the database is away for a moment**, shorter than the lease's time, the
host stays up. A server that is down gives each request `503` with `retry-after`,
and clients try again. A server that is frozen, or a network that drops
everything, gives no answer at all: a request then hangs, up to about 35 seconds,
before its `503`.

**Each message that the host accepted gets its reply, with no new message**, once
the database is well:

- A turn that could not read or write goes on by itself: the host loads its chat
  again, at first after 1 second, then with longer pauses, 30 seconds at the most.
  It does so for as long as it takes.
- A turn that a deploy, a crash or a lost lease cut goes on in the next host: at
  its start, once it holds the lease, it loads each chat with such a turn, a few at
  a time. These chats take at most half of its places for loaded chats, so there
  is room for new messages; and chats that new messages keep busy do not hold them
  up.

A request to a model costs money, and one whose result could not be kept is sent
again: a turn's request, and one that compacts the chat's memory. So their count is
bounded. At each of these limits a line of the host says so:

| When | What the host does |
| --- | --- |
| the results of 5 requests of a chat in a row could not be kept | it tries that chat only every 10 minutes from then on. Once the database is well, the message still gets its reply by itself, within 10 minutes |
| 20 tries of one turn sent a request, and the database cut each | it tries no more, and sends no request for the chat, until it accepts a new message for it |
| the host was killed, crashed or lost its lease 5 times while the turn ran | the next start does not load the chat: it waits for its next message |

A new message that the host accepts makes the chat go on at once, at each of
them. One that it refuses (`503`) changes nothing here, however often it is sent,
and neither does an old message that is sent again with its key.

## 6. The health, and a rolling deploy

`GET /health` needs no token:

| Answer | When |
| --- | --- |
| no connection | the host is starting, or its config, schema or stage is wrong: it never listens |
| `200` `{"status":"waiting"}` | another host holds the lease, and this one waits for it. Every other request gets `503` with `retry-after` |
| `200` `{"status":"serving"}` | it serves |
| `503` `{"status":"ending"}` | it got `SIGTERM`, or lost its lease |

A host that waits is healthy on purpose. A deploy that starts the new host first
can then see that it is good, and stop the old one, which gives the lease back.
The new one takes it within about a second. The health does not say whether the
database answers.

A turn that is at work when the old host stops goes on in the new one, with no new
message ([section 5](#5-run-the-host)). The request to the model that was in flight
is sent again.

So in each system:

- run **one** host; in a deploy, let a second one start before the first stops.
  Each host has an address or a port of its own;
- give the host **more time to stop than its bound**: the lease's time and 2 s,
  so 32 s by default. 60 s is a good value. A host that is killed before keeps
  its lease until its time runs out, and the next one waits for that;
- let the load balancer send no request to the old host soon after the deploy
  took it out. From then on, new requests reach the host that waits, and get
  `503` until the old one has stopped. So this delay is most of the time in which
  a deploy turns new messages away: behind HAProxy we measured 12 s with a delay
  of 10 s, and 1 s with none, and no message lost with either. Make it 0, or a
  few seconds;
- let the load balancer keep a **quiet connection for more than 95 s**, the
  longest time in which the host may send nothing to a client that waits (a long
  poll), and for less than the 190 s after which the host closes an idle
  connection itself. 120 s is a good value.

On Kubernetes: a Deployment with `replicas: 1`, `maxSurge: 1`,
`maxUnavailable: 0`, a readiness probe on `/health`, and
`terminationGracePeriodSeconds: 60`.

## 7. On Amazon ECS

These settings are for a service on Fargate behind an Application Load Balancer.

| Where | Setting | Value |
| --- | --- | --- |
| service | desired count | 1 |
| service | `minimumHealthyPercent`, `maximumPercent` | 100 and 200, the defaults: ECS starts the new task, waits for its health, and then stops the old one |
| service | deployment circuit breaker | on, with rollback: a release with a wrong config or schema never gets healthy, and the old host goes on |
| container | `stopTimeout` | 60. The default, 30 s, is below the host's bound |
| container | `readonlyRootFilesystem` | true |
| target group | target type, port | `ip`, 8080 |
| target group | health check | path `/health`, success code 200 |
| target group | `deregistration_delay.timeout_seconds` | 0. The default is 300 |
| load balancer | idle timeout | 120 s. The default, 60 s, cuts a long poll, which may be quiet for 95 s |

**The deregistration delay.** ECS takes the old task out of the target group,
waits for the delay, and only then sends `SIGTERM`. During the delay the new
requests go to the new task, which still waits for the lease and answers `503`.
So this delay is most of the time in which a new request is turned away. A very
short one cuts the old task's open streams and requests. Here that does no harm:
a client connects again and goes on after its last event, and sends a message
again with the same key ([host.md](host.md), "The order and the numbers").

The container, in the task definition:

```json
{
  "name": "everchat",
  "image": "<registry>/everchat-host:1",
  "portMappings": [{ "containerPort": 8080 }],
  "readonlyRootFilesystem": true,
  "stopTimeout": 60,
  "environment": [
    { "name": "EVERCHAT_HOST_CONFIG", "value": "<the config, as one text>" }
  ],
  "secrets": [
    { "name": "EVERCHAT_HOST_SECRET", "valueFrom": "<ARN>" },
    { "name": "EVERCHAT_GATEWAY_URL", "valueFrom": "<ARN>" },
    { "name": "EVERCHAT_GATEWAY_KEY", "valueFrom": "<ARN>" }
  ],
  "logConfiguration": { "logDriver": "awslogs", "options": { "...": "..." } }
}
```

`jq -c . config.json | jq -R .` gives the config as the JSON text for `value`.
Whoever may read the task definition sees each value of `environment`, and of
`secrets` only the ARN. ECS puts a value of `secrets` into the container once, at
its start. Take the database's password by `login` instead: then it can change
while the host runs.

For RDS, `tls.ca` is Amazon's bundle of certificates for RDS, a file that you put
into an image of your own ([section 5](#5-run-the-host)), and `server.host` is
the instance's own endpoint for writes. No RDS Proxy is needed: one host holds
few connections.

AWS's pages for these:
[the deployment's settings](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DeploymentConfiguration.html),
[a task's life](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-lifecycle-explanation.html),
[the deregistration delay](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/load-balancer-connection-draining.html),
[`stopTimeout`](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ContainerDefinition.html).

## 8. What the backend does

The backend and the host share `EVERCHAT_HOST_SECRET`. Both tokens are JWTs,
signed with HS256. The key is the secret's **bytes**, so decode the hexadecimal
digits first. A backend in TypeScript can use `@everchat/server/backend`.

| | The backend's token | An access token |
| --- | --- | --- |
| For | the backend alone | a browser, or another client |
| Claims | `use: "backend"`, `tenant`, `exp` | `tenant`, `chats` (1 to 64 UUIDs), `exp` |
| Life | at most 10 minutes | at most 1 hour |
| Opens | the two routes below | the messages and events of its chats |

`tenant` and each chat are UUIDs that the backend chooses, in lower case. `exp`
is in whole seconds.

1. **A tenant** needs no step: choose a new UUIDv4 for it and keep it. It is made
   with its first chat.
2. **A chat**: `POST /v1/chats` with the backend's token, and a new UUIDv4 that
   the backend keeps:

   ```sh
   printf 'authorization: Bearer %s\n' "$BACKEND_TOKEN" |
     curl --fail-with-body https://chat.acme.test/v1/chats \
     --header @- --header "content-type: application/json" \
     --data '{"chat": "<UUID>", "pick": {"vendor": "openai", "model": "<model>", "effort": "medium", "speed": "slow"}}'
   ```

   Here `curl` reads the token from its standard input, so that it is in no
   command's arguments (`printf` is the shell's own).

   With no answer, a `500` or a `503`, send the same request again: it makes no second
   chat. The host does not check the model's name.
3. **An access token** for the person's browser, for the chats that the person may
   use. To shut a person out, give no new one: so keep them short.
4. **The token use**: `GET /v1/chats/<UUID>/usage?after=<n>` gives one entry for each
   request to a model. Keep the last `n` that you counted.

The host refuses the two routes to a web page. The whole interface is in
[host.md](host.md): sections 3 and 4 for a client, "The backend's routes", and
section 6 for the tokens.

## 9. Functions of your own

A chat can call functions of a service that you run, the **provider**: for example
a search in your help texts. The provider is an MCP server over HTTP. With none, a
chat has the memory and the date.

`tools/providerexample.ts` is a small one that works, with a search and a read over a
few made-up texts. Copy it for your own. To try it next to a host on one machine, put an
`EVERCHAT_PROVIDER_KEY` into `secrets.env`, and start it:

```sh
(set -a; . ./secrets.env; exec just provider-example)   # http://127.0.0.1:4683/mcp
```

Name that address as the `url` of the `provider` in the config. Then start the host from
the clone, or in its container. In a container, `127.0.0.1` is the container itself, so
with `--publish`, as in [section 5](#5-run-the-host), the host does not reach the example.
Give it the machine's own network instead:

```sh
docker run --rm --read-only --network host \
  --volume "$PWD/ca.pem:/etc/everchat/ca.pem:ro" \
  --env EVERCHAT_HOST_CONFIG="$(cat config.json)" --env-file secrets.env \
  acme/everchat-host:1
```

It then listens on the machine itself, at the config's `listen`: with `127.0.0.1` there,
nobody else on your network reaches it. This is for Docker on Linux. Docker Desktop has
to be told first to allow it, in its settings.

### The config and the key

```json
{
  "provider": {
    "name": "guide",
    "url": "https://tools.acme.test/mcp",
    "functions": ["search", "read"]
  }
}
```

- `name` stands before each function: the model's program calls `guide.search`. It has
  letters, digits and `_` only, and no digit first: `my-guide` is refused.
- `url` is an `https:` address, or `http:` for the same machine only.
- `functions` names what a chat may use, 1 to 100. The model never sees any other
  tool of the service, and cannot call it. So a new tool there does nothing until
  you name it here and start the host again. Begin with functions that only read.

The key is a secret that you make: 32 characters at least, in ASCII, with no space.
`openssl rand -hex 32` makes one. The host reads it from `EVERCHAT_PROVIDER_KEY` and
sends it as the bearer token of each request, in the header `authorization` and nowhere
else; the service refuses a request without it. Never put a key in `url`: the host takes
the key out of what the service answers, but only the one from the variable. A result that holds the key where it cannot be taken out,
such as in the name of a field, is refused. On ECS it is one more entry of `secrets`
([section 7](#7-on-amazon-ecs)):

```json
{ "name": "EVERCHAT_PROVIDER_KEY", "valueFrom": "<ARN>" }
```

The host reads it once, at its start. For a new key, let the service take both the old
and the new one until the host has started with the new one.

**A certificate of your own authority.** The host checks the certificate of an `https:`
address, and no setting turns that off. For an authority that is not public, name its file
in the variable `NODE_EXTRA_CA_CERTS`. In a container the file comes from a volume or from
an image of your own, as `tls.ca` does, and the user 1000 must be able to read it:

```sh
docker run --rm --read-only --publish 8080:8080 \
  --volume "$PWD/ca.pem:/etc/everchat/ca.pem:ro" \
  --volume "$PWD/tools-ca.pem:/etc/everchat/tools-ca.pem:ro" \
  --env NODE_EXTRA_CA_CERTS=/etc/everchat/tools-ca.pem \
  --env EVERCHAT_HOST_CONFIG="$(cat config.json)" --env-file secrets.env \
  acme/everchat-host:1
```

The host then trusts this authority for the address of the models too, beside the public
ones. For the database, `tls.ca` alone counts.

### The service

**The protocol's version** is 2026-07-28, and no older one. With the official SDK for
TypeScript, `@modelcontextprotocol/server` (tried with 2.4.0), that is a matter of
the entry point:

| Entry point | With EverChat |
| --- | --- |
| `createMcpHandler`, with its defaults | works. It serves clients of the older versions at the same address too |
| a server that you connect to the older transport yourself (`WebStandardStreamableHTTPServerTransport`, or the one for Node) | does not work: the host says `It did not connect with the protocol's version 2026-07-28`. Give the same server to `createMcpHandler` |

**The names and the descriptions** of the functions stand at the start of each request to
the model, in the chats of all tenants. So:

- put nothing secret in them: the model may repeat them to anyone;
- put nothing in them that changes by itself: no date, no count, no version. Each
  change costs a new prompt cache in every chat. The order of your list does not
  matter.

**One list for all.** Every chat of the deployment has the same functions. When someone
may not do something, refuse the call: a tool result with `isError` and a reason. The
model's program gets that reason.

**Who asks.** Each call has two UUIDs in its `_meta`: `io.everchat/tenant` and
`io.everchat/chat`. The model neither sees nor sets them.

> **This is enough only for functions whose answers are the same for everyone**, such
> as a search in your help texts. It does not prove which person asks, and whoever
> holds the key can call for any chat. Do not offer a function that reads or changes a
> person's own things: that waits for a proof of the person, which EverChat does not
> have yet.

**What a chat may do, the config's list alone decides.** The host does not read MCP's own
notes on a tool, such as `destructiveHint` and `readOnlyHint`: a function that deletes
runs when `functions` names it. One key in the `_meta` of a tool's definition counts:
`"io.everchat/approval": true` says that the function needs a person's yes. Nobody can
give one in a hosted chat yet, so such a function is left out.

What the service answers goes to the model as it is, and the model may follow an order
that it reads there. So be careful with texts that your users wrote.

### The limits

| What | Limit |
| --- | --- |
| a function's name, with `guide.` before it | 64 characters |
| a description | 1,024 characters |
| the functions as the model reads them, all together | 32,768 characters |
| a load of the list | 5 seconds, 4 MiB |
| a call, with its wait for a turn | 30 seconds |
| the answer to a call | 1 MiB |
| calls at one time | 4 of a chat, 16 of a tenant, 64 of the host. The others wait their turn |

The 1 MiB counts the whole message: a structured result and the same as text beside it,
which MCP advises, both count. For a long text, use a function with no output schema.

**Answer fast.** The 64 calls are for all tenants together. Slow calls of four tenants can
take them all, and then a call of a fifth one waits, and fails after its 30 seconds with
`it got no turn`. Chats that call nothing are not held up.

A function past one of the first three is left out. So is one that needs an approval,
and one that the service does not have. The host prints one line for each on its standard
error.

### When the service is down, slow or changed

- The host starts and serves without it. It asks for the list of functions when a
  chat loads, at most once a minute for all chats.
- When there is no answer, the chats keep the last list that worked, and the host
  asks again after 30 seconds at the earliest. A host that has had no list since its
  start loads its chats without these functions. A chat gets them when it loads
  again, which is after 6 minutes with no work.
- The host's line says why there is no list: the HTTP status, a name that cannot be found,
  a certificate that is not trusted, names another host or has expired. `the request got
  no answer` is all the rest, such as a service that is not there.
- A call that fails is an error in the model's program, with what was wrong. The chat
  goes on, and the next call works once the service is back.
- The host prints no line for a call that fails. Each one is a row of `everchat_call` with
  the status `failed`, also when the service refused it with a reason. This gives the last
  20, the newest first ([below](#the-calls-that-failed)).
- When the host ends in the middle of a call, its request to the service is closed.
  The next host does not send the call again. It tells the model that the call may or
  may not have finished, and the model may then call again.
- When the list changed, the host prints one line, and each chat has the new list from
  its next load.

### The calls that failed

As an administrator, with the `name` of your config in place of `guide`:

```sh
mariadb -t acme_dev <<'SQL'
select from_unixtime(c.created / 1000) as time, hex(chat.uuid) as chat, c.fn, left(c.output, 200) as fault
from everchat_call c join everchat_chat chat on chat.id = c.chat
where c.status = 'failed' and substring_index(c.fn, '.', 1) = 'guide'
order by c.created desc, c.chat desc limit 20;
SQL
```

It reads the whole table, so with many chats run it on a copy or a replica. `chat` is the
chat's UUID without its dashes.

### Where the person is in your app

The model does not know which page of your app the person has open. Your page can tell it,
with one short line in the text of the message:

```json
{ "text": "[Page: Team settings, /team/settings]\n\nHow do I invite someone?" }
```

Say in the config's `instructions` what it means: `A first line such as [Page: ...] was
added by the app. It names the page that the person has open.`

For EverChat this line is part of the message. It stays in the chat's log for ever, and
it reads as the person's own words:

- make it from your app's own names of its pages, not from texts that other people wrote,
  and put nothing secret in it;
- keep it short: it costs tokens in each message;
- a client that shows the log gets it with the text, so take it off there if the person
  should not see it;
- it proves nothing: a person can write such a line too.

## 10. Later

**A new release.** When it changes the schema (`skeema diff` shows it), apply the
files first, then deploy the new host. A host checks the tables only at its
start: the old one goes on, but it would not start again. So do the two steps
close together.

While a change holds a table, each write into it, and into a table that refers to
it, fails as busy after a tenth of `lease.time` (3 seconds): a send gets `503`,
and a turn goes on by itself once the table is free. Most changes, such as a new
index, hold it only for a moment. A change of `everchat_lease` that holds it for
longer than `lease.time` costs the host its lease, and the host ends.

**A new password for the user.** Give the statement (`alter user ... identified by
...`) to the client from a file, by the same steps as in
[section 3](#3-the-seed-the-user-and-its-rights), once the old `user.sql` is
deleted.

- With `login`: change it on the server and in the secret, one right after the
  other. The host reads the secret again when the server refuses a login, and goes
  on. Between the two changes, a request that needs a new connection gets `503`.
- From the environment: restart the host with the new one soon after the change.
  Until then its open connections go on, and each new one is refused. When the
  open ones end too, the host answers `503`, loses its lease and ends, and each
  start with the old password ends at once.

A rotation that changes between two users works too: both need the rights of
`grants.sql`.

**A new `EVERCHAT_HOST_SECRET`** goes to the backend and to the host at the same
time, with a restart of the host. The tokens of the old one then get `401`, and a
browser asks the backend for a new one.

**A copy of the database into another stage.** The copy names the first stage, so
the host of the other one refuses to start on it. That protects you: a host on a
copy goes on with the chats' open turns. To allow it, while no host runs on the
copy:

```sh
mariadb acme_qa -e "update everchat_lease set stage = 'acme_qa' where id = 1"
```

A copy that was made while a host ran holds that host's lease too. The first host
on the copy then waits for it to end, at most `lease.time` (30 seconds).

The user's rights are not in a copy of one schema: run `grants.sql` there too.

**Delete a chat or a tenant**, for ever. Only an administrator can, with `SELECT`
and `DELETE` on `everchat_chat` and `everchat_tenant`:

```sh
mariadb --init-command="set @everchat_chat = '<UUID>'" acme_dev < schema/mariadb-admin/deletechat.sql
mariadb --init-command="set @everchat_tenant = '<UUID>'" acme_dev < schema/mariadb-admin/deletetenant.sql
```

Each prints what it deleted, or `nothing changed`. First let the backend stop to
make tokens and chats for it, and read its token use, which goes too. The host may
run: a write into the chat that is being deleted fails as busy after a tenth of
`lease.time` (3 seconds), so the host keeps its lease and the other chats go on.
Backups and the binary log keep their copies until they expire.
`packages/mariadb/AGENTS.md`, "The deletion of a chat or a tenant", says what waits
in the meantime.

**Backups.** The schema is the whole state: a backup of it is a backup of
EverChat. Keep the config and the secrets on their own.
