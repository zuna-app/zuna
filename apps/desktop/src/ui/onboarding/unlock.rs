//! What the app shows as it starts while a password of the device's own locks the device key
//! (host/device_lock.rs): the password, and erasing the device for one that's forgotten.

use gpui::{AnyElement, Context, Entity, FontWeight, IntoElement, ParentElement, Render, Styled, Subscription, Window, div, prelude::*, px};
use gpui::Focusable as _;

use super::view::error_slot;
use crate::i18n::t;
use crate::state::AppState;
use crate::ui::components::*;
use crate::ui::text_input::{InputEvent, TextInput};

pub struct Unlock {
    state: Entity<AppState>,
    pub(crate) password: Entity<TextInput>,
    focused: bool,
    show_password: bool,
    pub(crate) error: Option<String>,
    busy: bool,
    /// Whether the question before erasing is showing.
    pub(crate) erasing: bool,
    /// The field is focused on the first frame, once there's a window to focus it in.
    focus_pending: bool,
    _subscriptions: Vec<Subscription>,
}

impl Unlock {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let password = cx.new(|cx| TextInput::new(cx, t("onboarding.unlock.devicePassword")).masked(true));
        let subscriptions = vec![cx.subscribe_in(&password, window, |view, _, event, window, cx| {
            match event {
                InputEvent::Focused => view.focused = true,
                InputEvent::Blurred => view.focused = false,
                InputEvent::Changed => view.error = None,
                InputEvent::Submit => view.unlock(window, cx),
                _ => {}
            }
            cx.notify();
        })];
        Unlock { state, password, focused: false, show_password: false, error: None, busy: false, erasing: false, focus_pending: true, _subscriptions: subscriptions }
    }

    pub(crate) fn unlock(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        let password = self.password.read(cx).text().to_string();
        if self.busy || password.is_empty() {
            return;
        }
        self.busy = true;
        self.error = None;
        let unlocking = self.state.update(cx, |state, cx| state.unlock(password, cx));
        cx.spawn(async move |view, cx| {
            let result = unlocking.await;
            view.update(cx, |view, cx| {
                view.busy = false;
                if let Err(error) = result {
                    view.error = Some(error);
                    view.focus_pending = true;
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    pub(crate) fn erase(&mut self, cx: &mut Context<Self>) {
        self.state.update(cx, |state, cx| state.erase_device(cx));
    }

    fn asking(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let password = self.password.read(cx).text().to_string();
        let busy = self.busy;
        let visible = self.show_password;
        let suffix = icon_button("toggle-password", if visible { "eye-off" } else { "eye" }, 15., true, false, cx)
            .on_click(cx.listener(|view, _, _, cx| {
                view.show_password = !view.show_password;
                let masked = !view.show_password;
                view.password.update(cx, |input, cx| input.set_masked(masked, cx));
                cx.notify();
            }))
            .into_any_element();
        vec![
            div()
                .flex()
                .flex_col()
                .items_center()
                .text_center()
                .gap(px(6.))
                .child(div().mb(px(10.)).child(logo(56.)))
                .child(div().text_size(px(20.)).font_weight(FontWeight::SEMIBOLD).child(t("onboarding.unlock.title")))
                .child(div().text_size(px(13.5)).text_color(theme.text2).child(t("onboarding.unlock.deviceLead")))
                .into_any_element(),
            field(None, self.password.clone(), self.error.clone(), None, self.focused, Some(suffix), cx).into_any_element(),
            error_slot(self.error.clone(), &theme),
            button("unlock", ButtonKind::Primary, ButtonSize::Large, password.is_empty() || busy, cx)
                .w_full()
                .when(busy, |el| el.child(spinner(18., theme.text3)))
                .when(!busy, |el| el.child(t("onboarding.unlock.button")))
                .when(!password.is_empty() && !busy, |el| el.on_click(cx.listener(|view, _, window, cx| view.unlock(window, cx))))
                .into_any_element(),
            div()
                .flex()
                .justify_center()
                .child(
                    named_div("erase")
                        .text_size(px(13.))
                        .text_color(theme.text2)
                        .cursor_pointer()
                        .hover(move |style| style.text_color(theme.text1))
                        .on_click(cx.listener(|view, _, _, cx| {
                            view.erasing = true;
                            cx.notify();
                        }))
                        .child(t("onboarding.unlock.erase")),
                )
                .into_any_element(),
        ]
    }

    fn question(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        vec![
            div()
                .flex()
                .flex_col()
                .items_center()
                .text_center()
                .gap(px(6.))
                .child(div().mb(px(4.)).child(icon("triangle-alert", 26., theme.red)))
                .child(div().text_size(px(20.)).font_weight(FontWeight::SEMIBOLD).child(t("onboarding.unlock.eraseTitle")))
                .child(div().text_size(px(13.5)).text_color(theme.text2).child(t("onboarding.unlock.eraseDevice")))
                .into_any_element(),
            div()
                .flex()
                .gap(px(10.))
                .child(
                    button("erase-cancel", ButtonKind::Default, ButtonSize::Large, false, cx).flex_1().child(t("common.cancel")).on_click(cx.listener(|view, _, _, cx| {
                        view.erasing = false;
                        view.focus_pending = true;
                        cx.notify();
                    })),
                )
                .child(button("erase-confirm", ButtonKind::Danger, ButtonSize::Large, false, cx).flex_1().child(t("onboarding.unlock.erase")).on_click(cx.listener(|view, _, _, cx| view.erase(cx))))
                .into_any_element(),
        ]
    }
}

impl Render for Unlock {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.focus_pending && !self.erasing {
            self.focus_pending = false;
            self.password.focus_handle(cx).focus(window, cx);
        }
        let children = if self.erasing { self.question(cx) } else { self.asking(cx) };
        div()
            .id("unlock-screen")
            .flex_1()
            .min_w_0()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .px(px(24.))
            .py(px(32.))
            .child(div().flex_none().w(px(360.)).max_w_full().flex().flex_col().gap(px(14.)).children(children))
    }
}
