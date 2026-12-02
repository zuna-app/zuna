//! What the fuzz targets share: the fixtures they start from, made once by
//! `cargo run --example fixtures` (README.md), so that nothing a target starts from is
//! random, and whatever it finds happens again on another run, and on another machine.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use zuna_crypto::mls::MlsClient;

/// The group every client in the fixtures is in.
pub const GROUP: &[u8] = b"0123456789abcdef";

/// What every sealed thing in the fixtures holds, which is all that may come out of one.
pub const PLAINTEXT: &[u8] = b"what was sealed";
pub const INFO: &[u8] = b"zuna/fuzz/info";
pub const AAD: &[u8] = b"zuna/fuzz/aad";
pub const AEAD_KEY: [u8; 32] = [7; 32];
pub const STREAM_KEY: [u8; 32] = [9; 32];
pub const STREAM_PREFIX: [u8; 15] = [3; 15];

/// Named blobs: for each, a u16 name length, the name, a u32 length and the bytes.
pub struct Fixtures(BTreeMap<String, Vec<u8>>);

fn take<'a>(data: &mut &'a [u8], n: usize) -> &'a [u8] {
    let (head, rest) = data.split_at(n);
    *data = rest;
    head
}

fn length(data: &mut &[u8], bytes: usize) -> usize {
    take(data, bytes).iter().fold(0, |n, b| n << 8 | *b as usize)
}

fn put(out: &mut Vec<u8>, bytes: usize, data: &[u8]) {
    out.extend_from_slice(&data.len().to_be_bytes()[8 - bytes..]);
    out.extend_from_slice(data);
}

impl Fixtures {
    pub fn parse(mut data: &[u8]) -> Self {
        let mut blobs = BTreeMap::new();
        while !data.is_empty() {
            let name_len = length(&mut data, 2);
            let name = String::from_utf8(take(&mut data, name_len).to_vec()).unwrap();
            let len = length(&mut data, 4);
            blobs.insert(name, take(&mut data, len).to_vec());
        }
        Self(blobs)
    }

    pub fn write(blobs: &BTreeMap<String, Vec<u8>>) -> Vec<u8> {
        let mut out = Vec::new();
        for (name, data) in blobs {
            put(&mut out, 2, name.as_bytes());
            put(&mut out, 4, data);
        }
        out
    }

    pub fn get(&self, name: &str) -> &[u8] {
        self.0.get(name).unwrap_or_else(|| panic!("the fixtures have no {name}: make them again"))
    }

    /// A client as it was when the fixtures were made, its credential its name.
    pub fn client(&self, name: &str) -> MlsClient {
        MlsClient::new(
            self.get(&format!("{name}.public")).to_vec(),
            self.get(&format!("{name}.secret")).to_vec(),
            name.as_bytes().to_vec(),
            decode_state(self.get(&format!("{name}.state"))),
        )
    }
}

/// A client's storage, its keys and values one after the other.
pub fn encode_state(state: &BTreeMap<Vec<u8>, Vec<u8>>) -> Vec<u8> {
    let mut out = Vec::new();
    for (key, value) in state {
        put(&mut out, 4, key);
        put(&mut out, 4, value);
    }
    out
}

pub fn decode_state(mut data: &[u8]) -> Vec<(Vec<u8>, Vec<u8>)> {
    let mut entries = Vec::new();
    while !data.is_empty() {
        let key_len = length(&mut data, 4);
        let key = take(&mut data, key_len).to_vec();
        let value_len = length(&mut data, 4);
        entries.push((key, take(&mut data, value_len).to_vec()));
    }
    entries
}

pub const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/fixtures.bin");

pub fn fixtures() -> &'static Fixtures {
    static LOADED: OnceLock<Fixtures> = OnceLock::new();
    LOADED.get_or_init(|| {
        Fixtures::parse(&std::fs::read(FIXTURES).expect("no fixtures: cargo run --example fixtures in crypto/fuzz"))
    })
}

/// The hybrid vectors the core and the server are checked with, as (public, message, signature).
pub fn hybrid_vectors() -> &'static [(Vec<u8>, Vec<u8>, Vec<u8>)] {
    static LOADED: OnceLock<Vec<(Vec<u8>, Vec<u8>, Vec<u8>)>> = OnceLock::new();
    LOADED.get_or_init(|| {
        let mut vectors = Vec::new();
        for file in ["hybrid-rust.json", "hybrid-go.json"] {
            let path = format!("{}/../src/testdata/{file}", env!("CARGO_MANIFEST_DIR"));
            let json: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            for v in json["vectors"].as_array().unwrap() {
                let field = |name: &str| unhex(v[name].as_str().unwrap());
                vectors.push((field("public"), field("message"), field("signature")));
            }
        }
        vectors
    })
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}
