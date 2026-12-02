//! Makes the fixtures the targets start from, and their seeds: two members of a group,
//! someone about to be added, a commit, welcome, group info and key package as they
//! really are, a token as a server answers one, and what's sealed every way the core
//! seals. Run again only when the core's formats change, as each run's are new.

use std::collections::BTreeMap;
use std::path::Path;

use voprf::Group as _;
use zuna_crypto::{mls::MlsClient, primitives};
use zuna_crypto_fuzz::*;

/// A client with all it has stored, as it would be read back.
struct Party {
    name: &'static str,
    public: Vec<u8>,
    secret: Vec<u8>,
    client: MlsClient,
    state: BTreeMap<Vec<u8>, Vec<u8>>,
}

impl Party {
    fn new(name: &'static str) -> Self {
        let (public, secret) = primitives::signing_keygen().unwrap();
        let client = MlsClient::new(public.clone(), secret.clone(), name.as_bytes().to_vec(), vec![]);
        Self { name, public, secret, client, state: BTreeMap::new() }
    }

    fn save(&mut self, blobs: &mut BTreeMap<String, Vec<u8>>) {
        let changes = self.client.take_changes();
        self.state.extend(changes.set);
        for key in changes.deleted {
            self.state.remove(&key);
        }
        blobs.insert(format!("{}.public", self.name), self.public.clone());
        blobs.insert(format!("{}.secret", self.name), self.secret.clone());
        blobs.insert(format!("{}.state", self.name), encode_state(&self.state));
    }
}

fn seed(target: &str, name: &str, data: &[u8]) {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("seeds").join(target);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(name), data).unwrap();
}

fn main() {
    let mut blobs = BTreeMap::new();

    // Alice makes the group and adds Bob, then each is saved as they are at its first epoch.
    let mut alice = Party::new("alice");
    let mut bob = Party::new("bob");
    alice.client.create_group(GROUP, None).unwrap();
    let kp = bob.client.generate_key_package(false).unwrap();
    let pending = alice.client.commit_changes(GROUP, &[kp], &[], None).unwrap();
    alice.client.merge_pending(GROUP).unwrap();
    bob.client.join_from_welcome(&pending.welcome.unwrap(), GROUP).unwrap();
    alice.save(&mut blobs);
    bob.save(&mut blobs);

    // Carol's key package, which she holds the secrets of.
    let mut carol = Party::new("carol");
    let carol_kp = carol.client.generate_key_package(false).unwrap();
    carol.save(&mut blobs);
    seed("mls_key_package", "carol", &carol_kp);
    seed("mls_key_package", "last-resort", &Party::new("dave").client.generate_key_package(true).unwrap());

    // What Alice could send next, each from the state saved: Carol added, which Bob and
    // Carol would read, a commit that only renews Alice's keys, and one with a roster.
    seed("mls_group_info", "export", &alice.client.export_group_info(GROUP).unwrap());
    let added = alice.client.commit_changes(GROUP, &[carol_kp], &[], None).unwrap();
    seed("mls_commit", "add", &added.commit);
    seed("mls_welcome", "add", &added.welcome.unwrap());
    if let Some(info) = added.group_info {
        seed("mls_group_info", "after-add", &info);
    }
    alice.client.clear_pending(GROUP).unwrap();
    seed("mls_commit", "update", &alice.client.commit_changes(GROUP, &[], &[], None).unwrap().commit);
    alice.client.clear_pending(GROUP).unwrap();
    let roster = alice.client.commit_changes(GROUP, &[], &[1], Some(b"a roster")).unwrap();
    seed("mls_commit", "remove-with-roster", &roster.commit);

    // What's sealed, each way.
    let (hpke_public, hpke_secret) = primitives::hpke_keygen().unwrap();
    blobs.insert("hpke.secret".into(), hpke_secret);
    seed("open", "hpke", &[&[0u8][..], &primitives::hpke_seal(&hpke_public, INFO, AAD, PLAINTEXT).unwrap()].concat());
    seed("open", "aead", &[&[1u8][..], &primitives::aead_seal(&AEAD_KEY, PLAINTEXT, AAD).unwrap()].concat());
    seed("open", "stream", &[&[2u8, 0][..], &primitives::stream_seal(&STREAM_KEY, &STREAM_PREFIX, 0, false, PLAINTEXT).unwrap()].concat());
    seed("open", "stream-last", &[&[2u8, 1][..], &primitives::stream_seal(&STREAM_KEY, &STREAM_PREFIX, 0, true, PLAINTEXT).unwrap()].concat());

    // Two tokens asked for, and a server's answer, as evaluated elements, a proof and its key.
    type Suite = voprf::Ristretto255;
    let rng = &mut rand_core::OsRng;
    let server = voprf::VoprfServer::<Suite>::new(rng).unwrap();
    let mut blinds = Vec::new();
    let mut messages = Vec::new();
    for i in 0..2u8 {
        let input = [i; 32];
        let blinded = voprf::VoprfClient::<Suite>::blind(&input, rng).unwrap();
        blinds.extend_from_slice(&input);
        blinds.extend_from_slice(&blinded.state.serialize());
        messages.push(blinded.message);
    }
    let prepared = server.batch_blind_evaluate_prepare(messages.iter()).collect::<Vec<_>>();
    let answer = server.batch_blind_evaluate_finish(rng, messages.iter(), &prepared).unwrap();
    let mut evaluated = Vec::new();
    for message in answer.messages {
        evaluated.extend_from_slice(&message.serialize());
    }
    blobs.insert("tokens.blinds".into(), blinds);
    let public = voprf::Ristretto255::serialize_elem(server.get_public_key());
    seed("tokens", "answer", &[evaluated, answer.proof.serialize().to_vec(), public.to_vec()].concat());

    for (i, (public, message, signature)) in hybrid_vectors().iter().enumerate() {
        seed("verify", &format!("vector-{i}"), &[&[0u8][..], public, message, signature].concat());
    }

    std::fs::write(FIXTURES, Fixtures::write(&blobs)).unwrap();
}
