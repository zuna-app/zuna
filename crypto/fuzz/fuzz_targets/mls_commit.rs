//! A commit from anyone, as the server hands it to a member: Bob, at the group's first
//! epoch, reads it. Nothing fails inside, and what he takes moves him on by one epoch.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zuna_crypto_fuzz::{fixtures, GROUP};

fuzz_target!(|data: &[u8]| {
    let bob = fixtures().client("bob");
    let before = bob.epoch(GROUP).unwrap();
    if let Ok(processed) = bob.process_commit(GROUP, data) {
        assert_eq!(processed.epoch, before + 1);
        assert_eq!(bob.epoch(GROUP).unwrap(), before + 1);
    }
});
