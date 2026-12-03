#!/bin/sh
# Shared by the TPM tools. Creating the owner primary key is the slow step (RSA key generation inside the chip,
# about 7 s on the Nuvoton), so it is created once and kept at a persistent handle. The primary is derived from
# the chip's owner seed with a fixed template, so the persistent copy is the same key the transient one would be:
# a receipt key made under either loads under both.
PRIMARY_HANDLE="${PRIMARY_HANDLE:-0x81010010}"

ensure_primary() {
  if ! tpm2_readpublic -c "$PRIMARY_HANDLE" >/dev/null 2>&1; then
    tpm2_createprimary -C o -c "$1/primary.ctx" >/dev/null
    tpm2_evictcontrol -C o -c "$1/primary.ctx" "$PRIMARY_HANDLE" >/dev/null
  fi
}
