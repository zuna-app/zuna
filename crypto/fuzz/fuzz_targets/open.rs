//! What's sealed, from anyone: HPKE as a grant or a key is sealed to a device, an AEAD
//! as vault items are, and STREAM as a file's chunks are. Opening never fails inside, and
//! nothing opens but what was sealed, to exactly what was sealed.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zuna_crypto::primitives;
use zuna_crypto_fuzz::*;

fuzz_target!(|data: &[u8]| {
    let Some((&which, sealed)) = data.split_first() else { return };
    let opened = match which % 3 {
        0 => primitives::hpke_open(fixtures().get("hpke.secret"), INFO, AAD, sealed),
        1 => primitives::aead_open(&AEAD_KEY, sealed, AAD),
        _ => {
            let Some((&last, sealed)) = sealed.split_first() else { return };
            primitives::stream_open(&STREAM_KEY, &STREAM_PREFIX, 0, last & 1 == 1, sealed)
        }
    };
    if let Ok(plain) = opened {
        assert_eq!(plain, PLAINTEXT, "{sealed:02x?} opened to something never sealed");
    }
});
