//! A key package from anyone, as the server hands one out to add its device: Alice reads
//! whose it is and adds it to her group. Nothing fails inside, and what she can't add
//! leaves her group as it was.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zuna_crypto_fuzz::{fixtures, GROUP};

fuzz_target!(|data: &[u8]| {
    let alice = fixtures().client("alice");
    let _ = alice.key_package_credential(data);
    let _ = alice.key_package_signature_key(data);
    let members = alice.members(GROUP).unwrap().len();
    if alice.commit_changes(GROUP, &[data.to_vec()], &[], None).is_ok() {
        assert_eq!(alice.merge_pending(GROUP).unwrap(), 2);
        assert_eq!(alice.members(GROUP).unwrap().len(), members + 1);
    } else {
        assert!(!alice.has_pending(GROUP).unwrap());
        assert_eq!(alice.members(GROUP).unwrap().len(), members);
    }
});
