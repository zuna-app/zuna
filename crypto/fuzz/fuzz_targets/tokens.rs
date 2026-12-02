//! A server's answer to tokens asked for: whatever it sends as the evaluated elements, the
//! proof and its key, unblinding never fails inside, and gives one output a token, or none.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zuna_crypto::primitives::{self, TOKEN_OUTPUT_LEN, TOKEN_PROOF_LEN};
use zuna_crypto_fuzz::fixtures;

fuzz_target!(|data: &[u8]| {
    // The key last, the proof before it, and whatever's left the elements.
    let Some(split) = data.len().checked_sub(TOKEN_PROOF_LEN + 32) else { return };
    let (evaluated, rest) = data.split_at(split);
    let (proof, public) = rest.split_at(TOKEN_PROOF_LEN);
    if let Ok(outputs) = primitives::token_finalize(fixtures().get("tokens.blinds"), evaluated, proof, public) {
        assert_eq!(outputs.len(), 2 * TOKEN_OUTPUT_LEN);
    }
});
