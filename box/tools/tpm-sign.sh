#!/bin/sh
# Signs a file with the machine's non-exportable receipt key (RSA-2048, RSASSA, SHA-256) and writes the
# raw 256-byte signature. Run on the machine that holds the TPM.
#   KEY_DIR   directory with rcpt.pub and rcpt.priv (TPM2B_PUBLIC and the wrapped private blob)
#   usage     tpm-sign.sh <message-file> <signature-out-file>
set -eu
KEY_DIR="${KEY_DIR:-$HOME/work/act}"
msg="$1"; out="$2"
work="$(mktemp -d)"
trap 'tpm2_flushcontext -t >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
tpm2_createprimary -C o -c "$work/primary.ctx" >/dev/null
tpm2_load -C "$work/primary.ctx" -u "$KEY_DIR/rcpt.pub" -r "$KEY_DIR/rcpt.priv" -c "$work/key.ctx" >/dev/null
tpm2_sign -c "$work/key.ctx" -g sha256 -s rsassa -f plain -o "$out" "$msg"
