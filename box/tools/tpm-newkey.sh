#!/bin/sh
# Creates another non-exportable receipt key (RSA-2048, RSASSA, SHA-256) inside the same TPM and prints its
# TPMT_PUBLIC as hex (the public area without the size prefix). Used to show that a second key from the same
# chip cannot escape the pledge registry.
#   usage  tpm-newkey.sh <key-dir>
set -eu
dir="$1"
mkdir -p "$dir"
work="$(mktemp -d)"
trap 'tpm2_flushcontext -t >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
tpm2_createprimary -C o -c "$work/primary.ctx" >/dev/null
tpm2_create -C "$work/primary.ctx" -g sha256 -G rsa2048:rsassa:null \
  -a "fixedtpm|fixedparent|sensitivedataorigin|userwithauth|sign" \
  -u "$dir/rcpt.pub" -r "$dir/rcpt.priv" >/dev/null
tail -c +3 "$dir/rcpt.pub" | od -An -v -tx1 | tr -d ' \n'
