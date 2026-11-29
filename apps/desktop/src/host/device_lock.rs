//! A password of this device's own, which the person may turn on: with it, the device key is on
//! disk only sealed with a key made from the password, and the app asks for it each time it
//! starts (docs/DEVICE_LOCK_PLAN.md). It's no account's password, and the core is given nothing
//! of it.
//!
//! The lock is `{ version: 1, salt, memory, iterations, sealed }`, as JSON, and is itself sealed by
//! the system as the device key was (`device_key::seal`), so opening it takes the system's
//! password and the device's. While there's a lock there's no `device-key.sealed` or
//! `device-key.bin`, and no item of the device key's in the system's keyring.

use std::path::Path;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use super::device_key::{self, DEVICE_KEY, DEVICE_LOCK};

/// What the lock is kept as in the data folder: `device-lock.sealed`, or `.bin` where the system won't seal it.
pub const NAME: &str = "device-lock";
/// What the device key is kept as without a lock, as `device_key::load` keeps it.
const KEY_NAME: &str = "device-key";
/// HKDF's info for the key the device key is sealed with, and the seal's authenticated data.
pub const CONTEXT: &[u8] = b"zuna/local/device-password/v1";
/// Argon2id's cost, an account's password's (`DEFAULT_KDF` in the core): 64 MiB, in KiB, and 3 passes, in one lane.
pub const MEMORY: u32 = 64 << 10;
pub const ITERATIONS: u32 = 3;
/// What a lock may ask for: a changed file can't weaken the next password, nor make the app run out
/// of memory. The ceiling is the core's (`MAX_KDF_MEMORY`, `MAX_KDF_ITERATIONS`).
const MIN_MEMORY: u32 = 32 << 10;
const MAX_MEMORY: u32 = 1 << 20;
const MIN_ITERATIONS: u32 = 2;
const MAX_ITERATIONS: u32 = 16;
const SALT_LEN: usize = 16;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Lock {
    pub version: u32,
    #[serde(with = "base64_bytes")]
    pub salt: Vec<u8>,
    /// Argon2id's memory, in KiB.
    pub memory: u32,
    pub iterations: u32,
    /// The device key under XChaCha20-Poly1305: its nonce, then the ciphertext and tag.
    #[serde(with = "base64_bytes")]
    pub sealed: Vec<u8>,
}

#[derive(Debug, PartialEq)]
pub enum Refusal {
    /// The password doesn't open it.
    WrongPassword,
    /// The lock asks for what no lock of the app's would, or isn't one at all.
    Unreadable,
}

/// The key a password seals the device key with: `HKDF-SHA-256(Argon2id(NFKC(password), salt), "", CONTEXT)`.
pub fn sealing_key(password: &str, salt: &[u8], memory: u32, iterations: u32) -> Result<Vec<u8>, String> {
    let normalized: String = password.nfkc().collect();
    let master = zuna_crypto::primitives::argon2id(normalized.as_bytes(), salt, memory, iterations, 1, 32).map_err(|error| error.to_string())?;
    zuna_crypto::primitives::hkdf_sha256(&master, &[], CONTEXT, 32).map_err(|error| error.to_string())
}

/// A new lock for the device key, with a salt of its own: changing the password is a new lock for the same key.
pub fn make(password: &str, device_key: &[u8]) -> Result<Lock, String> {
    let salt = zuna_crypto::primitives::random_bytes(SALT_LEN).map_err(|error| error.to_string())?;
    let key = sealing_key(password, &salt, MEMORY, ITERATIONS)?;
    let sealed = zuna_crypto::primitives::aead_seal(&key, device_key, CONTEXT).map_err(|error| error.to_string())?;
    Ok(Lock { version: 1, salt, memory: MEMORY, iterations: ITERATIONS, sealed })
}

/// The device key, if the password opens the lock. It takes as long as Argon2id does, so run it off the main thread.
pub fn open(lock: &Lock, password: &str) -> Result<Vec<u8>, Refusal> {
    if lock.version != 1 || lock.salt.len() != SALT_LEN || !(MIN_MEMORY..=MAX_MEMORY).contains(&lock.memory) || !(MIN_ITERATIONS..=MAX_ITERATIONS).contains(&lock.iterations) {
        return Err(Refusal::Unreadable);
    }
    let key = sealing_key(password, &lock.salt, lock.memory, lock.iterations).map_err(|_| Refusal::Unreadable)?;
    zuna_crypto::primitives::aead_open(&key, &lock.sealed, CONTEXT).map_err(|_| Refusal::WrongPassword)
}

/// Whether a lock is kept in the data folder, whether or not it can be read.
pub fn present(dir: &Path) -> bool {
    dir.join(format!("{NAME}.sealed")).exists() || dir.join(format!("{NAME}.bin")).exists()
}

/// The lock kept in the data folder, if there is one. A start that finds the device key beside it,
/// as a crash between writing the lock and removing the key leaves, keeps the lock and removes the key.
pub fn load(dir: &Path) -> std::io::Result<Option<Lock>> {
    if !present(dir) {
        return Ok(None);
    }
    let bytes = device_key::unseal(dir, NAME, DEVICE_LOCK).ok_or_else(|| std::io::Error::other(device_key::unseal_failed()))?;
    let lock: Lock = serde_json::from_slice(&bytes).map_err(|_| std::io::Error::other(crate::i18n::t("onboarding.deviceLock.unreadable")))?;
    device_key::forget(dir, KEY_NAME, DEVICE_KEY);
    Ok(Some(lock))
}

/// Locks the device key with a password, or changes the password of a lock already there: the new
/// lock is written before the key, or the old lock, goes, so a crash between leaves both and never neither.
pub fn set(dir: &Path, password: &str, device_key: &[u8]) -> std::io::Result<Lock> {
    let lock = make(password, device_key).map_err(std::io::Error::other)?;
    let json = serde_json::to_vec(&lock).map_err(std::io::Error::other)?;
    device_key::seal(dir, NAME, DEVICE_LOCK, &json)?;
    device_key::forget(dir, KEY_NAME, DEVICE_KEY);
    Ok(lock)
}

/// Turns the lock off: the device key is kept as it was before, by the system, and then the lock
/// goes. Whether the system sealed the key, as `DeviceKey::protected` says.
pub fn remove(dir: &Path, device_key: &[u8]) -> std::io::Result<bool> {
    let protected = device_key::seal(dir, KEY_NAME, DEVICE_KEY, device_key)?;
    device_key::forget(dir, NAME, DEVICE_LOCK);
    Ok(protected)
}

mod base64_bytes {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&STANDARD.encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
        STANDARD.decode(String::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// What erasing leaves in the data folder: the app's settings, the proxy's password, which
/// connecting again needs, the lock that keeps a second copy of the app from starting, and
/// updates downloaded, which hold nothing of anyone's.
const KEPT: &[&str] = &["settings.json", "proxy-password.sealed", "proxy-password.bin", "running.lock", "updates"];

/// Erases everything of this device's but what `KEPT` names, for a password that's forgotten:
/// the servers' databases, the lock, the linked Telegram account and its key, the plugins'
/// records and data, the cache. What the system kept for them goes from it too.
pub fn erase(dir: &Path) {
    device_key::forget(dir, NAME, DEVICE_LOCK);
    device_key::forget(dir, KEY_NAME, DEVICE_KEY);
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if KEPT.iter().any(|kept| name == *kept) {
            continue;
        }
        let path = entry.path();
        let removed = if entry.file_type().is_ok_and(|kind| kind.is_dir()) { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
        if let Err(error) = removed {
            log::warn!("{} wasn't erased: {error}", path.display());
        }
    }
    // The core, started already, made its folders as it started, and opens what's in them as it boots.
    std::fs::create_dir_all(dir.join("db")).ok();
    std::fs::create_dir_all(super::cache_in(dir).join("files")).ok();
}
