#!/usr/bin/env python3
"""Mutation check: break one trust or money check at a time and require the test suite to go red.
usage: mutate.py <source-file> <test-contract-name> <mutations.json> [test command]
Without a test command the Foundry suite named by <test-contract-name> is run; with one (for example
"node --import tsx --test box/test/receipts.test.ts") that command is run instead and must exit non-zero to kill.
Each mutation is {"name": ..., "old": exact text, "new": replacement}. The file is restored afterwards."""
import json, subprocess, sys, shutil

src, suite, spec = sys.argv[1:4]
cmd = sys.argv[4].split() if len(sys.argv) > 4 else None
original = open(src).read()
survived = []
try:
    for m in json.load(open(spec)):
        if original.count(m["old"]) != 1:
            print(f'SKIP   {m["name"]}: pattern occurs {original.count(m["old"])} times'); survived.append(m["name"]); continue
        open(src, "w").write(original.replace(m["old"], m["new"]))
        r = subprocess.run(cmd or ["forge", "test", "--match-contract", suite, "-q"], capture_output=True, text=True)
        killed = r.returncode != 0
        print(("KILLED " if killed else "SURVIVED ") + m["name"])
        if not killed: survived.append(m["name"])
finally:
    open(src, "w").write(original)
print("survivors:", survived or "none")
sys.exit(1 if survived else 0)
