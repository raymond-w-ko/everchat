# The scratch of a test run
# =========================
# Sourced by the recipes `test`, `test-build`, `test-mariadb` and `alone`
# (for a file of packages/mariadb), in their own shell, before the run of
# Bun: `. tools/scratch.sh`. Its tests are tools/scratch.test.ts.
#
# It makes the run's scratch, a new directory `ecm-XXXXXX`, sets `scratch`
# to its path, and makes it the run's `TMPDIR`, so that all that the run
# writes is under it: the test files' temporary roots (tools/tmproot.ts),
# with the SQLite files of the stores, which write with `synchronous` full;
# on MariaDB, the servers' directories with their data and sockets, the
# installed data directory of each version (`EVERCHAT_MARIADB_TEMPLATES`,
# its `templates`), and the report of `just alone`. The scratch is:
#
# - on /dev/shm, a file system in memory, when the machine has it as a
#   writable directory where a program made there can run (not mounted
#   `noexec`: packages/sqlite/tests/crash.test.ts runs a compiled child
#   from its temporary directory), so the stores' and the servers' data
#   cost no write to a disk (ec-3: the unit tier, one file after another,
#   took 299 s there and 343 s on ext4 under /tmp);
# - else under `$TMPDIR` (or /tmp), in the form given. A socket's path
#   there is no longer than it was with no scratch (at most 107 bytes:
#   packages/mariadb/tests/server.ts): the scratch's name adds 11 bytes,
#   and the names of the server's directory and socket are 11 bytes shorter
#   than they were.
#
# The recipe runs its command by `scratch_run` (below). The scratch is
# removed at the shell's exit, and at SIGINT and SIGTERM (with the codes
# 130 and 143), once that command has ended: the shell passes it SIGTERM
# and waits for it. A SIGKILL leaves the scratch, and on /dev/shm it
# holds memory until the next boot. So a run's start removes the scratch
# of each run that is gone, by a lock:
#
# - The shell opens the scratch's file `lock` on its descriptor 9, and
#   takes `flock` on it, before it starts any process. Each process that
#   it starts gets that descriptor at its fork, before any `exec`, and with
#   it the lock: the lock is free only when each of them has ended. (The
#   file is made and locked as `lock.new`, then renamed to `lock`, so a
#   sweep never finds a `lock` that is not yet taken.)
# - A sweep removes an old scratch only when it takes that lock at once
#   (`flock -n`), and it removes the scratch while it holds the lock. A
#   scratch with no `lock` is kept: a run that has made its directory and
#   not yet locked it, or a machine with no `flock`.
#
# What holds the lock: the recipe's shell, and its children with theirs,
# above all the main `bun test` process. Bun does not pass the descriptor
# on to what it starts (Bun.spawn, its workers of `--parallel`), and those
# end with their Bun: Bun ends its workers at its own end, also by SIGKILL;
# packages/mariadb/tests/server.ts starts each `mariadbd` and each client
# under `setpriv --pdeathsig KILL`, and each installer under a watcher that
# kills its group at its caller's end. So a run whose shell alone was
# killed keeps its scratch while its Bun runs. The limit: a scratch is
# removed once its shell and its Bun are gone, while what they started
# may still be at its end (the kernel's signal is on its way).
#
# With no `flock`, the run takes no lock, and its sweep removes nothing.
#
# `EVERCHAT_SCRATCH_SHM` names another directory in place of /dev/shm: for
# the tests only.

# Whether a program made in the directory `$1` can run there: a directory
# mounted `noexec` refuses it. The probe is a small script, removed at once.
scratch_runs() {
  scratch_probe=$(mktemp "$1/.ecm-exec-XXXXXX" 2> /dev/null) || return 1
  printf '#!/bin/sh\nexit 0\n' > "$scratch_probe" && chmod 700 "$scratch_probe" && "$scratch_probe" 2> /dev/null
  scratch_ran=$?
  rm -f "$scratch_probe"
  return "$scratch_ran"
}

scratch_shm=${EVERCHAT_SCRATCH_SHM:-/dev/shm}
if [ -d "$scratch_shm" ] && [ -w "$scratch_shm" ] && scratch_runs "$scratch_shm"; then
  scratch_base=$scratch_shm
else
  scratch_base=${TMPDIR:-/tmp}
fi

if command -v flock > /dev/null 2>&1; then
  # The scratches of runs that are gone: each lock taken at once.
  for scratch_old in "$scratch_base"/ecm-*; do
    [ -d "$scratch_old" ] && [ -f "$scratch_old/lock" ] || continue
    flock -n "$scratch_old/lock" rm -rf "$scratch_old" 2> /dev/null || :
  done
fi

# The command that `scratch_run` started and that has not yet ended. At
# SIGINT or SIGTERM, the shell sends it SIGTERM, waits for its end, and
# only then ends, so the scratch is removed after it. It gets SIGTERM for
# both: a command that a shell with no job control starts in the
# background ignores SIGINT.
scratch_child=
scratch_stop() {
  if [ -n "$scratch_child" ]; then
    kill -s TERM "$scratch_child" 2> /dev/null
    wait "$scratch_child"
  fi
  exit "$1"
}

# Runs the command `$@`, in the background, and waits for it: a shell
# runs a trap only once its command in front has ended, and the command
# would not hear the signal. Its code is the command's.
scratch_run() {
  "$@" &
  scratch_child=$!
  wait "$scratch_child"
  scratch_code=$?
  scratch_child=
  return "$scratch_code"
}

scratch=$(mktemp -d "$scratch_base/ecm-XXXXXX") || exit 1
trap 'rm -rf "$scratch"' EXIT
trap 'scratch_stop 130' INT
trap 'scratch_stop 143' TERM
if command -v flock > /dev/null 2>&1; then
  exec 9> "$scratch/lock.new" || exit 1
  flock -n 9 || exit 1
  mv "$scratch/lock.new" "$scratch/lock" || exit 1
fi
TMPDIR=$scratch
EVERCHAT_MARIADB_TEMPLATES=$scratch/templates
export TMPDIR EVERCHAT_MARIADB_TEMPLATES
