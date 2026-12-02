//! A group info from anyone, which a new device joins by: Dave, who's in nothing, joins
//! from it. Nothing fails inside, and a join gives a commit for the group it was asked for.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zuna_crypto::{mls::MlsClient, primitives};
use zuna_crypto_fuzz::GROUP;

fuzz_target!(|data: &[u8]| {
    let (public, secret) = primitives::signing_keygen().unwrap();
    let dave = MlsClient::new(public, secret, b"dave".to_vec(), vec![]);
    if let Ok((commit, epoch)) = dave.join_external(GROUP, data) {
        assert!(!commit.is_empty());
        assert_eq!(dave.epoch(GROUP).unwrap(), epoch);
    } else {
        assert!(!dave.has_group(GROUP).unwrap(), "a join that failed left a group behind");
    }
});
