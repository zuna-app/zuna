//! A welcome from anyone, for Carol, who holds the key package it was meant for. Nothing
//! fails inside, and a welcome she takes is for the group she was told it's for.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zuna_crypto_fuzz::{fixtures, GROUP};

fuzz_target!(|data: &[u8]| {
    let carol = fixtures().client("carol");
    if let Ok((id, epoch)) = carol.join_from_welcome(data, GROUP) {
        assert_eq!(id, GROUP);
        assert_eq!(carol.epoch(GROUP).unwrap(), epoch);
    }
});
