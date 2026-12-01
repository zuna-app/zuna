//! The rules a new password is held to, wherever one is chosen: an account's, as it's made,
//! recovered or changed, a password of the device's own, and a backup's. The core rates it
//! (`password_strength`); each view keeps the rating as `(score, words)`.

use crate::format::MIN_PASSWORD;
use crate::i18n::t;

/// What a new password's rating is called, by its score from 0 to 4, as the core words it.
pub fn strength_words(score: u8) -> &'static str {
    match score {
        0 | 1 => t("password.tooEasyToGuess"),
        2 => t("password.couldBeStronger"),
        3 => t("password.good"),
        _ => t("password.strong"),
    }
}

/// Whether a new password may be used: long enough, rated fair or better, and typed the same twice.
pub fn acceptable(password: &str, strength: &(u8, String), confirm: &str) -> bool {
    password.chars().count() >= MIN_PASSWORD && strength.0 >= 2 && confirm == password
}

/// What's said under a new password: how long it has to be until something's typed, then how
/// strong it is, once the core has rated it.
pub fn hint(password: &str, strength: &(u8, String)) -> String {
    if password.is_empty() {
        tr!("settings.security.passwordMinimum", count = MIN_PASSWORD)
    } else if strength.1.is_empty() {
        String::new()
    } else {
        strength_words(strength.0).to_string()
    }
}

/// What's said under the password typed again, once it stops matching the first.
pub fn mismatch(password: &str, confirm: &str) -> Option<String> {
    (!confirm.is_empty() && !password.starts_with(confirm)).then(|| t("common.passwordsDontMatch").to_string())
}
