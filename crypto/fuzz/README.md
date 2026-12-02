# Fuzzing the crypto core

cargo-fuzz targets for what the crypto core is handed by others: what a device opens,
verifies and joins from. Each starts from fixtures made once from the core itself, so a
finding happens again on any run and any machine.

| Target | What it's handed | What must hold |
|---|---|---|
| `verify` | A key, a message and a signature, for the hybrid, Ed25519 or ML-DSA-65 check | Nothing panics; a signature that checks out is one of the shared vectors in `../src/testdata`, byte for byte, and the hybrid check agrees with `primitives::verify` |
| `open` | Sealed bytes for HPKE, the AEAD or the stream | Whatever opens is what was sealed |
| `tokens` | A server's answer to blinded tokens: evaluations, proof and key | Nothing panics; what's taken is a whole set of tokens |
| `mls_commit` | A commit, for a member at epoch 1 | One that's taken moves the epoch on by one |
| `mls_welcome` | A welcome, for someone with a key package in it | One that's taken joins the fixtures' group and no other |
| `mls_group_info` | A group info, to join from outside | One that isn't taken leaves no group behind |
| `mls_key_package` | Someone's key package, to add them | One that's taken adds one member, one that isn't leaves no commit pending |

## Running

It needs a nightly Rust and cargo-fuzz, which builds with libFuzzer and the address sanitizer:

```bash
rustup toolchain install nightly
cargo install cargo-fuzz
```

Then in `crypto`, one target at a time, from the seeds (the inputs the fixtures were made with)
into a corpus of its own, which stays on this machine:

```bash
cargo +nightly fuzz run -O verify fuzz/corpus/verify fuzz/seeds/verify -- -max_total_time=600
```

A crash, a leak or an input slower than libFuzzer's limit is written to `artifacts/<target>/`,
and `cargo +nightly fuzz run <target> <file>` runs it again. Don't commit one until its fault
is fixed, then add it to `seeds/<target>/`, where it's run from then on.

## The fixtures

`fixtures/fixtures.bin` holds the members of a group with all they had stored, someone about
to join, the blinds of a token request and the secrets things were sealed with, and `seeds/`
the commits, welcomes, group infos, key packages, answers and sealed bytes made with them.
Make both again, in `crypto/fuzz`, only when the core's formats change, as each run makes new
keys, which leave a crash's input kept in `seeds/` reaching less far:

```bash
cargo run --example fixtures
```

The crate is a workspace of its own, so that nothing of libFuzzer reaches the core or its
lockfile, and the release script, which keeps every crate's version, leaves it at 0.0.0.
