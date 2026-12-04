//! The Privacy sections, the server's and this device's, Notifications and Appearance, and the
//! confirmation for keeping files' metadata.

use super::*;

impl SettingsView {
    /// What the server in front shares of the person: read receipts, being online, and who's blocked.
    pub(super) fn privacy(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let Some((server, me)) = self.me(cx) else { return Vec::new() };
        let receipts = server.prefs.send_read_receipts;
        let (state_a, state_b) = (self.state.clone(), self.state.clone());
        let hides = me.hides_last_seen;
        let mut parts = vec![
            Self::heading(t("settings.sections.privacy"), &theme),
            Self::lead(tr!("settings.privacy.lead", server = server.entry.name), &theme),
            Self::row(
                t("settings.privacy.readReceipts"),
                Some(t("settings.privacy.readReceiptsHint")),
                switch("receipts", receipts, cx).on_click(move |_, _, cx| state_a.update(cx, |state, cx| state.act("updatePreferences", vec![json!({ "sendReadReceipts": !receipts })], cx))),
                &theme,
            ),
            Self::row(
                t("settings.privacy.showOnline"),
                Some(t("settings.privacy.showOnlineHint")),
                switch("online", !hides, cx).on_click(move |_, _, cx| state_b.update(cx, |state, cx| state.act("setHideLastSeen", vec![json!(!hides)], cx))),
                &theme,
            ),
            Self::divider(&theme),
            Self::subheading(t("settings.privacy.blocked")),
        ];
        let blocked: Vec<_> = server.prefs.blocked().iter().filter_map(|id| server.users.get(id).cloned()).collect();
        if blocked.is_empty() {
            parts.push(div().text_size(px(12.5)).text_color(theme.text2).child(t("settings.privacy.blockedEmpty")).into_any_element());
        }
        for user in blocked {
            let state = self.state.clone();
            let id = user.id.clone();
            parts.push(Self::row(
                &user.display_name,
                Some(&format!("@{}", user.username)),
                button(SharedString::from(format!("unblock-{}", user.id)), ButtonKind::Default, ButtonSize::Small, false, cx)
                    .child(t("settings.privacy.unblock"))
                    .on_click(move |_, _, cx| state.update(cx, |state, cx| state.act("setBlocked", vec![json!(id), json!(false)], cx))),
                &theme,
            ));
        }
        parts.push(div().text_size(px(12.5)).text_color(theme.text2).child(t("settings.privacy.blockedHint")).into_any_element());
        parts
    }

    /// What this device does for every server on it: link previews, files' metadata and YouTube.
    pub(super) fn device_privacy(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let settings = self.state.read(cx).settings.clone();
        let (state_c, state_d) = (self.state.clone(), self.state.clone());
        let mut parts = vec![Self::heading(t("settings.sections.devicePrivacy"), &theme), Self::lead(t("settings.privacy.deviceLead").into(), &theme)];
        let link_previews = settings.link_previews;
        parts.push(Self::row(
            t("settings.privacy.linkPreviews"),
            Some(t("settings.privacy.linkPreviewsHint")),
            switch("link-previews", link_previews, cx).on_click(move |_, _, cx| state_c.update(cx, |state, cx| state.update_settings(|s| s.link_previews = !link_previews, cx))),
            &theme,
        ));
        // A link's video is found for a link with a preview, so there's none to send without previews.
        if link_previews {
            let link_videos = settings.link_videos;
            let state_v = self.state.clone();
            parts.push(Self::row(
                t("settings.privacy.linkVideos"),
                Some(t("settings.privacy.linkVideosHint")),
                switch("link-videos", link_videos, cx).on_click(move |_, _, cx| state_v.update(cx, |state, cx| state.update_settings(|s| s.link_videos = !link_videos, cx))),
                &theme,
            ));
        }
        let remove = settings.remove_metadata;
        parts.push(Self::row(
            t("settings.privacy.removeMetadata"),
            Some(t("settings.privacy.removeMetadataHint")),
            switch("remove-metadata", remove, cx).on_click(cx.listener(move |view, _, _, cx| {
                if remove {
                    view.confirming_keep = true;
                    cx.notify();
                } else {
                    state_d.update(cx, |state, cx| state.update_settings(|s| s.remove_metadata = true, cx));
                }
            })),
            &theme,
        ));
        let play_youtube = settings.play_youtube;
        let state_y = self.state.clone();
        parts.push(Self::row(
            t("settings.privacy.playYouTube"),
            Some(t("settings.privacy.playYouTubeHint")),
            switch("play-youtube", play_youtube, cx).on_click(move |_, _, cx| state_y.update(cx, |state, cx| state.update_settings(|s| s.play_youtube = !play_youtube, cx))),
            &theme,
        ));
        let locked = self.state.read(cx).device_locked;
        parts.push(Self::row(
            t("settings.privacy.devicePassword"),
            Some(t("settings.privacy.devicePasswordHint")),
            div()
                .flex()
                .items_center()
                .gap(px(10.))
                .when(locked, |el| {
                    el.child(button("change-device-password", ButtonKind::Default, ButtonSize::Small, false, cx).child(t("settings.devicePassword.change")).on_click(cx.listener(|view, _, window, cx| view.open_device_password(device_password::Mode::Change, window, cx))))
                })
                .child(switch("device-password", locked, cx).on_click(cx.listener(move |view, _, window, cx| {
                    view.open_device_password(if locked { device_password::Mode::TurnOff } else { device_password::Mode::TurnOn }, window, cx)
                }))),
            &theme,
        ));
        parts
    }

    /// The dialog that turns the device's password on or off, or changes it.
    pub(super) fn open_device_password(&mut self, mode: device_password::Mode, window: &mut Window, cx: &mut Context<Self>) {
        let state = self.state.clone();
        let dialog = cx.new(|cx| device_password::DevicePassword::new(state, mode, window, cx));
        self._subscriptions.push(cx.subscribe(&dialog, |view, _, _: &device_password::Closed, cx| {
            view.device_password = None;
            cx.notify();
        }));
        self.device_password = Some(dialog);
        cx.notify();
    }

    pub(super) fn notifications(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let settings = self.state.read(cx).settings.clone();
        let (on_state, sound_state, tray_state) = (self.state.clone(), self.state.clone(), self.state.clone());
        let (on, sound, tray) = (settings.notifications, settings.notification_sound, settings.close_to_tray);
        let preview_label = match settings.notification_preview.as_str() {
            "sender" => t("settings.notifications.previewSender"),
            "none" => t("settings.notifications.previewNone"),
            _ => t("settings.notifications.previewFull"),
        };
        let preview_state = self.state.clone();
        // As the web's select: the choice, and a menu of the three under it.
        let (select_bounds, select_probe) = bounds_probe();
        let select = named_div("notification-preview")
            .w(px(180.))
            .h(px(36.))
            .px(px(10.))
            .flex()
            .items_center()
            .justify_between()
            .rounded(RADIUS_M)
            .bg(theme.bg2)
            .border_1()
            .border_color(theme.line)
            .text_size(px(13.5))
            .cursor_pointer()
            .child(select_probe)
            .on_click(move |_, _, cx| {
                let choice = |label: &str, value: &'static str| {
                    let state = preview_state.clone();
                    crate::ui::menu::MenuEntry::new(label, "bell", move |_, cx| {
                        state.update(cx, |state, cx| state.update_settings(|settings| settings.notification_preview = value.to_string(), cx))
                    })
                };
                let entries = vec![choice(t("settings.notifications.previewFull"), "full"), choice(t("settings.notifications.previewSender"), "sender"), choice(t("settings.notifications.previewNone"), "none")];
                let at = select_bounds.get();
                crate::ui::menu::open_menu(gpui::point(at.left(), at.bottom() + px(4.)), entries, false, cx);
            })
            .child(preview_label)
            .child(icon("chevron-down", 15., theme.text2));
        let mut parts = vec![
            Self::heading(t("settings.sections.notifications"), &theme),
            Self::lead(t("settings.notifications.lead").into(), &theme),
            Self::row(
                t("settings.notifications.desktop"),
                Some(t("settings.notifications.desktopHint")),
                switch("notifications-on", on, cx).on_click(move |_, _, cx| on_state.update(cx, |state, cx| state.update_settings(|s| s.notifications = !on, cx))),
                &theme,
            ),
            Self::row(
                t("settings.notifications.sound"),
                None,
                switch("notification-sound", sound, cx).on_click(move |_, _, cx| sound_state.update(cx, |state, cx| state.update_settings(|s| s.notification_sound = !sound, cx))),
                &theme,
            ),
            Self::row(t("settings.notifications.preview"), Some(t("settings.notifications.previewHint")), select, &theme),
        ];
        // macOS keeps every app running with its window closed, and has no tray, as the
        // Electron app didn't offer this there.
        if cfg!(not(target_os = "macos")) {
            parts.push(Self::row(
                t("settings.notifications.closeToTray"),
                Some(t("settings.notifications.closeToTrayHint")),
                switch("close-to-tray", tray, cx).on_click(move |_, _, cx| tray_state.update(cx, |state, cx| state.update_settings(|s| s.close_to_tray = !tray, cx))),
                &theme,
            ));
        }
        parts
    }

    pub(super) fn appearance(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let settings = self.state.read(cx).settings.clone();
        let swatches = div().flex().gap(px(8.)).children(Accent::ALL.into_iter().map(|accent| {
            let active = settings.accent == accent;
            let check = if matches!(accent, Accent::Neutral | Accent::Amber) { theme::color(theme::hex(0x111113)) } else { gpui::white() };
            let state = self.state.clone();
            named_div(SharedString::from(format!("accent-{}", accent.label())))
                .size(px(32.))
                .rounded_full()
                .bg(Theme::swatch(accent))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .relative()
                .border_1()
                .border_color(theme::color(theme::white_a(0.1)))
                .when(active, |el| el.child(div().absolute().top(px(-5.)).left(px(-5.)).size(px(40.)).rounded_full().border_2().border_color(theme.text1)))
                
                .on_click(move |_, _, cx| state.update(cx, |state, cx| state.update_settings(|s| s.accent = accent, cx)))
                .when(active, |el| el.child(icon("check", 15., check)))
        }));
        let segmented = div().flex().bg(theme.bg3).rounded(RADIUS_M).p(px(2.)).gap(px(1.)).children([TextSize::Small, TextSize::Medium, TextSize::Large].into_iter().map(|size| {
            let active = settings.message_size == size;
            let (id, label) = match size {
                TextSize::Small => ("Small", t("settings.appearance.sizeSmall")),
                TextSize::Medium => ("Medium", t("settings.appearance.sizeMedium")),
                TextSize::Large => ("Large", t("settings.appearance.sizeLarge")),
            };
            let state = self.state.clone();
            named_div(id)
                .px(px(11.))
                .py(px(4.))
                .rounded(RADIUS_S)
                .text_size(px(13.))
                .text_color(if active { theme.text1 } else { theme.text2 })
                .when(active, |el| el.bg(theme.bg5))
                .cursor_pointer()
                .on_click(move |_, _, cx| state.update(cx, |state, cx| state.update_settings(|s| s.message_size = size, cx)))
                .child(label)
        }));
        let (motion_state, enter_state) = (self.state.clone(), self.state.clone());
        let reduce = settings.reduce_motion;
        let enter = settings.enter_to_send;
        // Themes plugins give, which only show once one is installed.
        let themes = crate::plugins::get(cx).map(|plugins| plugins.read(cx).themes()).unwrap_or_default();
        let theme_row = (!themes.is_empty()).then(|| {
            let chosen = settings.theme.clone().and_then(|key| themes.iter().find(|(theme_key, _, _)| *theme_key == key).map(|(_, name, plugin)| format!("{name} ({plugin})"))).unwrap_or_else(|| "Zuna".into());
            let mut choices: Vec<(String, std::rc::Rc<dyn Fn(&mut Window, &mut gpui::App)>)> = Vec::new();
            let state = self.state.clone();
            choices.push(("Zuna".into(), std::rc::Rc::new(move |_, cx| state.update(cx, |state, cx| state.update_settings(|s| s.theme = None, cx)))));
            for (key, name, plugin) in themes {
                let state = self.state.clone();
                choices.push((format!("{name} ({plugin})"), std::rc::Rc::new(move |_, cx| {
                    let key = key.clone();
                    state.update(cx, |state, cx| state.update_settings(|s| s.theme = Some(key), cx))
                })));
            }
            Self::row(t("settings.appearance.theme"), Some(t("settings.appearance.themeHint")), div().w(px(220.)).child(select_box("plugin-theme", chosen, choices, cx)), &theme)
        });
        // The language the app is shown in, by its own name: the system's until another is picked.
        let shown = crate::i18n::resolve(settings.language.as_deref());
        let language_label = crate::i18n::languages().into_iter().find(|(tag, _)| *tag == shown).map(|(_, name)| name).unwrap_or_default();
        let language_state = self.state.clone();
        // As the notifications' select: the choice, and a menu of them under it.
        let (language_bounds, language_probe) = bounds_probe();
        let language = named_div("language")
            .w(px(180.))
            .h(px(36.))
            .px(px(10.))
            .flex()
            .items_center()
            .justify_between()
            .gap(px(8.))
            .rounded(RADIUS_M)
            .bg(theme.bg2)
            .border_1()
            .border_color(theme.line)
            .text_size(px(13.5))
            .cursor_pointer()
            .child(language_probe)
            .on_click(move |_, _, cx| {
                let choice = |label: String, value: Option<String>| {
                    let state = language_state.clone();
                    crate::ui::menu::MenuEntry::new(label, "languages", move |_, cx| {
                        let value = value.clone();
                        state.update(cx, |state, cx| state.update_settings(|settings| settings.language = value, cx))
                    })
                };
                // Picking the system's own language keeps none, so that the app goes on following it.
                let system = crate::i18n::resolve(None);
                let entries = crate::i18n::languages().into_iter().map(|(tag, name)| choice(name, (tag != system).then(|| tag.to_string()))).collect();
                let at = language_bounds.get();
                crate::ui::menu::open_menu(gpui::point(at.left(), at.bottom() + px(4.)), entries, false, cx);
            })
            .child(div().flex_1().min_w_0().one_line().child(language_label))
            .child(icon("chevron-down", 15., theme.text2));
        vec![
            Self::heading(t("settings.sections.appearance"), &theme),
            div()
                .flex()
                .flex_col()
                .gap(px(5.))
                .child(div().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).text_color(theme.text2).child(t("settings.appearance.accent")))
                .child(swatches)
                .into_any_element(),
        ]
        .into_iter()
        .chain(theme_row)
        .chain([
            Self::row(t("settings.appearance.messageSize"), None, segmented, &theme),
            Self::row(t("settings.appearance.language"), Some(t("settings.appearance.languageHintSystem")), language, &theme),
            Self::row(
                t("settings.appearance.reduceMotion"),
                Some(t("settings.appearance.reduceMotionHint")),
                switch("reduce-motion", reduce, cx).on_click(move |_, _, cx| motion_state.update(cx, |state, cx| state.update_settings(|s| s.reduce_motion = !reduce, cx))),
                &theme,
            ),
            Self::row(
                t("settings.appearance.enterToSend"),
                Some(if cfg!(target_os = "macos") { t("settings.appearance.enterToSendHintMac") } else { t("settings.appearance.enterToSendHint") }),
                switch("enter-to-send", enter, cx).on_click(move |_, _, cx| enter_state.update(cx, |state, cx| state.update_settings(|s| s.enter_to_send = !enter, cx))),
                &theme,
            ),
        ])
        .collect()
    }

    pub(super) fn keep_metadata_confirm(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        let state = self.state.clone();
        div()
            .id("keep-metadata-layer")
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
                    .child(div().flex().items_center().gap(px(10.)).pt(px(16.)).pr(px(16.)).pb(px(4.)).pl(px(20.)).child(div().flex_1().text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).child(t("settings.privacy.keepMetadataTitle"))))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(14.))
                            .px(px(20.))
                            .pt(px(10.))
                            .pb(px(20.))
                            .text_size(px(13.5))
                            .child(t("settings.privacy.keepMetadataText"))
                            .child(div().text_color(theme.text2).child(t("settings.privacy.keepMetadataNote"))),
                    )
                    .child(
                        div()
                            .flex()
                            .justify_end()
                            .gap(px(8.))
                            .px(px(20.))
                            .pb(px(16.))
                            .child(button("keep-cancel", ButtonKind::Ghost, ButtonSize::Normal, false, cx).child(t("common.cancel")).on_click(cx.listener(|view, _, _, cx| {
                                view.confirming_keep = false;
                                cx.notify();
                            })))
                            .child(button("keep-confirm", ButtonKind::Danger, ButtonSize::Normal, false, cx).child(t("settings.privacy.keepMetadataAction")).on_click(cx.listener(move |view, _, _, cx| {
                                view.confirming_keep = false;
                                state.update(cx, |state, cx| state.update_settings(|s| s.remove_metadata = false, cx));
                                cx.notify();
                            }))),
                    ),
            )
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    //! Privacy, Notifications and Appearance, clicked through: read receipts and last seen told
    //! to the core, link previews, keeping files' details asked about first, YouTube, what a
    //! notification says and whether it sounds, the tray, the accent, the text's size, motion,
    //! and what Enter does.

    use gpui::TestAppContext;
    use serde_json::{Value, json};

    use crate::state::Overlay;
    use crate::testing::fixtures::*;
    use crate::testing::{App as Running, World};

    fn open(cx: &mut TestAppContext, name: &str) -> Running {
        let mut world = World::new(name);
        world.server["getCalls"] = json!([]);
        let app = Running::open(cx, &world);
        app.answer("updatePreferences", |_| Ok(Value::Null));
        app.answer("setHideLastSeen", |_| Ok(Value::Null));
        app.update(cx, |state, cx| {
            state.settings.reduce_motion = true;
            state.select_server(SERVER, cx);
        });
        app
    }

    fn section(app: &Running, cx: &mut TestAppContext, section: &str) {
        app.update(cx, |state, cx| {
            state.toasts.clear();
            state.set_overlay(Some(Overlay::Settings { section: Some(section.into()) }), cx);
        });
    }

    fn settings(app: &Running, cx: &mut TestAppContext) -> crate::settings::Settings {
        app.read(cx, |state| state.settings.clone())
    }

    #[gpui::test]
    fn privacy_is_told_to_the_core_and_kept_here(cx: &mut TestAppContext) {
        let app = open(cx, "privacy-settings");
        section(&app, cx, "privacy");
        app.click(cx, "receipts");
        app.click(cx, "online");
        assert_eq!(app.calls_of("updatePreferences"), vec![vec![json!({ "sendReadReceipts": false })]]);
        assert_eq!(app.calls_of("setHideLastSeen"), vec![vec![json!(true)]]);
        // What's this device's has a section of its own, and none of it is under the server's.
        assert!(!app.drawn(cx, "link-previews"));
        section(&app, cx, "device-privacy");
        let before = settings(&app, cx);
        app.click(cx, "link-videos");
        assert!(!settings(&app, cx).link_videos);
        app.click(cx, "link-previews");
        app.click(cx, "play-youtube");
        let after = settings(&app, cx);
        assert_eq!((after.link_previews, after.play_youtube), (!before.link_previews, !before.play_youtube));
        // Without previews there's no video to send with one, nor a switch for it.
        assert!(!app.drawn(cx, "link-videos"));
        // Keeping files' details is asked about, and a no keeps them removed.
        assert!(after.remove_metadata);
        app.click(cx, "remove-metadata");
        app.click(cx, "keep-cancel");
        assert!(settings(&app, cx).remove_metadata);
        app.click(cx, "remove-metadata");
        app.click(cx, "keep-confirm");
        assert!(!settings(&app, cx).remove_metadata);
        app.click(cx, "remove-metadata");
        assert!(settings(&app, cx).remove_metadata, "turning it back on asks nothing");
        // The proxy has a section of its own, with its form in it, which opens as it's set: off.
        assert!(!app.drawn(cx, "proxy-on"));
        section(&app, cx, "proxy");
        assert!(app.drawn(cx, "proxy-on") && !app.drawn(cx, "proxy-check"));
        app.click(cx, "proxy-on");
        assert!(app.drawn(cx, "proxy-check") && app.drawn(cx, "proxy-save"));
        app.click(cx, "proxy-check");
        assert!(app.read(cx, |state| matches!(state.overlay, Some(Overlay::Settings { .. }))), "checking stays in Settings");
    }

    /// The dialog for the device's password that Settings show, and its fields filled in, with
    /// the password rated as strong, as the stand-in core rates nothing.
    fn device_password(app: &Running, cx: &mut TestAppContext, current: &str, next: &str) -> gpui::Entity<super::device_password::DevicePassword> {
        let dialog = app
            .window
            .update(cx, |root, _, cx| {
                let (_, view) = root.settings.clone().expect("Settings are open");
                view.downcast::<super::SettingsView>().ok().and_then(|view| view.read(cx).device_password.clone())
            })
            .unwrap()
            .expect("the dialog is open");
        cx.update(|cx| {
            dialog.update(cx, |dialog, cx| {
                dialog.current.update(cx, |input, cx| input.set_text(current, cx));
                dialog.next.update(cx, |input, cx| input.set_text(next, cx));
                dialog.confirm.update(cx, |input, cx| input.set_text(next, cx));
            })
        });
        // After the stand-in's rating of what was typed, which is nothing.
        app.run(cx);
        cx.update(|cx| dialog.update(cx, |dialog, cx| {
            dialog.strength = (4, "Strong".into());
            cx.notify();
        }));
        app.run(cx);
        dialog
    }

    #[gpui::test]
    fn a_device_password_is_turned_on_changed_and_turned_off(cx: &mut TestAppContext) {
        use crate::host::{device_key, device_lock};
        let app = open(cx, "device-password-settings");
        // A folder of its own, as other tests share the data folder.
        let dir = crate::host::data_dir().join("device-password-settings");
        std::fs::remove_dir_all(&dir).ok();
        let key = vec![4; 32];
        app.update(cx, |state, _| {
            state.device_key = Some(key.clone());
            state.device_dir = dir.clone();
        });
        section(&app, cx, "device-privacy");
        assert!(!app.drawn(cx, "change-device-password"), "nothing to change while it's off");

        // On: the key is kept only under the lock, which the password opens.
        app.click(cx, "device-password");
        device_password(&app, cx, "", "first device password");
        app.click(cx, "device-password-confirm");
        app.settle(cx, |state| state.device_locked);
        assert!(!app.drawn(cx, "device-password-confirm"), "the dialog closes");
        let lock = device_lock::load(&dir).unwrap().expect("a lock");
        assert_eq!(device_lock::open(&lock, "first device password").unwrap(), key);
        assert!(!dir.join("device-key.bin").exists() && !dir.join("device-key.sealed").exists());

        // Changing it takes the one it has: a wrong one is refused.
        app.click(cx, "change-device-password");
        let dialog = device_password(&app, cx, "not it", "second device password");
        app.click(cx, "device-password-confirm");
        app.run(cx);
        assert_eq!(cx.read(|cx| dialog.read(cx).error.clone()).as_deref(), Some("That password isn't right."));
        device_password(&app, cx, "first device password", "second device password");
        app.click(cx, "device-password-confirm");
        app.run(cx);
        assert!(!app.drawn(cx, "device-password-confirm"));
        let lock = device_lock::load(&dir).unwrap().expect("a lock");
        assert_eq!(device_lock::open(&lock, "second device password").unwrap(), key);
        assert!(device_lock::open(&lock, "first device password").is_err());

        // Off, with the password: the key is kept as before, and the lock goes.
        app.click(cx, "device-password");
        let dialog = device_password(&app, cx, "second device password", "");
        assert_eq!(cx.read(|cx| dialog.read(cx).mode), super::device_password::Mode::TurnOff);
        app.click(cx, "device-password-confirm");
        app.settle(cx, |state| !state.device_locked);
        assert!(!device_lock::present(&dir));
        assert_eq!(device_key::load(&dir).unwrap().key, key);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[gpui::test]
    fn notifications_and_appearance(cx: &mut TestAppContext) {
        let app = open(cx, "appearance-settings");
        section(&app, cx, "notifications");
        let before = settings(&app, cx);
        app.click(cx, "notifications-on");
        app.click(cx, "notification-sound");
        // Windows and Linux keep the app in the tray; macOS keeps it in the Dock, and asks nothing.
        let tray = cfg!(not(target_os = "macos"));
        assert_eq!(app.drawn(cx, "close-to-tray"), tray);
        if tray {
            app.click(cx, "close-to-tray");
        }
        let after = settings(&app, cx);
        assert_eq!((after.notifications, after.notification_sound, after.close_to_tray), (!before.notifications, !before.notification_sound, before.close_to_tray != tray));
        app.click(cx, "notification-preview");
        assert!(app.window.update(cx, |_, window, cx| crate::ui::menu::choose("Nothing", window, cx)).unwrap());
        app.run(cx);
        assert_eq!(settings(&app, cx).notification_preview, "none");

        section(&app, cx, "appearance");
        app.click(cx, "accent-Blue");
        app.click(cx, "Large");
        let before = settings(&app, cx);
        app.click(cx, "reduce-motion");
        app.click(cx, "enter-to-send");
        let after = settings(&app, cx);
        assert_eq!((after.accent, after.message_size), (crate::theme::Accent::Blue, crate::theme::TextSize::Large));
        assert_eq!((after.reduce_motion, after.enter_to_send), (!before.reduce_motion, !before.enter_to_send));
    }
}
