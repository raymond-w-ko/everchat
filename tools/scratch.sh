# The scratch of a run on MariaDB
# ===============================
# Sourced by the recipes `test-mariadb` and `alone` (for a file of
# packages/mariadb), in their own shell, before the run of Bun:
# `. tools/scratch.sh`. Its tests are tools/scratch.test.ts.
#
# It makes the run's scratch, a new directory `ecm-XXXXXX`, sets `scratch`
# to its path, and makes it the run's `TMPDIR`, so that all that the run
# writes is under it: the test files' temporary roots (tools/tmproot.ts),
# the servers' directories with their data and sockets, the installed data
# directory of each version (`EVERCHAT_MARIADB_TEMPLATES`, its
# `templates`), and the report of `just alone`. The scratch is:
#
# - on /dev/shm, a file system in memory, when the machine has it as a
#   writable directory, so the servers' data costs no write to a disk;
# - else under `$TMPDIR` (or /tmp). A socket's path there is no longer than
#   it was with no scratch (at most 107 bytes:
#   packages/mariadb/tests/server.ts): the scratch's name adds 11 bytes, and
#   the names of the server's directory and socket are 11 bytes shorter
#   than they were.
#
# The scratch is removed at the shell's exit, and at SIGINT and SIGTERM
# (with the codes 130 and 143). A SIGKILL leaves it, and on /dev/shm it
# holds memory until the next boot. So a run's start removes the scratch
# of each run that is gone, and only that, by two marks:
#
# - The file `owner` in the scratch: the shell's pid and its start time
#   (field 22 of `/proc/<pid>/stat`, in ticks since the boot). The shell is
#   gone when no process has that pid, or the process that has it started
#   at another time (the pid was given again).
# - `EVERCHAT_SCRATCH`, the scratch's path, in the environment of each
#   process that the shell starts, and of theirs (Bun, the installer,
#   `mariadbd`, the client): a process's start fixes its environment, which
#   `/proc/<pid>/environ` shows. A SIGKILL of the shell alone leaves them
#   running, with their data in the scratch.
#
# A scratch is removed when its owner's shell is gone and no live process
# has its mark, read after the owner was seen gone. One window is left: a
# child that the shell has forked, and that has not yet started its
# program (the time of one `exec`) when the shell is killed, shows the
# shell's environment, with no mark. When in doubt, a scratch is kept: one
# with no `owner` that can be read (a run that has made its directory and
# not yet written the file), and every one when a probe shows that the
# marks cannot be read (no /proc, or a `grep` with no `-z`).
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

# The marks `EVERCHAT_SCRATCH=<path>` in the environments of the processes
# that may be read, one on each line.
scratch_marks() {
  grep -s -a -z -h '^EVERCHAT_SCRATCH=' /proc/[0-9]*/environ | tr '\0' '\n'
}

scratch_shm=${EVERCHAT_SCRATCH_SHM:-/dev/shm}
if [ -d "$scratch_shm" ] && [ -w "$scratch_shm" ]; then
  scratch_base=$scratch_shm
else
  scratch_base=${TMPDIR:-/tmp}
fi
# The base in one form, with no `//`, no `/` at its end and no link
# (`pwd -P`): a run's mark and another run's sweep then name one scratch
# by one text, whatever TMPDIR each was given.
scratch_base=$(cd "$scratch_base" && pwd -P) || exit 1

# The scratches of runs that are gone, when the marks can be read: a child
# with a mark of its own sees it.
scratch_probe=$(EVERCHAT_SCRATCH="probe $$" sh -c 'grep -s -a -z -h "^EVERCHAT_SCRATCH=" "/proc/$$/environ" | tr "\0" "\n"')
if [ "$scratch_probe" = "EVERCHAT_SCRATCH=probe $$" ]; then
  for scratch_old in "$scratch_base"/ecm-*; do
    [ -d "$scratch_old" ] && [ -f "$scratch_old/owner" ] || continue
    read -r scratch_pid scratch_since < "$scratch_old/owner" || continue
    case $scratch_pid in "" | *[!0-9]*) continue ;; esac
    case $scratch_since in "" | *[!0-9]*) continue ;; esac
    [ "$(scratch_start "$scratch_pid")" = "$scratch_since" ] && continue
    # The marks are read after the owner is seen gone: a process that the
    # owner started had its mark before the owner's end, so it is seen
    # while it lives.
    scratch_marks | grep -F -x -q "EVERCHAT_SCRATCH=$scratch_old" && continue
    rm -rf "$scratch_old"
  done
fi

scratch=$(mktemp -d "$scratch_base/ecm-XXXXXX") || exit 1
trap 'rm -rf "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s %s\n' "$$" "$(scratch_start "$$")" > "$scratch/owner" || exit 1
TMPDIR=$scratch
EVERCHAT_SCRATCH=$scratch
EVERCHAT_MARIADB_TEMPLATES=$scratch/templates
export TMPDIR EVERCHAT_SCRATCH EVERCHAT_MARIADB_TEMPLATES
