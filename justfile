# The default time limit of each test case and hook, in milliseconds, for
# each recipe that runs `bun test`. It is there to end a case that hangs; it
# is no bound of speed. Bun's own default, 5 s, was too short on a loaded
# machine: cases that take 1 to 3 s on an idle one passed 5 s. A case that
# proves a time keeps its own `expect` or its own limit (the third argument
# of `test`), which wins over this one. A caller's own `--timeout`, given
# after the recipe's name, comes after this one and wins too.
# `just test_timeout=<ms> <recipe>` sets another, for the recipes that
# `full` and `land` call too: the value goes to them in the environment
# (`EVERCHAT_TEST_TIMEOUT`), which a `just` that a recipe starts reads.
test_timeout := env("EVERCHAT_TEST_TIMEOUT", "20000")
export EVERCHAT_TEST_TIMEOUT := test_timeout

# To stop a run of tests (`test`, `test-build`, `test-mariadb` or `full`):
# a SIGINT to its process group, as Ctrl+C sends it, or a SIGTERM
# to `just`. Each ends the run's Bun processes and removes their scratches
# (tools/recipes.test.ts). A SIGINT to the pid of `just` alone does not
# stop it: by its design, `just` passes on SIGTERM only, and at SIGINT
# waits for its recipe, which a terminal signals itself (measured on just
# 1.59.0, also with `[continue("SIGINT")]`: ec-3.6). A caller that signals
# one pid sends SIGTERM.

# List the recipes.
default:
    @just --list

# The depth of a run of the tests (AGENTS.md, "Checks"): `full`, the
# landing's, or `deep`, for the weekly run and before a release. The depth
# sets the count of the seeds of the seeded comparisons (20 at `full`, 100
# at `deep`: packages/sqlite/tests/contract/store2.ts, `seedCount`, reads
# `EVERCHAT_DEPTH`) and the MariaDB servers of the MariaDB tier
# (`mariadb_servers`: 10.11 at `full`, with the files of `mariadb_both` on
# 11.8 too; 10.11 and 11.8 at `deep`). `just deep` is `full` at the depth
# `deep`; a caller sets it for any recipe, as with `test_timeout`:
# `just depth=deep alone <file>`. `seeds` sets another count of seeds, at
# either depth (`just seeds=50 deep`); empty, the depth's. The values go to
# the recipes that a recipe starts in the environment (`EVERCHAT_DEPTH`,
# `EVERCHAT_SEEDS`).
depth := env("EVERCHAT_DEPTH", "full")
export EVERCHAT_DEPTH := if depth == "full" { depth } else if depth == "deep" { depth } else { error("the depth is full or deep, not " + depth) }
seeds := env("EVERCHAT_SEEDS", "")
export EVERCHAT_SEEDS := seeds

# The count of Bun's worker processes for `test` and `test-build`: the files
# run side by side, each in a worker of its own, isolated as with
# `--isolate`. At 16 the unit tier's time is about that of its longest file
# (ec-3: 38.7 s at 16, 42.4 s at 8, 299 s one file after another), but it
# held 3.2 GB at its peak, over the 3 GB cap of a test run. At 12 it took
# 40.0 s and held 2.45 GB; at 14, 39.8 s and 2.78 GB (ec-3.3, at a load of
# 1 to 6). A caller sets another, for the recipes that `full`
# and `land` call too, as with `test_timeout`: `just workers=8 full`.
workers := env("EVERCHAT_TEST_WORKERS", "12")
export EVERCHAT_TEST_WORKERS := workers

# Run the tests of the new code, each file isolated, `workers` at a time, in
# the run's scratch (tools/scratch.sh: on /dev/shm, where the machine has
# it, so the stores' writes cost no write to a disk). The tests of the old
# code are not part of this run (bunfig.toml): `cd ref && just test`.
test *args:
    #!/usr/bin/env sh
    . {{quote(justfile_directory() / "tools/scratch.sh")}}
    scratch_run bun test --parallel={{workers}} --timeout {{test_timeout}} {{args}}

# Check the types, one program for each package: the core alone, with no Bun
# and no Node types (its guard); the core's tests, with the Bun types; the
# packages openai, sqlite, mariadb, aws, codemode, local, stack and host, their
# tests too, with the Bun types; the server alone, with no Bun and no Node types (its guard),
# and the server's tests, with the Bun types; the same two for mcp, the
# client of functions from outside, and for wakeups, the wake-ups by time;
# the tools, but tools/golden.ts, with the Bun types (tools/tsconfig.json).
# Then the boundaries of the packages, which the types do not see: their
# imports and their manifests (tools/graph.ts). Then that the schema's files
# (schema/mariadb/everchat/ and the block of SQLite's statements in
# docs/schema.html) are what the one description of the tables makes, as a
# lock file: `just schema` writes them (tools/schema.ts).
# Last, that no file of the tree holds a word of the owner's list, which lives
# outside the repository; with no list on this machine it checks nothing
# (tools/words.ts).
check:
    bunx tsc --noEmit -p packages/core
    bunx tsc --noEmit -p packages/core/tsconfig.test.json
    bunx tsc --noEmit -p packages/openai
    bunx tsc --noEmit -p packages/sqlite
    bunx tsc --noEmit -p packages/codemode
    bunx tsc --noEmit -p packages/local
    bunx tsc --noEmit -p packages/server
    bunx tsc --noEmit -p packages/server/tsconfig.test.json
    bunx tsc --noEmit -p packages/mcp
    bunx tsc --noEmit -p packages/mcp/tsconfig.test.json
    bunx tsc --noEmit -p packages/wakeups
    bunx tsc --noEmit -p packages/wakeups/tsconfig.test.json
    bunx tsc --noEmit -p packages/mariadb
    bunx tsc --noEmit -p packages/aws
    bunx tsc --noEmit -p packages/stack
    bunx tsc --noEmit -p packages/host
    bunx tsc --noEmit -p tools
    bun tools/graph.ts
    bun tools/schema.ts --check
    bun tools/words.ts

# Write the schema's files from the one description of the tables
# (packages/core/src/tables.ts): the MariaDB files of skeema,
# schema/mariadb/everchat/<table>.sql, in the server's `show create table`
# form, and the block of SQLite's statements in docs/schema.html, section 8.
# `just check` fails until they are written and committed (tools/schema.ts).
schema:
    bun tools/schema.ts

# Turn on the commit hook (tools/hooks/commit-msg) in this clone: no commit
# message holds a word of the owner's list. Git does not carry the setting to
# another clone, so each clone runs this once.
hooks:
    git config core.hooksPath tools/hooks

# The hosted entry, packages/host/src/main.ts, which says the config's
# form. With no file, the config is the JSON of EVERCHAT_HOST_CONFIG. Its
# environment gives the store's user and password
# (EVERCHAT_MARIADB_USER, EVERCHAT_MARIADB_PASSWORD) when the config names no
# secret of AWS Secrets Manager for them, the host's secret
# of tokens (EVERCHAT_HOST_SECRET), the provider's key when the config has a
# provider (EVERCHAT_PROVIDER_KEY), and the inference gateway's address and
# key (EVERCHAT_GATEWAY_URL, EVERCHAT_GATEWAY_KEY). With the gateway's
# address it sends real requests: a real run needs the owner's yes first
# (AGENTS.md); the tests give a fake vendor's.
# Run the host on the store on MariaDB from its source, with a config file.
host config="":
    bun packages/host/src/main.ts {{ if config == "" { "" } else { quote(config) } }}

# The container image of the hosted entry, from `Dockerfile` and what
# `.dockerignore` lets in, on this machine only: no recipe pushes it. It
# needs `docker`, and fetches the base image and the packages of `bun.lock`.
# docs/deploy.md says how to run it.
# Build the hosted entry's container image, with this tag.
container-image tag="everchat-host":
    docker build --tag {{quote(tag)}} .

# Run EverChat from its source, in this terminal.
run *args:
    bun packages/local/src/main.ts {{args}}

# Make a sample chat in a new home, with no model, to look at in the
# inspector (tools/sample.ts): `just sample /tmp/sample`, and then
# `EVERCHAT_HOME=/tmp/sample just run inspect`.
sample home turns="200":
    bun tools/sample.ts {{home}} {{turns}}

# Run the example MCP server (tools/mcpexample.ts): on stdio, or over HTTP on
# 127.0.0.1 with `--port <n>`. Its head comment says how a chat names it.
mcp-example *args:
    bun tools/mcpexample.ts {{args}}

# The example provider, tools/providerexample.ts: two functions for the chats of
# a hosted deployment. It needs a key of yours in EVERCHAT_PROVIDER_KEY, the same
# as the host's; its head comment says how a host's config names it.
# Run the example provider over HTTP on 127.0.0.1, port 4683 or `--port <n>`.
provider-example *args:
    bun tools/providerexample.ts {{args}}

# Build EverChat as one executable, `everchat`. The sandbox's worker thread
# is the second entrypoint (packages/local/src/worker.ts says why).
build:
    bun build --compile packages/local/src/main.ts packages/local/src/worker.ts --outfile everchat

# The tests of the whole program: the files that `test-build` runs on the
# executable (and `alone` too, for one of them).
build_tests := "packages/local/tests/main.test.ts packages/local/tests/pipe.test.ts packages/local/tests/inspect.test.ts packages/local/tests/serve.test.ts"

# Build the executable, and run the tests of the whole program on it, as
# `test` runs its files: side by side, in the run's scratch.
test-build: build
    #!/usr/bin/env sh
    . {{quote(justfile_directory() / "tools/scratch.sh")}}
    export EVERCHAT_BIN=./everchat
    scratch_run bun test --parallel={{workers}} --timeout {{test_timeout}} {{build_tests}}

# The servers of the MariaDB checks: the output paths of `mariadb_1011.server`
# (10.11.18) and `mariadb_118.server` (11.8.9) at nixpkgs
# d5cc6833999746cffdfe0598f7bc801a57b887a9, for x86_64-linux. `test-mariadb`
# fetches them from the binary cache by these paths, with no evaluation of
# nixpkgs and no flake.
mariadb_1011 := "/nix/store/cz7csf2phhwnc2nwh9x54zkb3zncj6q0-mariadb-server-10.11.18"
mariadb_118 := "/nix/store/dzxs9nkr6zyqi580gbcivncpz2n7bixl-mariadb-server-11.8.9"

# The servers of the MariaDB tier at the depth: 10.11 at `full` (the
# version that the product's stages run), 10.11 and 11.8 at `deep`.
mariadb_servers := if depth == "deep" { mariadb_1011 + " " + mariadb_118 } else { mariadb_1011 }

# The files whose cases differ between 10.11 and 11.8, which the depth
# `full` runs on 11.8 too: session.test.ts (a plain read, another
# connection's commit and a locking read end the transaction with 1020 on
# 11.8, and give the new row on 10.11) and mariadb.test.ts (the pick's
# race, whose 1020 comes on 11.8 only). No other file of the package has a
# case that differs by version, but the helper's own (tests/server.test.ts:
# the name and the values of a setting), which only `deep` runs on 11.8.
mariadb_both := "packages/mariadb/src/session.test.ts packages/mariadb/src/mariadb.test.ts"

# The files of the MariaDB tier outside packages/mariadb: the hosted entry,
# end to end, on a private server (packages/host/tests/hosted.test.ts). The
# unit tier runs them too, where they skip.
mariadb_more := "packages/host/tests/hosted.test.ts"

# With no `nix`, on another system than x86_64-linux, or when a path cannot
# be fetched, it fails with a line that says which: the full check never
# passes with the servers left out. packages/mariadb/tests/server.ts starts
# each server on a socket in the test's temporary directory, and stops it.
# The run's scratch (tools/scratch.sh, which says the whole rule) is the
# run's temporary directory, so it holds all that the run writes: a new
# directory in /dev/shm, a memory file system, when the machine has it
# writable (the servers' data there costs no write to a disk), else under
# $TMPDIR (or /tmp), with a socket's path no longer than with no scratch.
# It holds the installed data directory of each version too
# (EVERCHAT_MARIADB_TEMPLATES), which each start copies in place of an
# install of its own. It is removed at the run's end. A run that a SIGKILL
# left behind is removed by a later run's start, once its lock is free:
# the shell takes it, and the shell's children, Bun first, hold it. At most
# two test files run at one time (`--parallel=2`, each in a worker process
# of its own, each file isolated as with `--isolate`); a file starts one
# server at a time. At the depth `full` the run held 1.43 GB at its peak
# (ec-7), and at `deep`, with both versions, 1.5 to 1.8 GB (ec-3), under
# the 3 GB cap of a test run. The 2 is fixed by design, and `workers` does not apply here:
# each file starts its own servers, so the count of files at one time is
# bound by memory and by the count of servers, not by the cores.
# The tests on private MariaDB servers: each file of packages/mariadb and of
# `mariadb_more` on the servers of the depth (`mariadb_servers`), and at the
# depth `full`, then, the files of
# `mariadb_both` on 11.8. Both runs run to their end; the code is the
# first one's that is not 0.
test-mariadb: mariadb-servers
    #!/usr/bin/env sh
    . {{quote(justfile_directory() / "tools/scratch.sh")}}
    export EVERCHAT_MARIADB="{{mariadb_servers}}"
    scratch_run bun test --isolate --parallel=2 --timeout {{test_timeout}} packages/mariadb {{mariadb_more}}
    code=$?
    if [ {{quote(depth)}} = full ]; then
      EVERCHAT_MARIADB="{{mariadb_118}}"
      scratch_run bun test --isolate --parallel=2 --timeout {{test_timeout}} {{mariadb_both}}
      both=$?
      [ "$code" -ne 0 ] || code=$both
    fi
    exit "$code"

# The guards of the MariaDB servers, for `test-mariadb` and `alone`: `nix`
# is there, the system is x86_64-linux, and both pinned paths are fetched.
[private]
mariadb-servers:
    @command -v nix > /dev/null || { echo "test-mariadb: nix is not on the PATH: the MariaDB servers of the checks come from Nix." >&2; exit 1; }
    @[ "$(uname -m)-$(uname -s)" = "x86_64-Linux" ] || { echo "test-mariadb: the pinned MariaDB servers are for x86_64-linux, and this system is $(uname -m)-$(uname -s)." >&2; exit 1; }
    @nix --extra-experimental-features nix-command build --no-link {{mariadb_1011}} {{mariadb_118}} || { echo "test-mariadb: nix could not fetch the pinned MariaDB servers from the binary cache." >&2; exit 1; }

# The full check: the types, then the three tiers side by side: the tests
# from source, the tests of the whole program on the executable, and the
# tests on MariaDB (ec-13: about 75 s with the check at the depth `full`;
# ec-7: about 135 s at `deep`; the MariaDB tier is the longest). The output is that of
# one tier after another, in this order: the first tier's lines come as it
# runs, and each other tier's when the tiers before it have ended. All
# three tiers run to their end; the code is the first tier's code that is
# not 0, in that order. At a SIGINT to the run's process group or a
# SIGTERM to `just` (see "To stop a run"), the shell passes SIGTERM to the
# three tiers' `just`, which pass it to their shells (tools/scratch.sh:
# each stops its Bun, waits for it, and removes its scratch); it waits for
# the three, and then ends.
full: check
    #!/usr/bin/env sh
    logs=$(mktemp -d "${TMPDIR:-/tmp}/everchat-full-XXXXXX") || exit 1
    tiers=
    stop() {
      kill -s TERM $tiers 2> /dev/null
      for one in $tiers; do wait "$one"; done
      exit "$1"
    }
    trap 'rm -rf "$logs"' EXIT
    trap 'stop 130' INT
    trap 'stop 143' TERM
    # Each tier runs in the background, and `exec` makes its pid that of its
    # `just`, which the shell then signals (with no `exec`, that of a
    # subshell, which would end and leave `just` on).
    tier() { exec {{quote(just_executable())}} --justfile {{quote(justfile())}} --working-directory {{quote(justfile_directory())}} "$1"; }
    tier test &
    unit=$!
    tiers=$unit
    tier test-build > "$logs/build" 2>&1 &
    built=$!
    tiers="$tiers $built"
    tier test-mariadb > "$logs/mariadb" 2>&1 &
    mariadb=$!
    tiers="$tiers $mariadb"
    wait "$unit"
    code=$?
    wait "$built"
    built_code=$?
    cat "$logs/build"
    wait "$mariadb"
    mariadb_code=$?
    cat "$logs/mariadb"
    for one in "$code" "$built_code" "$mariadb_code"; do
      [ "$one" -eq 0 ] || exit "$one"
    done

# The deep check: `full` at the depth `deep`: the MariaDB tier on 10.11
# and 11.8, and 100 seeds of each seeded comparison. The `just` of `full`
# gets the depth on its command line, which wins over the `full` that this
# one exported. For the weekly run and
# before a release (AGENTS.md, "Checks"); `full` is the landing's. `exec`
# makes the shell's pid that of the `just` of `full`, which a SIGTERM to
# this `just` reaches.
deep:
    #!/usr/bin/env sh
    exec {{quote(just_executable())}} --justfile {{quote(justfile())}} --working-directory {{quote(justfile_directory())}} depth=deep full

# The scoped check, for the files of one change: the types, and the test
# files given.
scoped +tests: check
    bun test --isolate --timeout {{test_timeout}} {{tests}}

# The landing check: only what the change since the base can break
# (`just land main`, or `just land --base <commit>`; with no base, main).
# tools/land.ts decides the scope, prints it on one line, and runs each tier
# by its own recipe (check, test, test-build, test-mariadb, or full), so the
# tiers' flags and guards are theirs. Its head says the rules.
[positional-arguments]
land *args:
    bun tools/land.ts {{quote(just_executable())}} {{quote(justfile())}} "$@"

# The full check of one test file, given by its path from the root: its
# tests as `just full` runs them, with no check of the types. The landing's
# sweep runs a file that failed in the full check by it, once, to tell a
# flake from a real red. A plain `bun test` of the file is not the same: a
# file of packages/mariadb, or of `mariadb_more` (written out in the case
# below), runs here on the MariaDB servers of the depth (after the guards
# of `test-mariadb`), where a plain run skips the cases on a server;
# and a file of `test-build` runs here from the source and then, when that
# passed, on the executable, built for it, where a plain run tries the
# source only. The full check gives a file its tier by the text of its path,
# so the recipe takes that text only: it refuses, before any test, a path
# that holds a control character (a byte below 0x20, or 0x7f: such a name
# would put lines of its own into Bun's output), and, after one leading
# `./` is taken off, a path that is empty, begins or ends with `/`, or has
# a part that is empty, `.` or `..`, and one that names no regular file (a
# directory runs several files); it makes no path normal. It takes exactly
# one argument (more are refused here, not read by `just` as recipes).
# Each line that the recipe writes is a fixed text with no byte of the
# argument (the count of the arguments is its one value): one line on the
# standard error that begins `alone:`, never of the form of Bun's results;
# a refusal says its rule. The code is 0 only when each run of Bun ended 0
# and passed one case or more: Bun's JUnit report, in a file under the
# temporary directory
# that the count removes, gives the count, and a report that cannot be read
# counts as no case passed. The path goes to `bun test` as one argument,
# behind `./`, so that it names that file and no other.
[no-exit-message]
[positional-arguments]
alone *args:
    #!/usr/bin/env sh
    refuse() { printf 'alone: %s\n' "$1" >&2; exit 2; }
    [ "$#" -eq 1 ] || refuse "it takes one argument, the path of a test file from the root, and got $#"
    given=$1
    # The control characters: each byte from 0x01 to 0x1f, and 0x7f.
    control=$(printf '\001\002\003\004\005\006\007\010\011\012\013\014\015\016\017\020\021\022\023\024\025\026\027\030\031\032\033\034\035\036\037\177')
    case $given in
      *["$control"]*) refuse "the path holds a control character (a byte below 0x20, or 0x7f)" ;;
    esac
    path=${given#./}
    case $path in
      "") refuse "the path is empty" ;;
      /*) refuse "the path begins with /: give it from the root" ;;
      */) refuse "the path ends with /" ;;
    esac
    case /$path/ in
      *//* | */./* | */../*) refuse "the path has a part that is empty, . or .." ;;
    esac
    [ -f "./$path" ] || refuse "the path names no regular file"
    report=${TMPDIR:-/tmp}/everchat-alone-$$.xml
    # One run of Bun on the file; `$1` names the run in the line of no case passed.
    run() {
      : > "$report" || refuse "cannot write the count's report in the temporary directory"
      bun test --isolate --timeout {{test_timeout}} --reporter=junit --reporter-outfile="$report" "./$path"
      code=$?
      passed=$(bun -e 'const fs = require("fs"); const f = process.argv[1]; let n = 0; try { const m = /<testsuites\b[^>]*>/.exec(fs.readFileSync(f, "utf8"))[0]; const num = (re) => Number(re.exec(m)[1]); n = num(/\stests="(\d+)"/) - num(/\sfailures="(\d+)"/) - num(/\sskipped="(\d+)"/) } catch { n = 0 } fs.rmSync(f, { force: true }); console.log(n > 0 ? n : 0)' "$report")
      [ "$code" -eq 0 ] || exit "$code"
      case $passed in "" | *[!0-9]*) passed=0 ;; esac
      [ "$passed" -gt 0 ] || { printf 'alone: no case passed%s\n' "$1" >&2; exit 1; }
    }
    case $path in
      packages/mariadb/* | packages/host/tests/hosted.test.ts)
        {{quote(just_executable())}} --justfile {{quote(justfile())}} --working-directory {{quote(justfile_directory())}} mariadb-servers || exit 1
        # The servers of the depth, and 11.8 too for a file of
        # `mariadb_both`, as `test-mariadb` runs it.
        EVERCHAT_MARIADB="{{mariadb_servers}}"
        for both in {{mariadb_both}}; do
          [ "$path" = "$both" ] && EVERCHAT_MARIADB="{{mariadb_1011}} {{mariadb_118}}"
        done
        export EVERCHAT_MARIADB
        # As `test-mariadb`: the run's scratch (tools/scratch.sh), which
        # also holds the count's report, so that its removal at an end
        # takes the report too.
        . {{quote(justfile_directory() / "tools/scratch.sh")}}
        report=$scratch/report.xml
        run ""
        exit 0
        ;;
    esac
    run ""
    for built in {{build_tests}}; do
      if [ "$path" = "$built" ]; then
        {{quote(just_executable())}} --justfile {{quote(justfile())}} --working-directory {{quote(justfile_directory())}} build || exit 1
        EVERCHAT_BIN=./everchat
        export EVERCHAT_BIN
        run " on the executable"
      fi
    done
