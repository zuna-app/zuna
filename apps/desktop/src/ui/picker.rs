//! Emoji and the server's emotes, in a panel above what opened it
//! (packages/ui/src/features/chat/EmotePicker.tsx), or on the linked Telegram account, emoji and
//! the account's own stickers.

use std::rc::Rc;

use gpui::{
    AnyElement, App, Context, Entity, FontWeight, IntoElement, ParentElement, Pixels, Point, Render, SharedString, Styled, Subscription, Window,
    anchored, deferred, div, img, prelude::*, px,
};
use gpui::Focusable as _;

use super::components::*;
use super::motion::{Edge, Enter, Motion};
use super::scrollbar::{Scrolls, gutter, scroll_handle, scrollbar};
use super::text_input::{InputEvent, TextInput};
use crate::emoji_data::EMOJI_CATEGORIES;
use crate::i18n::t;
use crate::models::Emote;
use crate::state::store;
use crate::theme::{RADIUS_L, RADIUS_M, RADIUS_S};

const WIDTH: f32 = 352.;
const HEIGHT: f32 = 420.;
/// How tall a row of emotes is, as `.emote-grid`'s cells.
const EMOTE_ROW: f32 = 53.;
/// How tall a row of emoji is, and a category's name above them.
const EMOJI_ROW: f32 = 36.;
const EMOJI_LABEL: f32 = 30.;
/// How far past what's seen a grid is built, as `EmotePicker`'s emotes wait until they're this
/// close to being seen.
const NEAR: f32 = 300.;

/// An emoji category's name in the person's language. The list is written from the web's
/// (emoji_data.rs), whose names are English.
fn category_label(label: &'static str) -> &'static str {
    match label {
        "Smileys" => t("emoji.category.smileys"),
        "People" => t("emoji.category.people"),
        "Hearts" => t("emoji.category.hearts"),
        "Nature" => t("emoji.category.nature"),
        "Food" => t("emoji.category.food"),
        "Activity" => t("emoji.category.activity"),
        "Objects" => t("emoji.category.objects"),
        "Symbols" => t("emoji.category.symbols"),
        other => other,
    }
}

/// An emoji without its variation selectors, as the core matches a Telegram reaction.
fn bare(emoji: &str) -> String {
    emoji.replace('\u{fe0f}', "")
}

/// The place of rows not built, which keeps the rest where they'd be.
fn space(height: f32) -> AnyElement {
    div().flex_none().h(px(height)).into_any_element()
}

/// Back to the grid's top, for another tab or search: the rows built follow where it's scrolled
/// to, which content of another height may not reach.
fn to_top() {
    scroll_handle("picker-body").set_offset(gpui::point(px(0.), px(0.)));
}

#[derive(Clone)]
pub enum Pick {
    Emoji(String),
    Emote(Emote),
    /// One of the Telegram account's stickers, which goes as a message of its own.
    Sticker(Sticker),
}

/// A sticker of the account's, as the Telegram session lists them (`getStickers`).
#[derive(Clone, serde::Deserialize)]
pub struct Sticker {
    pub file: u32,
    pub picture: String,
    pub emoji: String,
    pub width: u32,
    pub height: u32,
}

/// One of the account's sticker sets.
#[derive(Clone, serde::Deserialize)]
struct StickerSet {
    id: String,
    title: String,
    cover: Option<String>,
}

/// The Telegram account's stickers while the picker is open on it.
#[derive(Clone, Default)]
struct Stickers {
    sets: Vec<StickerSet>,
    chosen: Option<String>,
    shown: Vec<Sticker>,
    loading: bool,
    /// What was last typed to search for, and what Telegram found for it once it answered.
    asked: String,
    found: Option<(String, Vec<Sticker>)>,
}

/// How long typing has to stop before what's typed goes to Telegram as a search.
const SEARCH_AFTER: std::time::Duration = std::time::Duration::from_millis(300);

#[derive(Clone)]
enum Hovered {
    Emoji(&'static str, &'static str),
    Emote(Emote),
}

#[derive(Clone)]
struct Open {
    /// Which opening this is, so each one comes in afresh.
    id: u64,
    position: Point<Pixels>,
    on_pick: Rc<dyn Fn(Pick, &mut Window, &mut App)>,
    /// Emoji leave it open to pick more, as in the message box; emotes close it.
    stays_for_emoji: bool,
}

pub struct PickerLayer {
    open: Option<Open>,
    /// One just closed, going back the way it came over 130 ms.
    closing: Option<(Open, std::time::Instant)>,
    opened: u64,
    emotes_tab: bool,
    /// On the Telegram account: its stickers, which take the place of a server's emotes.
    stickers: Option<Stickers>,
    /// For a reaction on Telegram: the emoji Telegram takes on the message, without their
    /// variation selectors, or None until it's said. Most emoji aren't reactions there.
    offered: Option<Option<std::collections::HashSet<String>>>,
    search: Entity<TextInput>,
    /// A search for stickers waiting for typing to stop, or for Telegram's answer.
    sticker_search: Option<gpui::Task<()>>,
    /// The line under the grid that names what's hovered: a view of its own, so that moving
    /// over hundreds of cells draws it again and not the grid.
    footer: Entity<PickerFooter>,
    _subscriptions: Vec<Subscription>,
}

struct PickerFooter {
    hovered: Option<Hovered>,
}

impl PickerFooter {
    fn show(footer: &Entity<PickerFooter>, hovered: Option<Hovered>, cx: &mut App) {
        footer.update(cx, |footer, cx| {
            footer.hovered = hovered;
            cx.notify();
        });
    }
}

impl Render for PickerFooter {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = theme(cx);
        let state = store(cx);
        match &self.hovered {
            Some(Hovered::Emote(emote)) => {
                let server_url = state.read(cx).active().map(|server| server.entry.url.clone()).unwrap_or_default();
                let url = crate::models::emote_url(&server_url, &emote.id);
                let image = state.update(cx, |state, cx| state.remote_picture(&url, cx));
                div()
                    .flex()
                    .items_center()
                    .gap(px(9.))
                    .min_w_0()
                    .when_some(image, |el, image| el.child(img(image).size(px(28.)).flex_none().object_fit(gpui::ObjectFit::Contain).id("hovered-emote")))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .one_line()
                            .child(div().flex().gap(px(4.)).child(div().font_weight(FontWeight::MEDIUM).child(emote.name.clone())).when(!emote.owner.is_empty(), |el| {
                                el.child(div().text_size(px(12.)).text_color(theme.text3).child(tr!("message.emote.by", name = emote.owner)))
                            })),
                    )
                    .into_any_element()
            }
            Some(Hovered::Emoji(value, name)) => div()
                .flex()
                .items_center()
                .gap(px(9.))
                .child(div().text_size(px(22.)).child(*value))
                .child(div().font_weight(FontWeight::MEDIUM).child(*name))
                .into_any_element(),
            None => div().text_size(px(12.)).text_color(theme.text3).child(t("emoji.hoverHint")).into_any_element(),
        }
    }
}

#[derive(Clone)]
struct PickerGlobal(Entity<PickerLayer>);

impl gpui::Global for PickerGlobal {}

pub fn picker_layer(window: &mut Window, cx: &mut App) -> Entity<PickerLayer> {
    if let Some(global) = cx.try_global::<PickerGlobal>() {
        return global.0.clone();
    }
    let layer = cx.new(|cx| {
        let search = cx.new(|cx| TextInput::new(cx, t("common.search")));
        let subscriptions = vec![cx.subscribe_in(&search, window, |layer: &mut PickerLayer, _, event, _, cx| match event {
            InputEvent::Escape => {
                layer.close();
                cx.notify();
            }
            InputEvent::Changed => {
                to_top();
                layer.search_stickers(cx);
                cx.notify();
            }
            _ => cx.notify(),
        })];
        let footer = cx.new(|_| PickerFooter { hovered: None });
        PickerLayer { open: None, closing: None, opened: 0, emotes_tab: false, stickers: None, offered: None, search, sticker_search: None, footer, _subscriptions: subscriptions }
    });
    cx.set_global(PickerGlobal(layer.clone()));
    layer
}

/// Opens the picker with its top left near this point, kept inside the window.
pub fn open_picker(position: Point<Pixels>, stays_for_emoji: bool, on_pick: impl Fn(Pick, &mut Window, &mut App) + 'static, window: &mut Window, cx: &mut App) {
    open(position, stays_for_emoji, None, on_pick, window, cx);
}

/// Opens the picker for a reaction to this message on Telegram, with only the emoji Telegram
/// takes on it (`reactionsFor`).
pub fn open_telegram_reactions(position: Point<Pixels>, group: String, id: String, on_pick: impl Fn(Pick, &mut Window, &mut App) + 'static, window: &mut Window, cx: &mut App) {
    open(position, false, Some((group, id)), on_pick, window, cx);
}

fn open(position: Point<Pixels>, stays_for_emoji: bool, reacting: Option<(String, String)>, on_pick: impl Fn(Pick, &mut Window, &mut App) + 'static, window: &mut Window, cx: &mut App) {
    super::scrollbar::forget_scroll("picker-body");
    if super::menu::reopens_closed(position) {
        return;
    }
    let layer = picker_layer(window, cx);
    let has_emotes = reacting.is_none() && store(cx).read(cx).active().is_some_and(|server| !server.emotes.emotes.is_empty());
    // Stickers only for the message box, never a reaction.
    let telegram = stays_for_emoji && store(cx).read(cx).active().is_some_and(|server| server.entry.is_telegram());
    layer.update(cx, |layer, cx| {
        layer.stickers = telegram.then(|| Stickers { loading: true, ..Default::default() });
        layer.sticker_search = None;
        if telegram {
            layer.load_sticker_sets(cx);
        }
        layer.opened += 1;
        layer.closing = None;
        layer.open = Some(Open { id: layer.opened, position, on_pick: Rc::new(on_pick), stays_for_emoji });
        layer.offered = None;
        if let Some((group, id)) = reacting {
            layer.load_offered(group, id, cx);
        }
        layer.emotes_tab = has_emotes;
        PickerFooter::show(&layer.footer, None, cx);
        layer.search.update(cx, |input, cx| input.set_text("", cx));
        layer.search.focus_handle(cx).focus(window, cx);
        cx.notify();
    });
}

impl PickerLayer {
    /// What Telegram takes as a reaction on this message, for the picker's opening now.
    fn load_offered(&mut self, group: String, id: String, cx: &mut Context<Self>) {
        self.offered = Some(None);
        let opening = self.opened;
        let call = store(cx).read(cx).core.call(Some(crate::telegram::SERVER_ID), "reactionsFor", vec![serde_json::json!(group), serde_json::json!(id)]);
        cx.spawn(async move |layer, cx| {
            let offered: Vec<String> = call.await.ok().and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
            layer
                .update(cx, |layer, cx| {
                    if layer.open.as_ref().is_some_and(|open| open.id == opening) {
                        layer.offered = Some(Some(offered.iter().map(|emoji| bare(emoji)).collect()));
                        cx.notify();
                    }
                })
                .ok();
        })
        .detach();
    }

    /// The account's sticker sets, and the first one's stickers.
    fn load_sticker_sets(&mut self, cx: &mut Context<Self>) {
        let call = store(cx).read(cx).core.call(Some(crate::telegram::SERVER_ID), "getStickerSets", vec![]);
        cx.spawn(async move |layer, cx| {
            let sets: Vec<StickerSet> = call.await.ok().and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
            layer
                .update(cx, |layer, cx| {
                    let first = sets.first().map(|set| set.id.clone());
                    if let Some(stickers) = layer.stickers.as_mut() {
                        stickers.sets = sets;
                        stickers.loading = false;
                    }
                    if let Some(first) = first {
                        layer.choose_sticker_set(first, cx);
                    }
                    cx.notify();
                })
                .ok();
        })
        .detach();
    }

    fn choose_sticker_set(&mut self, id: String, cx: &mut Context<Self>) {
        let Some(stickers) = self.stickers.as_mut() else { return };
        stickers.chosen = Some(id.clone());
        stickers.loading = true;
        let call = store(cx).read(cx).core.call(Some(crate::telegram::SERVER_ID), "getStickers", vec![serde_json::json!(id)]);
        cx.spawn(async move |layer, cx| {
            let shown: Vec<Sticker> = call.await.ok().and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
            layer
                .update(cx, |layer, cx| {
                    if let Some(stickers) = layer.stickers.as_mut().filter(|stickers| stickers.chosen.as_deref() == Some(id.as_str())) {
                        stickers.shown = shown;
                        stickers.loading = false;
                    }
                    cx.notify();
                })
                .ok();
        })
        .detach();
        cx.notify();
    }

    /// Asks Telegram for stickers matching what's typed, once typing stops for a moment, while
    /// the Stickers tab is the one open (`searchStickers`).
    fn search_stickers(&mut self, cx: &mut Context<Self>) {
        let needle = self.search.read(cx).text().trim().to_lowercase();
        let emotes_tab = self.emotes_tab;
        let Some(stickers) = self.stickers.as_mut() else { return };
        if !emotes_tab || stickers.asked == needle {
            return;
        }
        stickers.asked = needle.clone();
        if needle.is_empty() {
            self.sticker_search = None;
            return;
        }
        self.sticker_search = Some(cx.spawn(async move |layer, cx| {
            cx.background_executor().timer(SEARCH_AFTER).await;
            let Ok(call) = layer.update(cx, |_, cx| store(cx).read(cx).core.call(Some(crate::telegram::SERVER_ID), "searchStickers", vec![serde_json::json!(needle)])) else { return };
            let found: Vec<Sticker> = call.await.ok().and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
            layer
                .update(cx, |layer, cx| {
                    if let Some(stickers) = layer.stickers.as_mut().filter(|stickers| stickers.asked == needle) {
                        stickers.found = Some((needle, found));
                        cx.notify();
                    }
                })
                .ok();
        }));
    }

    /// A Telegram sticker's picture, downloaded through the engine as any of its files.
    fn sticker_picture(file_id: &str, cx: &mut Context<Self>) -> Option<std::sync::Arc<gpui::Image>> {
        let reference = crate::models::AvatarRef { file_id: file_id.to_string(), key: String::new(), prefix: String::new(), chunks: 0., mime: "image/webp".into() };
        store(cx).update(cx, |state, cx| state.decrypted_picture(crate::telegram::SERVER_ID, &reference, cx))
    }

    /// The account's sets along the top, and the chosen one's stickers below, or while something
    /// is typed, what Telegram found for it.
    fn sticker_grid(&self, needle: &str, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let Some(stickers) = self.stickers.clone() else { return Vec::new() };
        if !needle.is_empty() {
            let message = |text: &'static str| div().p(px(16.)).text_center().text_size(px(13.)).text_color(theme.text2).child(text).into_any_element();
            return match stickers.found.filter(|(asked, _)| asked == needle) {
                None => vec![message(t("emoji.searchingStickers"))],
                Some((_, found)) if found.is_empty() => vec![message(t("emoji.noStickerMatches"))],
                Some((_, found)) => {
                    let mut grid = div().flex().flex_wrap().gap(px(4.));
                    for sticker in &found {
                        grid = grid.child(self.sticker_cell(sticker, cx));
                    }
                    vec![grid.into_any_element()]
                }
            };
        }
        if stickers.sets.is_empty() {
            let message = if stickers.loading { t("emoji.loadingStickers") } else { t("emoji.noStickers") };
            return vec![div().p(px(16.)).text_center().text_size(px(13.)).text_color(theme.text2).child(message).into_any_element()];
        }
        let mut sets = div().flex().flex_wrap().gap(px(4.)).pb(px(8.)).mb(px(6.)).border_b_1().border_color(theme.line);
        for set in &stickers.sets {
            let chosen = stickers.chosen.as_deref() == Some(set.id.as_str());
            let picture = set.cover.as_deref().and_then(|cover| Self::sticker_picture(cover, cx));
            let id = set.id.clone();
            sets = sets.child(
                named_div(SharedString::from(format!("sticker-set-{}", set.id)))
                    .size(px(36.))
                    .rounded(RADIUS_S)
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .tip(set.title.clone(), super::components::Side::Top)
                    .when(chosen, |el| el.bg(theme.bg4))
                    .when(!chosen, |el| el.hover(move |style| style.bg(theme.hover)))
                    .on_click(cx.listener(move |layer, _, _, cx| layer.choose_sticker_set(id.clone(), cx)))
                    .map(|el| match picture {
                        Some(image) => el.child(img(image).size(px(28.)).object_fit(gpui::ObjectFit::Contain).id(SharedString::from(format!("sticker-cover-{}", set.id)))),
                        None => el.child(div().text_size(px(11.)).text_color(theme.text3).child(set.title.chars().next().unwrap_or('?').to_string())),
                    }),
            );
        }
        let mut grid = div().flex().flex_wrap().gap(px(4.));
        for sticker in &stickers.shown {
            grid = grid.child(self.sticker_cell(sticker, cx));
        }
        vec![sets.into_any_element(), grid.into_any_element()]
    }

    /// One sticker, which goes as a message of its own at a click.
    fn sticker_cell(&self, sticker: &Sticker, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        let picture = Self::sticker_picture(&sticker.picture, cx);
        let picked = sticker.clone();
        named_div(SharedString::from(format!("sticker-{}", sticker.file)))
            .size(px(74.))
            .rounded(RADIUS_M)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .hover(move |style| style.bg(theme.hover))
            .on_click(cx.listener(move |layer, _, window, cx| {
                if let Some(open) = layer.open.clone() {
                    layer.close();
                    (open.on_pick)(Pick::Sticker(picked.clone()), window, cx);
                }
                cx.notify();
            }))
            .map(|el| match picture {
                Some(image) => el.child(img(image).size(px(64.)).object_fit(gpui::ObjectFit::Contain).id(SharedString::from(format!("sticker-picture-{}", sticker.file)))),
                None => el.child(div().text_size(px(24.)).child(sticker.emoji.clone())),
            })
            .into_any_element()
    }
}

/// Whether the picker is open.
pub fn is_open(cx: &App) -> bool {
    cx.try_global::<PickerGlobal>().is_some_and(|global| global.0.read(cx).open.is_some())
}

/// Picks this in the open picker, as a click on it does.
#[cfg(test)]
pub fn choose(pick: Pick, window: &mut Window, cx: &mut App) {
    if let Some(global) = cx.try_global::<PickerGlobal>() {
        global.0.clone().update(cx, |layer, cx| layer.pick(pick, window, cx));
    }
}

impl PickerLayer {
    fn close(&mut self) {
        if let Some(open) = self.open.take() {
            if !super::motion::reduced_or_system() {
                self.closing = Some((open, std::time::Instant::now()));
            }
        }
    }

    fn pick(&mut self, pick: Pick, window: &mut Window, cx: &mut Context<Self>) {
        let Some(open) = &self.open else { return };
        let on_pick = open.on_pick.clone();
        let close = !(open.stays_for_emoji && matches!(pick, Pick::Emoji(_)));
        if close {
            self.close();
        }
        cx.notify();
        on_pick(pick, window, cx);
    }

    /// The emoji in rows of nine under their categories' names, built only within `near` of the
    /// grid's top, as everything in the picker is drawn again with every frame an emote moves.
    fn emoji_grid(&self, needle: &str, near: std::ops::Range<Pixels>, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let mut parts = Vec::new();
        // repeat(auto-fill, minmax(34px, 1fr)) with a 1px gap, in the 336px inside the panel.
        let columns = 9;
        let (mut top, mut skipped) = (0., 0.);
        let mut place = |height: f32, parts: &mut Vec<AnyElement>| {
            let shown = px(top + height) > near.start && px(top) < near.end;
            top += height;
            if !shown {
                skipped += height;
            } else if skipped > 0. {
                parts.push(space(skipped));
                skipped = 0.;
            }
            shown
        };
        let offered = match &self.offered {
            Some(None) => return Vec::new(),
            Some(Some(offered)) if offered.is_empty() => {
                return vec![div().p(px(16.)).text_center().text_size(px(13.)).text_color(theme.text2).child(t("telegram.reaction.none")).into_any_element()];
            }
            Some(Some(offered)) => Some(offered),
            None => None,
        };
        for category in EMOJI_CATEGORIES {
            let emoji: Vec<&(&str, &str)> = category
                .emoji
                .iter()
                .filter(|(value, name)| (needle.is_empty() || name.contains(needle)) && offered.is_none_or(|offered| offered.contains(&bare(value))))
                .collect();
            if emoji.is_empty() {
                continue;
            }
            if place(EMOJI_LABEL, &mut parts) {
                parts.push(
                    div()
                        .flex_none()
                        .h(px(EMOJI_LABEL))
                        .text_size(px(12.))
                        .line_height(px(EMOJI_LABEL - 12.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(theme.text3)
                        .px(px(4.))
                        .pt(px(8.))
                        .pb(px(4.))
                        .child(category_label(category.label))
                        .into_any_element(),
                );
            }
            for row in emoji.chunks(columns) {
                if !place(EMOJI_ROW, &mut parts) {
                    continue;
                }
                let mut line = div().flex().flex_none().gap(px(1.));
                for (value, name) in row.iter().copied().copied() {
                    line = line.child(
                        named_div(SharedString::from(format!("emoji-{value}")))
                            .flex_1()
                            .h(px(EMOJI_ROW))
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded(RADIUS_S)
                            .text_size(px(20.))
                            .line_height(px(20.))
                            .cursor_pointer()
                            .hover(move |style| style.bg(theme.hover_strong))
                            .on_hover({
                                let footer = self.footer.clone();
                                move |hovered: &bool, _, cx| {
                                    if *hovered {
                                        PickerFooter::show(&footer, Some(Hovered::Emoji(value, name)), cx);
                                    }
                                }
                            })
                            .on_click(cx.listener(move |layer, _, window, cx| layer.pick(Pick::Emoji(value.to_string()), window, cx)))
                            .child(value),
                    );
                }
                for _ in row.len()..columns {
                    line = line.child(div().flex_1());
                }
                parts.push(line.into_any_element());
            }
        }
        if skipped > 0. {
            parts.push(space(skipped));
        }
        parts
    }

    /// The set's emotes in rows of six. Only the rows within `near` of the grid's top are built,
    /// with their pictures, and the rest keep their place empty: a set's hundreds of emotes, each
    /// decoded with every frame, came to more than a gigabyte the moment the picker opened, and
    /// building every cell again for each frame an emote moved took more than half of a core.
    fn emote_grid(&self, server_url: &str, needle: &str, near: std::ops::Range<Pixels>, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        // repeat(auto-fill, minmax(46px, 1fr)) with a 2px gap, beside the web's 8px scrollbar: six square cells.
        let columns = 6;
        // Only the emotes built are copied out of the set, which is drawn again with every frame one moves.
        let (all_rows, first, rows) = {
            let state = store(cx).read(cx);
            let matching: Vec<&Emote> = state.active().map(|server| server.emotes.emotes.iter().filter(|emote| needle.is_empty() || emote.name.to_lowercase().contains(needle)).collect()).unwrap_or_default();
            let all_rows = matching.len().div_ceil(columns);
            let first = ((near.start / px(EMOTE_ROW)).floor().max(0.) as usize).min(all_rows);
            let last = ((near.end / px(EMOTE_ROW)).ceil().max(0.) as usize).clamp(first, all_rows);
            let rows: Vec<Vec<Emote>> = matching.chunks(columns).skip(first).take(last - first).map(|row| row.iter().map(|emote| (*emote).clone()).collect()).collect();
            (all_rows, first, rows)
        };
        if all_rows == 0 {
            return vec![div()
                .flex()
                .flex_col()
                .items_center()
                .gap(px(6.))
                .p(px(30.))
                .text_color(theme.text2)
                .child(icon("face-slightly-smiling", 22., theme.text2))
                .child(if needle.is_empty() { t("emoji.noEmotes") } else { t("emoji.noMatches") })
                .into_any_element()];
        }
        let state = store(cx);
        let mut parts = Vec::new();
        if first > 0 {
            parts.push(space(EMOTE_ROW * first as f32));
        }
        let built = rows.len();
        for row in rows {
            let mut line = div().flex().flex_none().gap(px(2.));
            let cells = row.len();
            for emote in row {
                let url = crate::models::emote_url(&server_url, &emote.id);
                let image = state.update(cx, |state, cx| state.remote_picture(&url, cx));
                let hovered = emote.clone();
                line = line.child(
                    named_div(SharedString::from(format!("emote-{}", emote.id)))
                        .flex_1()
                        // Equal cells, as `.emote-grid`'s columns: a wide emote fits in its own.
                        .min_w_0()
                        .h(px(EMOTE_ROW))
                        .p(px(6.))
                        .rounded(RADIUS_M)
                        .cursor_pointer()
                        .hover(move |style| style.bg(theme.hover_strong))
                        .on_hover({
                            let footer = self.footer.clone();
                            move |is_hovered: &bool, _, cx| {
                                if *is_hovered {
                                    PickerFooter::show(&footer, Some(Hovered::Emote(hovered.clone())), cx);
                                }
                            }
                        })
                        .on_click(cx.listener(move |layer, _, window, cx| layer.pick(Pick::Emote(emote.clone()), window, cx)))
                        .when_some(image, |el, image| el.child(img(image).size_full().object_fit(gpui::ObjectFit::Contain).id("picture"))),
                );
            }
            for _ in cells..columns {
                line = line.child(div().flex_1());
            }
            parts.push(line.into_any_element());
        }
        if first + built < all_rows {
            parts.push(space(EMOTE_ROW * (all_rows - first - built) as f32));
        }
        parts
    }
}

const CLOSING: std::time::Duration = std::time::Duration::from_millis(130);

impl Render for PickerLayer {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // Open, or going away over 130 ms, seen but no longer used.
        let fading = if self.open.is_some() {
            None
        } else {
            match &self.closing {
                Some((_, closed)) if closed.elapsed() < CLOSING => {
                    window.request_animation_frame();
                    Some(1. - closed.elapsed().as_secs_f32() / CLOSING.as_secs_f32())
                }
                _ => {
                    self.closing = None;
                    return div().into_any_element();
                }
            }
        };
        let Some(open) = self.open.clone().or_else(|| self.closing.as_ref().map(|(open, _)| open.clone())) else { return div().into_any_element() };
        let open = &open;
        let theme = theme(cx);
        let state = store(cx);
        let (set_name, server_url) = state.read(cx).active().map(|server| (server.emotes.set_name.clone(), server.entry.url.clone())).unwrap_or_default();
        let needle = self.search.read(cx).text().trim().to_lowercase();
        let emotes_tab = self.emotes_tab;
        let viewport = window.viewport_size();
        let left = (open.position.x - px(16.)).max(px(8.)).min(viewport.width - px(WIDTH + 8.));
        let top = (open.position.y - px(HEIGHT + 8.)).max(px(8.)).min(viewport.height - px(HEIGHT + 8.));
        let tab = |id: &'static str, label: String, active: bool, cx: &mut Context<Self>| {
            named_div(id)
                .relative()
                .max_w(gpui::relative(0.6))
                .pt(px(3.))
                .pb(px(8.))
                .text_size(px(13.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(if active { theme.text1 } else { theme.text3 })
                .one_line()
                .cursor_pointer()
                .when(!active, |el| el.hover(move |style| style.text_color(theme.text2)))
                .on_click(cx.listener(move |layer, _, _, cx| {
                    layer.emotes_tab = id == "tab-emotes";
                    to_top();
                    layer.search_stickers(cx);
                    cx.notify();
                }))
                .child(label)
                .when(active, |el| el.child(div().absolute().left_0().right_0().bottom_0().h(px(2.)).bg(theme.text1)))
        };
        // What's within 300 px of being seen, from the grid's top, as `EmotePicker`'s emotes wait
        // until they're that close. A scroll draws the picker again, which builds what it brings near.
        let near = {
            let handle = scroll_handle("picker-body");
            let seen = handle.bounds().size.height;
            let scrolled = -handle.offset().y;
            (scrolled - px(NEAR)).max(px(0.))..scrolled + if seen > px(0.) { seen } else { px(HEIGHT) } + px(NEAR)
        };
        let telegram = self.stickers.is_some();
        let body = if emotes_tab && telegram {
            self.sticker_grid(&needle, cx)
        } else if emotes_tab {
            self.emote_grid(&server_url, &needle, near, cx)
        } else {
            self.emoji_grid(&needle, near, cx)
        };
        let footer = self.footer.clone();
        let panel = div()
            .id("picker")
            .w(px(WIDTH))
            .h(px(HEIGHT))
            .flex()
            .flex_col()
            .overflow_hidden()
            .bg(theme.bg2)
            .border_1()
            .border_color(theme.line_strong)
            .rounded(RADIUS_L)
            .shadow(shadow_l())
            .occlude()
            .on_mouse_down_out(cx.listener(|layer, event: &gpui::MouseDownEvent, _, cx| {
                if let Some(open) = &layer.open {
                    super::menu::closed_by_press(event, open.position);
                }
                layer.close();
                cx.notify();
            }))
            .child(
                div()
                    .flex()
                    .flex_none()
                    .gap(px(16.))
                    .px(px(12.))
                    .pt(px(8.))
                    .border_b_1()
                    .border_color(theme.line)
                    .when(self.offered.is_none(), |el| el.child(tab("tab-emotes", if telegram { t("emoji.stickers").into() } else if set_name.is_empty() { t("emoji.serverEmotes").into() } else { set_name }, emotes_tab, cx)))
                    .child(tab("tab-emoji", t("emoji.tab").into(), !emotes_tab, cx)),
            )
            .child(
                div().flex_none().p(px(8.)).child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .bg(theme.bg3)
                        .rounded(RADIUS_M)
                        .border_1()
                        .border_color(theme.line_strong)
                        .px(px(11.))
                        .h(px(34.))
                        .text_size(px(13.5))
                        .child(icon("search", 14., theme.text3))
                        .child(div().flex_1().min_w_0().child(self.search.clone())),
                ),
            )
            .child({
                let handle = scroll_handle("picker-body");
                div().id("picker-body").flex_1().min_h_0().overflow_y_scroll().track_scroll(&handle).px(px(8.)).pr(px(8.) + gutter(&handle)).pb(px(8.)).flex().flex_col().children(body).child(scrollbar("picker-body", Scrolls::Div(handle.clone())))
            })
            .child(div().flex_none().h(px(44.)).flex().items_center().px(px(12.)).border_t_1().border_color(theme.line).text_size(px(13.)).child(footer));
        // Up from behind its bottom edge, nearest the button that opened it, or down from its
        // top when there was no room above, over 220 ms.
        let edge = if top + px(HEIGHT) <= open.position.y { Edge::Bottom } else { Edge::Top };
        let panel = match fading {
            Some(left) => panel.child(div().id("picker-closing").absolute().inset_0().occlude()).leave(Enter::Drop(edge, 16.), left).into_any_element(),
            None => panel.appear(gpui::ElementId::Name(format!("picker-in-{}", open.id).into()), Enter::Drop(edge, 28.), 220).into_any_element(),
        };
        deferred(anchored().position(gpui::point(left, top)).child(panel)).with_priority(2).into_any_element()
    }
}

#[cfg(test)]
mod tests {
    //! The picker used as a person uses it: its tabs, a search, emoji that leave it open in the
    //! message box and emotes that close it, the name of what's under the pointer, and on the
    //! linked Telegram account, the account's sticker sets.

    use std::cell::RefCell;
    use std::rc::Rc;

    use gpui::{TestAppContext, VisualTestContext, point};
    use serde_json::json;

    use super::*;
    use crate::testing::fixtures::SERVER;
    use crate::testing::{App as Running, World};

    fn picked_name(pick: &Pick) -> String {
        match pick {
            Pick::Emoji(emoji) => emoji.clone(),
            Pick::Emote(emote) => format!("emote:{}", emote.name),
            Pick::Sticker(sticker) => format!("sticker:{}", sticker.file),
        }
    }

    fn open(app: &Running, cx: &mut TestAppContext, stays: bool, picked: &Rc<RefCell<Vec<String>>>) {
        let picked = picked.clone();
        app.window.update(cx, |_, window, cx| open_picker(point(px(500.), px(650.)), stays, move |pick, _, _| picked.borrow_mut().push(picked_name(&pick)), window, cx)).unwrap();
        app.run(cx);
    }

    /// Reduce motion on, so that the picker is where it's drawn from its first frame: the
    /// window sets motion from the settings each time it's drawn, and the picker's entrance
    /// moves it on real time, which under load left a click on a tab where it no longer was.
    fn still(app: &Running, cx: &mut TestAppContext) {
        app.update(cx, |state, cx| {
            state.settings.reduce_motion = true;
            cx.notify();
        });
    }

    fn layer(cx: &mut TestAppContext) -> Entity<PickerLayer> {
        cx.update(|cx| cx.global::<PickerGlobal>().0.clone())
    }

    fn search(app: &Running, cx: &mut TestAppContext, text: &str) {
        let search = cx.read(|cx| layer_of(cx).read(cx).search.clone());
        search.update(cx, |input, cx| input.set_text(text, cx));
        app.run(cx);
    }

    fn layer_of(cx: &App) -> Entity<PickerLayer> {
        cx.global::<PickerGlobal>().0.clone()
    }

    /// Scrolls the grid this far down, as the wheel does, which draws the picker again.
    fn scroll_to(app: &Running, cx: &mut TestAppContext, down: f32) {
        scroll_handle("picker-body").set_offset(point(px(0.), px(-down)));
        cx.update(|cx| layer_of(cx).update(cx, |_, cx| cx.notify()));
        app.run(cx);
    }

    #[gpui::test]
    fn a_large_set_is_built_only_near_what_is_seen(cx: &mut TestAppContext) {
        let mut world = World::new("picker-large-set");
        let emotes: Vec<_> = (0..300).map(|n| json!({ "id": format!("E{n:03}"), "name": format!("emote{n}"), "animated": true, "width": 28, "height": 28 })).collect();
        world.server["getEmotes"] = json!({ "set_id": "big", "set_name": "Big set", "emotes": emotes });
        let app = Running::open(cx, &world);
        still(&app, cx);
        app.update(cx, |state, cx| state.select_server(SERVER, cx));
        let picked = Rc::new(RefCell::new(Vec::new()));
        open(&app, cx, true, &picked);
        assert!(app.drawn(cx, "emote-E000") && !app.drawn(cx, "emote-E299"));
        // Its 50 rows keep their place, so it scrolls as far as if every one were there.
        assert!(scroll_handle("picker-body").max_offset().y > px(50. * EMOTE_ROW - HEIGHT));
        scroll_to(&app, cx, 50. * EMOTE_ROW);
        assert!(app.drawn(cx, "emote-E299") && !app.drawn(cx, "emote-E000"));
        app.click(cx, "emote-E299");
        assert_eq!(*picked.borrow(), vec!["emote:emote299".to_string()]);
        // A search starts again from the top, where what it finds is.
        open(&app, cx, true, &picked);
        scroll_to(&app, cx, 50. * EMOTE_ROW);
        search(&app, cx, "emote1");
        assert!(app.drawn(cx, "emote-E001"));
    }

    #[gpui::test]
    fn emoji_and_emotes_are_found_and_picked(cx: &mut TestAppContext) {
        let app = Running::open(cx, &World::new("picker"));
        still(&app, cx);
        app.update(cx, |state, cx| state.select_server(SERVER, cx));
        let picked = Rc::new(RefCell::new(Vec::new()));
        open(&app, cx, true, &picked);
        assert!(cx.read(is_open));
        // A server with emotes opens on them, and an emote closes it.
        assert!(app.drawn(cx, "emote-01KAPPA"));
        search(&app, cx, "nothing like it");
        assert!(!app.drawn(cx, "emote-01KAPPA"), "No emotes match that search.");
        search(&app, cx, "kap");
        app.click(cx, "emote-01KAPPA");
        assert_eq!(*picked.borrow(), vec!["emote:Kappa".to_string()]);
        assert!(!cx.read(is_open));

        // Emoji from the message box leave it open to pick more. Only those near being seen are
        // built, and scrolling to the others builds them.
        open(&app, cx, true, &picked);
        app.click(cx, "tab-emoji");
        assert!(app.drawn(cx, "emoji-😀") && !app.drawn(cx, "emoji-🐶"));
        scroll_to(&app, cx, 700.);
        assert!(app.drawn(cx, "emoji-🐶") && !app.drawn(cx, "emoji-😀"));
        search(&app, cx, "grin");
        assert!(app.drawn(cx, "emoji-😀") && !app.drawn(cx, "emoji-🐶"), "the search narrows them by name");
        // What's under the pointer is named below.
        let bounds = VisualTestContext::from_window(app.window.into(), cx).debug_bounds("emoji-😀").unwrap();
        VisualTestContext::from_window(app.window.into(), cx).simulate_mouse_move(bounds.center(), None, gpui::Modifiers::none());
        app.run(cx);
        let footer = cx.read(|cx| layer_of(cx).read(cx).footer.clone());
        assert!(cx.read(|cx| matches!(footer.read(cx).hovered, Some(Hovered::Emoji("😀", "grin")))));
        app.click(cx, "emoji-😀");
        app.click(cx, "emoji-😀");
        assert_eq!(picked.borrow()[1..], ["😀".to_string(), "😀".to_string()]);
        assert!(cx.read(is_open), "still open");
        app.click(cx, "tab-emotes");
        assert!(cx.read(|cx| layer_of(cx).read(cx).emotes_tab));
        // Escape in its search closes it.
        let search = cx.read(|cx| layer_of(cx).read(cx).search.clone());
        search.update(cx, |_, cx| cx.emit(InputEvent::Escape));
        app.run(cx);
        assert!(!cx.read(is_open));

        // For a reaction, an emoji closes it too, and a press outside it does.
        open(&app, cx, false, &picked);
        app.click(cx, "tab-emoji");
        app.click(cx, "emoji-😃");
        assert_eq!(picked.borrow().last().unwrap(), "😃");
        assert!(!cx.read(is_open));
        open(&app, cx, false, &picked);
        let mut window = VisualTestContext::from_window(app.window.into(), cx);
        window.simulate_click(point(px(5.), px(5.)), gpui::Modifiers::none());
        app.run(cx);
        assert!(!cx.read(is_open));
        let _ = layer(cx);
    }

    #[gpui::test]
    fn the_telegram_accounts_stickers_are_picked_by_set(cx: &mut TestAppContext) {
        let mut world = World::new("picker-stickers");
        world.client["listServers"].as_array_mut().unwrap().push(json!({ "id": crate::telegram::SERVER_ID, "kind": "telegram", "name": "Telegram", "userId": "tg-me" }));
        let app = Running::open(cx, &world);
        still(&app, cx);
        app.answer("getStickerSets", |_| Ok(json!([{ "id": "cats", "title": "Cats", "cover": "11" }, { "id": "dogs", "title": "Dogs" }])));
        app.answer("getStickers", |args| {
            let file = if args[0] == "cats" { 21 } else { 31 };
            Ok(json!([{ "file": file, "picture": "41", "emoji": "🐱", "width": 512, "height": 512 }]))
        });
        app.answer("downloadFile", |_| Err(crate::testing::refused("Not yet.")));
        app.update(cx, |state, cx| state.select_server(crate::telegram::SERVER_ID, cx));
        let picked = Rc::new(RefCell::new(Vec::new()));
        open(&app, cx, true, &picked);
        assert!(!cx.read(|cx| layer_of(cx).read(cx).emotes_tab), "it opens on emoji");
        app.click(cx, "tab-emotes");
        assert!(app.drawn(cx, "sticker-set-cats") && app.drawn(cx, "sticker-21"), "the first set's stickers");
        app.click(cx, "sticker-set-dogs");
        assert_eq!(app.calls_of("getStickers"), vec![vec![json!("cats")], vec![json!("dogs")]]);
        app.click(cx, "sticker-31");
        assert_eq!(*picked.borrow(), vec!["sticker:31".to_string()]);
        assert!(!cx.read(is_open), "a sticker goes at once");
        // Never for a reaction, and an account with none says so.
        open(&app, cx, false, &picked);
        assert!(cx.read(|cx| layer_of(cx).read(cx).stickers.is_none()));
        app.answer("getStickerSets", |_| Ok(json!([])));
        open(&app, cx, true, &picked);
        assert!(cx.read(|cx| layer_of(cx).read(cx).stickers.as_ref().is_some_and(|stickers| stickers.sets.is_empty() && !stickers.loading)));
    }

    #[gpui::test]
    fn stickers_are_searched_once_typing_stops(cx: &mut TestAppContext) {
        let mut world = World::new("picker-sticker-search");
        world.client["listServers"].as_array_mut().unwrap().push(json!({ "id": crate::telegram::SERVER_ID, "kind": "telegram", "name": "Telegram", "userId": "tg-me" }));
        let app = Running::open(cx, &world);
        still(&app, cx);
        app.answer("getStickerSets", |_| Ok(json!([{ "id": "cats", "title": "Cats" }])));
        app.answer("getStickers", |_| Ok(json!([{ "file": 21, "picture": "41", "emoji": "🐱", "width": 512, "height": 512 }])));
        app.answer("searchStickers", |args| Ok(if args[0] == "kot" { json!([{ "file": 51, "picture": "61", "emoji": "🐈", "width": 512, "height": 512 }]) } else { json!([]) }));
        app.answer("downloadFile", |_| Err(crate::testing::refused("Not yet.")));
        app.update(cx, |state, cx| state.select_server(crate::telegram::SERVER_ID, cx));
        let picked = Rc::new(RefCell::new(Vec::new()));
        open(&app, cx, true, &picked);
        // Typed on the emoji tab, it narrows the emoji alone, and asks Telegram for nothing.
        search(&app, cx, "ko");
        assert!(app.calls_of("searchStickers").is_empty());
        // Going to the Stickers tab looks for what's typed.
        app.click(cx, "tab-emotes");
        assert_eq!(app.calls_of("searchStickers"), vec![vec![json!("ko")]]);
        // Then it goes once typing stops, and only the last of it.
        let input = cx.read(|cx| layer_of(cx).read(cx).search.clone());
        for text in ["Ko", "Kot", "Kot "] {
            input.update(cx, |input, cx| input.set_text(text, cx));
        }
        cx.run_until_parked();
        assert_eq!(app.calls_of("searchStickers").len(), 1, "waiting for typing to stop");
        assert!(!app.drawn(cx, "sticker-21"), "the set's stickers out of the way");
        app.run(cx);
        assert_eq!(app.calls_of("searchStickers")[1], vec![json!("kot")]);
        app.click(cx, "sticker-51");
        assert_eq!(*picked.borrow(), vec!["sticker:51".to_string()]);
        // Nothing found says so, and an empty search brings the sets back.
        open(&app, cx, true, &picked);
        app.click(cx, "tab-emotes");
        search(&app, cx, "pies");
        assert!(cx.read(|cx| layer_of(cx).read(cx).stickers.as_ref().is_some_and(|stickers| stickers.found.as_ref().is_some_and(|(asked, found)| asked == "pies" && found.is_empty()))));
        search(&app, cx, "");
        assert!(app.drawn(cx, "sticker-set-cats") && app.drawn(cx, "sticker-21"));
        assert_eq!(app.calls_of("searchStickers").len(), 3);
    }
}
