"""Set child limits before replacing this process with gcc or the submission.

Usage: limits.py [--memory BYTES] command [args...]
"""
import os
import resource
import sys

# RLIMIT_NPROC counts every thread the user owns, not only this process's children,
# so the cap is relative to what is already running. 64 leaves room for gcc's
# driver, cc1, as and ld while stopping a fork bomb quickly.
PROCESS_HEADROOM = 64


def user_threads():
    uid = os.getuid()
    total = 0
    for entry in os.scandir("/proc"):
        if not entry.name.isdigit():
            continue
        try:
            if entry.stat().st_uid == uid:
                total += len(os.listdir(f"/proc/{entry.name}/task"))
        except OSError:
            continue
    return total


args = sys.argv[1:]
memory = None
if args[:1] == ["--memory"]:
    memory, args = int(args[1]), args[2:]

limits = [
    (resource.RLIMIT_CORE, 0),
    (resource.RLIMIT_FSIZE, 2**20),
    (resource.RLIMIT_NOFILE, 128),
]
if memory:
    limits.append((resource.RLIMIT_AS, memory))
for limit, value in limits:
    resource.setrlimit(limit, (value, value))
resource.setrlimit(resource.RLIMIT_CPU, (12, 13))

_, hard = resource.getrlimit(resource.RLIMIT_NPROC)
nproc = user_threads() + PROCESS_HEADROOM
if hard != resource.RLIM_INFINITY:
    nproc = min(nproc, hard)
resource.setrlimit(resource.RLIMIT_NPROC, (nproc, nproc))

os.execvp(args[0], args)
