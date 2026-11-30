//! The icons and fonts, built into the program.

use std::borrow::Cow;

use gpui::{App, AssetSource, Result, SharedString};

include!(concat!(env!("OUT_DIR"), "/icons.rs"));

pub struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        Ok(ICONS.iter().find(|(name, _)| *name == path).map(|(_, bytes)| Cow::Borrowed(*bytes)))
    }

    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        Ok(ICONS.iter().filter(|(name, _)| name.starts_with(path)).map(|(name, _)| SharedString::from(*name)).collect())
    }
}

/// Whether the app carries a Lucide icon of this name, as a plugin's view may name one.
pub fn has_icon(name: &str) -> bool {
    static_icon(name).is_some()
}

/// The app's own copy of an icon's name, for what keeps names as `&'static str`, such as menus.
pub fn static_icon(name: &str) -> Option<&'static str> {
    if name.len() > 40 || !name.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-') {
        return None;
    }
    ICONS.iter().find_map(|(path, _)| path.strip_prefix("icons/").and_then(|rest| rest.strip_suffix(".svg")).filter(|stem| *stem == name))
}

pub(crate) const FONTS: &[&[u8]] = &[
    include_bytes!("../assets/fonts/Inter-Regular.ttf"),
    include_bytes!("../assets/fonts/Inter-Medium.ttf"),
    include_bytes!("../assets/fonts/Inter-SemiBold.ttf"),
    include_bytes!("../assets/fonts/Inter-Bold.ttf"),
    include_bytes!("../assets/fonts/Inter-Italic.ttf"),
    include_bytes!("../assets/fonts/Inter-MediumItalic.ttf"),
    include_bytes!("../assets/fonts/Inter-SemiBoldItalic.ttf"),
    include_bytes!("../assets/fonts/Inter-BoldItalic.ttf"),
    include_bytes!("../assets/fonts/JetBrainsMono-Regular.ttf"),
    include_bytes!("../assets/fonts/JetBrainsMono-Medium.ttf"),
    include_bytes!("../assets/fonts/JetBrainsMono-Bold.ttf"),
];

/// Twemoji, for the emoji Windows 10's Segoe UI Emoji lacks (`theme::font`). It's COLR version 0,
/// the one color format GPUI draws on Windows.
#[cfg(windows)]
pub(crate) const EMOJI: &[&[u8]] = &[include_bytes!("../assets/fonts/TwemojiMozilla.ttf")];
#[cfg(not(windows))]
pub(crate) const EMOJI: &[&[u8]] = &[];

pub fn load_fonts(cx: &mut App) {
    let fonts = FONTS.iter().chain(EMOJI).map(|bytes| Cow::Borrowed(*bytes)).collect();
    if let Err(error) = cx.text_system().add_fonts(fonts) {
        log::error!("the fonts didn't load: {error}");
    }
}
