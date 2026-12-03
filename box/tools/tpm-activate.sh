#!/bin/sh
# Releases the secret of a credential on the machine that holds the TPM: TPM2_ActivateCredential with the
# endorsement key (authorised by a PolicySecret(endorsement) session) and the non-exportable receipt key.
# Only this chip can do it, and only with that exact receipt key loaded.
#   KEY_DIR   directory with rcpt.pub and rcpt.priv
#   usage     tpm-activate.sh <credential-file> <secret-out-file>
set -eu
KEY_DIR="${KEY_DIR:-$HOME/work/act}"
cred="$1"; out="$2"
work="$(mktemp -d)"
trap 'tpm2_flushcontext -t >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
tpm2_createprimary -C o -c "$work/primary.ctx" >/dev/null
tpm2_load -C "$work/primary.ctx" -u "$KEY_DIR/rcpt.pub" -r "$KEY_DIR/rcpt.priv" -c "$work/key.ctx" >/dev/null
tpm2_createek -c "$work/ek.ctx" -G rsa >/dev/null
tpm2_startauthsession --policy-session -S "$work/sess.ctx" >/dev/null
tpm2_policysecret -S "$work/sess.ctx" -c e >/dev/null
tpm2_activatecredential -c "$work/key.ctx" -C "$work/ek.ctx" -i "$cred" -o "$out" -P "session:$work/sess.ctx"
