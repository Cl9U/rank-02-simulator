"""Set child limits before replacing this process with gcc or the submission."""
import os
import resource
import sys

for limit, soft, hard in (
    (resource.RLIMIT_CORE, 0, 0),
    (resource.RLIMIT_FSIZE, 2**20, 2**20),
    (resource.RLIMIT_CPU, 12, 13),
    (resource.RLIMIT_NOFILE, 128, 128),
):
    resource.setrlimit(limit, (soft, hard))
os.execvp(sys.argv[1], sys.argv[1:])
