//! Turning a password of the device's own on, changing it and turning it off, over "Privacy on
//! this device" (host/device_lock.rs). The new one is typed twice and rated as an account's is.

use gpui::{App, EventEmitter, Focusable as _};

use super::*;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mode {
    TurnOn,
    Change,
    TurnOff,
}

/// The dialog is done with, whether or not anything changed.
pub struct Closed;

pub struct DevicePassword {
    state: Entity<AppState>,
    pub(crate) mode: Mode,
    pub(crate) current: Entity<TextInput>,
    pub(crate) next: Entity<TextInput>,
    pub(crate) confirm: Entity<TextInput>,
    focused: Option<usize>,
    pub(crate) strength: (u8, String),
    pub(crate) error: Option<String>,
    busy: bool,
    focus_pending: bool,
    _subscriptions: Vec<Subscription>,
}

impl EventEmitter<Closed> for DevicePassword {}

impl DevicePassword {
    pub fn new(state: Entity<AppState>, mode: Mode, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let make = |cx: &mut Context<Self>| cx.new(|cx| TextInput::new(cx, "").masked(true));
        let (current, next, confirm) = (make(cx), make(cx), make(cx));
        let mut subscriptions = Vec::new();
        for (index, input) in [&current, &next, &confirm].into_iter().enumerate() {
            subscriptions.push(cx.subscribe_in(input, window, move |view, _, event, window, cx| {
                match event {
                    InputEvent::Focused => view.focused = Some(index),
                    InputEvent::Blurred if view.focused == Some(index) => view.focused = None,
                    InputEvent::Changed => {
                        view.error = None;
                        if index == 1 {
                            view.rate(cx);
                        }
                    }
                    InputEvent::Submit => view.submit(window, cx),
                    InputEvent::Escape => cx.emit(Closed),
                    _ => {}
                }
                cx.notify();
            }));
        }
        DevicePassword { state, mode, current, next, confirm, focused: None, strength: (0, String::new()), error: None, busy: false, focus_pending: true, _subscriptions: subscriptions }
    }

    fn rate(&mut self, cx: &mut Context<Self>) {
        let password = self.next.read(cx).text().to_string();
        let rating = self.state.read(cx).core.password_strength(password, Vec::new());
        cx.spawn(async move |view, cx| {
            let strength = rating.await;
            view.update(cx, |view, cx| {
                view.strength = strength;
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Whether what's typed is enough to go on: the new password as long and as hard to guess as
    /// an account's must be at sign-up, and typed the same twice.
    fn ready(&self, cx: &App) -> bool {
        let current = self.current.read(cx).text();
        let next = self.next.read(cx).text();
        let confirm = self.confirm.read(cx).text();
        let new_ok = next.chars().count() >= MIN_PASSWORD && self.strength.0 >= 2 && confirm == next;
        match self.mode {
            Mode::TurnOn => new_ok,
            Mode::Change => !current.is_empty() && new_ok,
            Mode::TurnOff => !current.is_empty(),
        }
    }

    pub(crate) fn submit(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        if self.busy || !self.ready(cx) {
            return;
        }
        self.busy = true;
        self.error = None;
        let current = self.current.read(cx).text().to_string();
        let next = self.next.read(cx).text().to_string();
        let mode = self.mode;
        let work = self.state.update(cx, |state, cx| match mode {
            Mode::TurnOn => state.set_device_password(None, next, cx),
            Mode::Change => state.set_device_password(Some(current), next, cx),
            Mode::TurnOff => state.remove_device_password(current, cx),
        });
        cx.spawn(async move |view, cx| {
            let result = work.await;
            view.update(cx, |view, cx| {
                view.busy = false;
                match result {
                    Ok(()) => {
                        let done = match mode {
                            Mode::TurnOn => t("settings.devicePassword.turnedOn"),
                            Mode::Change => t("settings.devicePassword.changed"),
                            Mode::TurnOff => t("settings.devicePassword.turnedOff"),
                        };
                        view.state.update(cx, |state, cx| state.toast(done, ToastKind::Info, cx));
                        cx.emit(Closed);
                    }
                    Err(error) => view.error = Some(error),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

impl Render for DevicePassword {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = theme(cx);
        if self.focus_pending {
            self.focus_pending = false;
            let first = if self.mode == Mode::TurnOn { &self.next } else { &self.current };
            first.focus_handle(cx).focus(window, cx);
        }
        let (title, text, action) = match self.mode {
            Mode::TurnOn => (t("settings.devicePassword.turnOnTitle"), t("settings.devicePassword.turnOnText"), t("settings.devicePassword.turnOn")),
            Mode::Change => (t("settings.devicePassword.changeTitle"), t("settings.devicePassword.changeText"), t("settings.devicePassword.change")),
            Mode::TurnOff => (t("settings.devicePassword.turnOffTitle"), t("settings.devicePassword.turnOffText"), t("settings.devicePassword.turnOff")),
        };
        let next = self.next.read(cx).text().to_string();
        let confirm = self.confirm.read(cx).text().to_string();
        let mut fields = div().flex().flex_col().gap(px(12.));
        if self.mode != Mode::TurnOn {
            fields = fields.child(field(Some(t("settings.devicePassword.current")), self.current.clone(), None, None, self.focused == Some(0), None, cx));
        }
        if self.mode != Mode::TurnOff {
            let hint = if next.is_empty() { tr!("settings.security.passwordMinimum", count = MIN_PASSWORD) } else if self.strength.1.is_empty() { String::new() } else { crate::ui::password_strength(self.strength.0).to_string() };
            let label = if self.mode == Mode::Change { t("settings.devicePassword.new") } else { t("settings.devicePassword.password") };
            let mismatch = (!confirm.is_empty() && !next.starts_with(&confirm)).then(|| t("common.passwordsDontMatch").to_string());
            fields = fields
                .child(field(Some(label), self.next.clone(), None, Some(hint), self.focused == Some(1), None, cx))
                .child(field(Some(t("settings.devicePassword.confirm")), self.confirm.clone(), mismatch, None, self.focused == Some(2), None, cx));
        }
        let ready = self.ready(cx);
        let busy = self.busy;
        div()
            .id("device-password-layer")
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .p(px(28.))
            .bg(theme::color(theme::black_a(0.6)))
            .occlude()
            .child(
                div()
                    .w(px(440.))
                    .flex()
                    .flex_col()
                    .bg(theme.bg1)
                    .border_1()
                    .border_color(theme.line_strong)
                    .rounded(px(14.))
                    .shadow(shadow_l())
                    .child(div().flex().items_center().gap(px(10.)).pt(px(16.)).pr(px(16.)).pb(px(4.)).pl(px(20.)).child(div().flex_1().text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).child(title)))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(14.))
                            .px(px(20.))
                            .pt(px(10.))
                            .pb(px(20.))
                            .text_size(px(13.5))
                            .child(div().text_color(theme.text2).child(text))
                            .child(fields)
                            .when_some(self.error.clone(), |el, error| el.child(div().text_size(px(12.5)).text_color(theme.red).child(error))),
                    )
                    .child(
                        div()
                            .flex()
                            .justify_end()
                            .gap(px(8.))
                            .px(px(20.))
                            .pb(px(16.))
                            .child(button("device-password-cancel", ButtonKind::Ghost, ButtonSize::Normal, false, cx).child(t("common.cancel")).on_click(cx.listener(|_, _, _, cx| cx.emit(Closed))))
                            .child(
                                button("device-password-confirm", if self.mode == Mode::TurnOff { ButtonKind::Danger } else { ButtonKind::Primary }, ButtonSize::Normal, !ready || busy, cx)
                                    .when(busy, |el| el.child(spinner(16., theme.text3)))
                                    .when(!busy, |el| el.child(action))
                                    .when(ready && !busy, |el| el.on_click(cx.listener(|view, _, window, cx| view.submit(window, cx)))),
                            ),
                    ),
            )
    }
}
