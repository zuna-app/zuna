//! Signatures from anyone: whatever comes as a key, a message and a signature, checking
//! it never fails inside, and only a signature someone made holds. The fuzzer can't sign,
//! so whatever it makes that holds would be one of the vectors changed and still holding:
//! another encoding of the same signature, or one that holds for another message or key.
//! Ed25519 alone, which only an update's first signature is, and ML-DSA-65 alone, which
//! only its second is, are held to the same.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zuna_crypto::{hybrid, primitives};
use zuna_crypto_fuzz::hybrid_vectors;

fuzz_target!(|data: &[u8]| {
    let Some((&which, rest)) = data.split_first() else { return };
    // A key of the length its first byte says, the signature of the length the kind's is
    // at the end, and the message between; or thirds, for what has no kind.
    let (public, message, signature) = match rest.first().and_then(|kind| Some((hybrid::public_len(*kind)?, hybrid::signature_len(*kind)?))) {
        Some((key_len, signature_len)) if rest.len() >= key_len + signature_len => {
            let (public, after) = rest.split_at(key_len);
            let (message, signature) = after.split_at(after.len() - signature_len);
            (public, message, signature)
        }
        _ => {
            let third = rest.len() / 3;
            (&rest[..third], &rest[third..2 * third], &rest[2 * third..])
        }
    };
    let holds = match which % 4 {
        0 | 1 => {
            let holds = hybrid::verify(public, message, signature);
            assert_eq!(holds, primitives::verify(public, message, signature));
            holds
        }
        2 => primitives::ed25519_verify(public, message, signature),
        _ => hybrid::ml_dsa65_verify(public, message, signature),
    };
    if holds {
        let made = hybrid_vectors()
            .iter()
            .any(|(p, m, s)| p.as_slice() == public && m.as_slice() == message && s.as_slice() == signature);
        assert!(made, "a signature nobody made holds: key {public:02x?}, message {message:02x?}, signature {signature:02x?}");
    }
});
