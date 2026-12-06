# The scratch of a run on MariaDB
# ===============================
# Sourced by the recipes `test-mariadb` and `alone` (for a file of
# packages/mariadb), in their own shell, before the run of Bun:
# `. tools/scratch.sh`. Its tests are tools/scratch.test.ts.
#
# It makes the run's scratch, a new directory `everchat-mariadb-XXXXXX`,
# and sets `scratch` to its path:
#
# - On /dev/shm, a file system in memory, when the machine has it as a
#   writable directory: then `TMPDIR` is the scratch, so the servers' data
#   directories cost no write to a disk.
# - Else under `$TMPDIR` (or /tmp), and `TMPDIR` stays as it was: a
#   socket's path under it is then as long as with no scratch at all (at
#   most 107 bytes: packages/mariadb/tests/server.ts).
#
# `EVERCHAT_MARIADB_TEMPLATES` is `$scratch/templates` in both cases (the
# installed data directory of each version, which each start copies).
#
# The scratch is removed at the shell's exit, and at SIGINT and SIGTERM
# (with the codes 130 and 143). A SIGKILL leaves it, and on /dev/shm it
# holds memory until the next boot. So the scratch holds the file `owner`:
# the shell's pid and its start time (field 22 of `/proc/<pid>/stat`, in
# ticks since the boot). At its start, a run removes each scratch of its
# base whose owner is gone: no process has that pid, or the process that
# has it started at another time (the pid was given again). It keeps a
# scratch whose owner runs, and one with no `owner` that can be read: a run
# that has made its directory and not yet written the file.
#
# `EVERCHAT_SCRATCH_SHM` names another directory in place of /dev/shm: for
# the tests only.

# The start time of the process `$1`, or `gone` when there is none.
scratch_start() {
  scratch_stat=$(cat "/proc/$1/stat" 2>/dev/null) || { echo gone; return; }
  # The name, field 2, is in parentheses and may hold spaces: the fields
  # after its last `) ` begin with field 3.
  set -- ${scratch_stat##*') '}
  echo "${20:-gone}"
}

scratch_shm=${EVERCHAT_SCRATCH_SHM:-/dev/shm}
if [ -d "$scratch_shm" ] && [ -w "$scratch_shm" ]; then
  scratch_base=$scratch_shm
else
  scratch_base=${TMPDIR:-/tmp}
fi

# The scratches of runs that are gone.
for scratch_old in "$scratch_base"/everchat-mariadb-*; do
  [ -d "$scratch_old" ] && [ -f "$scratch_old/owner" ] || continue
  read -r scratch_pid scratch_since < "$scratch_old/owner" || continue
  case $scratch_pid in "" | *[!0-9]*) continue ;; esac
  case $scratch_since in "" | *[!0-9]*) continue ;; esac
  [ "$(scratch_start "$scratch_pid")" = "$scratch_since" ] || rm -rf "$scratch_old"
done

scratch=$(mktemp -d "$scratch_base/everchat-mariadb-XXXXXX") || exit 1
trap 'rm -rf "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s %s\n' "$$" "$(scratch_start "$$")" > "$scratch/owner" || exit 1
if [ "$scratch_base" = "$scratch_shm" ]; then TMPDIR=$scratch; fi
EVERCHAT_MARIADB_TEMPLATES=$scratch/templates
export TMPDIR EVERCHAT_MARIADB_TEMPLATES
