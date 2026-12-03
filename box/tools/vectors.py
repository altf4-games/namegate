#!/usr/bin/env python3
"""Builds the messages the receipt key signs for the TpmTrust tests, byte for byte as the contract does.

usage: vectors.py <out-dir>
Writes pledge.bin, batch0.bin and batch1.bin plus ids.json. The contract address and chain id are fixed
test values; box/test/TpmTrust.t.sol deploys at the same address on the same chain id.
"""
import hashlib, json, sys, pathlib

TRUST = bytes.fromhex("5000000000000000000000000000000000000001")
BOND = bytes.fromhex("7000000000000000000000000000000000000002")
CHAIN_ID = 296

out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
cert = pathlib.Path(__file__).resolve().parent.parent / "test" / "data" / "ek.hex"
der = bytes.fromhex(cert.read_text().strip())
i = der.index(bytes.fromhex("0282010100")) + 5
ek_hash = hashlib.sha256(der[i:i + 256]).digest()

def u256(n): return n.to_bytes(32, "big")

pledge = b"BOXBOND-PLEDGE" + TRUST + u256(CHAIN_ID) + ek_hash + BOND
roots = [hashlib.sha256(b"box bond test batch %d" % n).digest() for n in (0, 1)]
totals = [500_000_000, 125_000_000]
batches = [b"BOXBOND-BATCH" + TRUST + u256(CHAIN_ID) + ek_hash + u256(n) + roots[n] + u256(totals[n]) for n in (0, 1)]

(out / "pledge.bin").write_bytes(pledge)
for n, b in enumerate(batches): (out / f"batch{n}.bin").write_bytes(b)
(out / "ids.json").write_text(json.dumps({
    "ekHash": "0x" + ek_hash.hex(),
    "roots": ["0x" + r.hex() for r in roots],
    "totals": totals,
}, indent=1))
print("ekHash", ek_hash.hex())
