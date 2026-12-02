//! Making a channel, or changing one, with what it says of each role for the owner and admins.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::*;
use crate::i18n::mark;
use crate::models::{ChannelView, RoleView};
use crate::state::ServerState;

/// What a channel can change for a role, in the order its editor shows them (`CHANNEL_PERMISSIONS`
/// in ChannelPermissions.tsx), with the keys of what each is called and lets someone do there.
const CHANNEL_PERMISSIONS: [(&str, &str, &str); 14] = [
    ("channel.view", mark("roles.permissions.channelView"), mark("roles.permissions.channelViewHint")),
    ("messages.send", mark("roles.permissions.messagesSend"), mark("roles.permissions.messagesSendHint")),
    ("messages.files", mark("roles.permissions.messagesFiles"), mark("roles.permissions.messagesFilesHint")),
    ("messages.react", mark("roles.permissions.messagesReact"), mark("roles.permissions.messagesReactHint")),
    ("messages.pin", mark("roles.permissions.messagesPin"), mark("roles.permissions.messagesPinHint")),
    ("messages.moderate", mark("roles.permissions.messagesModerate"), mark("roles.permissions.messagesModerateHint")),
    ("slow.exempt", mark("roles.permissions.slowExempt"), mark("roles.permissions.slowExemptHint")),
    ("voice.join", mark("roles.permissions.voiceJoin"), mark("roles.permissions.voiceJoinHint")),
    ("voice.speak", mark("roles.permissions.voiceSpeak"), mark("roles.permissions.voiceSpeakHint")),
    ("voice.camera", mark("roles.permissions.voiceCamera"), mark("roles.permissions.voiceCameraHint")),
    ("voice.screen", mark("roles.permissions.voiceScreen"), mark("roles.permissions.voiceScreenHint")),
    ("voice.sounds", mark("roles.permissions.voiceSounds"), mark("roles.permissions.voiceSoundsHint")),
    ("voice.watch", mark("roles.permissions.voiceWatch"), mark("roles.permissions.voiceWatchHint")),
    ("voice.moderate", mark("roles.permissions.voiceModerate"), mark("roles.permissions.voiceModerateHint")),
];

/// The three things a channel can say of a permission for a role, by the id each is chosen by,
/// with its icon, the icon's size and the key of what it's called.
const CHOICES: [(&str, &str, f32, &str); 3] = [
    ("refuse", "x", 14., mark("channels.permissions.refuse")),
    ("inherit", "slash", 13., mark("channels.permissions.inherit")),
    ("allow", "check", 14., mark("channels.permissions.allow")),
];

/// What a channel says of roles, keeping only those it says something of (`cleanOverrides`).
fn cleaned(overrides: &HashMap<String, ChannelOverride>) -> BTreeMap<String, ChannelOverride> {
    overrides.iter().filter(|(_, said)| !said.allowed.is_empty() || !said.refused.is_empty()).map(|(role, said)| (role.clone(), said.clone())).collect()
}

/// Whether two channels' say of roles is the same, in whatever order it was put (`sameOverrides`).
fn same_overrides(a: &HashMap<String, ChannelOverride>, b: &HashMap<String, ChannelOverride>) -> bool {
    let key = |overrides: &HashMap<String, ChannelOverride>| -> BTreeMap<String, (BTreeSet<String>, BTreeSet<String>)> {
        cleaned(overrides).into_iter().map(|(role, said)| (role, (said.allowed.into_iter().collect(), said.refused.into_iter().collect()))).collect()
    };
    key(a) == key(b)
}

/// Whether what's said of a role refuses it a permission there.
fn refuses(overrides: &HashMap<String, ChannelOverride>, role: &str, permission: &str) -> bool {
    overrides.get(role).is_some_and(|said| said.refused.iter().any(|held| held == permission))
}

impl Dialog {
    /// A channel's own permissions, for the owner and admins, who alone set them
    /// (ChannelPermissionsField): pick a role, then each of what a channel can change as allowed,
    /// refused, or as the role has it everywhere. The owner and Admin may everything anywhere, so
    /// they aren't offered. Under it, that saving takes people out, when it would.
    fn channel_permissions(&mut self, server: &ServerState, channel: Option<&ChannelView>, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let Some(form) = &self.channel_form else { return Vec::new() };
        let editable: Vec<RoleView> = server.roles.iter().filter(|role| !role.is("owner") && !role.is("admin")).cloned().collect();
        let Some(first) = editable.first() else { return Vec::new() };
        let role_id = if editable.iter().any(|role| role.id == form.permission_role) { form.permission_role.clone() } else { first.id.clone() };
        // A role the channel says something of is marked in the list.
        let said = cleaned(&form.overrides);
        let label_of = |role: &RoleView| if said.contains_key(&role.id) { format!("{} •", role.shown_name()) } else { role.shown_name() };
        let current = editable.iter().find(|role| role.id == role_id).map(label_of).unwrap_or_default();
        let weak = cx.entity().downgrade();
        let roles = editable
            .iter()
            .map(|role| {
                let (weak, id) = (weak.clone(), role.id.clone());
                let action: std::rc::Rc<dyn Fn(&mut Window, &mut gpui::App)> = std::rc::Rc::new(move |_, cx| {
                    weak.update(cx, |dialog, cx| {
                        if let Some(form) = &mut dialog.channel_form {
                            form.permission_role = id.clone();
                        }
                        cx.notify();
                    })
                    .ok();
                });
                (label_of(role), action)
            })
            .collect();
        let held = form.overrides.get(&role_id).cloned().unwrap_or_default();
        // A text channel has no voice, so what it would say of voice says nothing.
        let voice = form.kind == "voice";
        let dark = theme::color(theme::hex(0x111111));
        let mut list = div().mt(px(6.)).flex().flex_col();
        for (name, label, hint) in CHANNEL_PERMISSIONS.into_iter().filter(|(name, _, _)| voice || !name.starts_with("voice.")) {
            let chosen = if held.allowed.iter().any(|item| item == name) {
                "allow"
            } else if held.refused.iter().any(|item| item == name) {
                "refuse"
            } else {
                "inherit"
            };
            let mut choices = div().flex().flex_none().gap(px(2.)).p(px(2.)).rounded(theme::RADIUS_S).bg(theme.bg3);
            for (choice, icon_name, size, tip) in CHOICES {
                let on = chosen == choice;
                let (bg, color) = match choice {
                    _ if !on => (gpui::transparent_black(), theme.text3),
                    "refuse" => (theme::role_colour(1).unwrap_or(theme.red), dark),
                    "allow" => (theme::role_colour(4).unwrap_or(theme.green), dark),
                    _ => (theme.bg5, theme.text1),
                };
                let id = SharedString::from(format!("perm-{name}-{choice}"));
                let role = role_id.clone();
                choices = choices.child(
                    named_div(id.clone())
                        .group(id.clone())
                        .w(px(28.))
                        .h(px(24.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(px(4.))
                        .bg(bg)
                        .cursor_pointer()
                        .tooltip(tooltip(t(tip)))
                        .on_click(cx.listener(move |dialog, _, _, cx| dialog.choose_permission(&role, name, choice, cx)))
                        .child(icon(icon_name, size, color).when(!on, |el| el.group_hover(id.clone(), move |style| style.text_color(theme.text1)))),
                );
            }
            list = list.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .py(px(7.))
                    .border_b_1()
                    .border_color(theme.line)
                    .child(div().flex_1().min_w_0().flex().flex_col().child(div().text_size(px(13.5)).font_weight(FontWeight::MEDIUM).child(t(label))).child(div().text_size(px(12.5)).text_color(theme.text3).child(t(hint))))
                    .child(choices),
            );
        }
        let mut parts = vec![
            div()
                .flex()
                .flex_col()
                .gap(px(5.))
                .child(div().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).text_color(theme.text2).child(t("channels.permissions.title")))
                .child(div().text_size(px(12.5)).text_color(theme.text3).child(t("channels.permissions.hint")))
                .child(div().mt(px(4.)).child(labeled(t("channels.permissions.role"), select_box("permission-role", current, roles, cx).into_any_element(), cx)))
                .child(list)
                .into_any_element(),
        ];
        // Whoever's role sees the channel now and wouldn't is taken out of it.
        let takes_out = channel.is_some_and(|channel| form.overrides.keys().any(|role| refuses(&form.overrides, role, "channel.view") && !refuses(&channel.permissions, role, "channel.view")));
        if takes_out {
            parts.push(
                named_div("takes-out")
                    .px(px(10.))
                    .py(px(8.))
                    .rounded(RADIUS_M)
                    .bg(theme.amber_soft)
                    .text_size(px(13.))
                    .text_color(theme.amber)
                    .child(t("channels.permissions.takesOut"))
                    .into_any_element(),
            );
        }
        parts
    }

    /// Says a permission is refused, allowed, or as the role has it everywhere, for a role in this channel.
    fn choose_permission(&mut self, role: &str, permission: &'static str, choice: &str, cx: &mut Context<Self>) {
        let Some(form) = &mut self.channel_form else { return };
        let said = form.overrides.entry(role.to_string()).or_default();
        said.allowed.retain(|item| item != permission);
        said.refused.retain(|item| item != permission);
        match choice {
            "allow" => said.allowed.push(permission.to_string()),
            "refuse" => said.refused.push(permission.to_string()),
            _ => {}
        }
        cx.notify();
    }

    /// One of the channel form's switches, under what it's for: a click flips what `field`
    /// picks of the form.
    fn form_switch(id: &'static str, label: &'static str, hint: &'static str, on: bool, field: fn(&mut ChannelForm) -> &mut bool, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        div()
            .flex()
            .items_center()
            .gap(px(12.))
            .child(div().flex_1().min_w_0().flex().flex_col().child(div().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).text_color(theme.text2).child(label)).child(div().text_size(px(12.5)).text_color(theme.text3).child(hint)))
            .child(switch(id, on, cx).on_click(cx.listener(move |dialog, _, _, cx| {
                if let Some(form) = &mut dialog.channel_form {
                    let value = field(form);
                    *value = !*value;
                }
                cx.notify();
            })))
            .into_any_element()
    }

    /// Making a channel, or changing one, for whoever's role may manage channels (ChannelDialog.tsx).
    pub(super) fn channel(&mut self, channel_id: Option<String>, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        let Some(server) = self.state.read(cx).active().cloned() else { return div().into_any_element() };
        let channel = channel_id.as_ref().and_then(|id| server.channels.iter().find(|item| item.id == *id)).cloned();
        let Some(form) = &self.channel_form else { return div().into_any_element() };
        let text = form.kind == "text";
        let final_name = if text { text_channel_name(self.name.read(cx).text()).trim_matches('-').to_string() } else { self.name.read(cx).text().trim().to_string() };
        let voice_ready = server.info.as_ref().is_some_and(|info| info.voice.is_some_and(|voice| voice > 0.));
        let mut body = Vec::new();
        if channel.is_none() {
            let choice = |kind: &'static str, icon_name: &'static str, title: &'static str, text: &'static str, active: bool, cx: &mut Context<Self>| {
                // Two equal columns, as `.channel-types`, the text wrapping inside each.
                named_div(kind)
                    .flex_1()
                    .flex_basis(px(0.))
                    .min_w_0()
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .p(px(10.))
                    .rounded(RADIUS_M)
                    .border_1()
                    .border_color(if active { theme.accent } else { theme.line_strong })
                    .when(active, |el| el.bg(theme.accent_soft))
                    .text_color(if active { theme.text1 } else { theme.text2 })
                    .cursor_pointer()
                    .hover(move |style| if active { style } else { style.bg(theme.hover) })
                    .on_click(cx.listener(move |dialog, _, _, cx| {
                        if let Some(form) = &mut dialog.channel_form {
                            form.kind = kind.to_string();
                        }
                        let placeholder = if kind == "text" { t("channels.dialog.textPlaceholder") } else { t("channels.dialog.voicePlaceholder") };
                        dialog.name.update(cx, |input, cx| input.set_placeholder(placeholder, cx));
                        cx.notify();
                    }))
                    .child(icon(icon_name, 18., if active { theme.text1 } else { theme.text2 }))
                    .child(div().flex_1().min_w_0().flex().flex_col().child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).text_color(theme.text1).child(title)).child(div().mt(px(1.)).text_size(px(12.)).text_color(theme.text3).child(text)))
            };
            body.push(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(5.))
                    .child(div().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).text_color(theme.text2).child(t("channels.form.type")))
                    .child(
                        div()
                            .flex()
                            .gap(px(8.))
                            .child(choice("text", "hash", t("channels.form.text"), t("channels.form.textHint"), text, cx))
                            .child(choice("voice", "volume-2", t("channels.form.voice"), t("channels.form.voiceHint"), !text, cx)),
                    )
                    .into_any_element(),
            );
        }
        if !text && !voice_ready {
            body.push(
                div()
                    .px(px(10.))
                    .py(px(8.))
                    .rounded(RADIUS_M)
                    .bg(theme.amber_soft)
                    .text_size(px(13.))
                    .text_color(theme.amber)
                    .child(t("channels.noMediaServer"))
                    .into_any_element(),
            );
        }
        let form = self.channel_form.as_ref().unwrap();
        body.push(field(Some(t("channels.form.name")), self.name.clone(), None, None, self.focused == Some(0), None, cx).into_any_element());
        body.push(field(Some(t("channels.form.topic")), form.topic.clone(), None, None, false, None, cx).into_any_element());
        body.push(field(Some(t("channels.form.heading")), form.category.clone(), None, None, false, None, cx).into_any_element());
        // Who sees it, and what each role may do there, is what it says of roles, which only the owner and admins say.
        let restricted = refuses(&form.overrides, "member", "channel.view");
        if server.manages() {
            let parts = self.channel_permissions(&server, channel.as_ref(), cx);
            body.extend(parts);
        }
        let form = self.channel_form.as_ref().unwrap();
        let (slow_on, slow_mode) = (form.slow_on, form.slow_mode);
        body.push(Self::form_switch("slow-mode", t("channels.form.slowMode"), t("channels.form.slowModeRoles"), slow_on, |form| &mut form.slow_on, cx));
        if slow_on {
            let mut times: Vec<f64> = SLOW_MODE_TIMES.to_vec();
            if !times.contains(&slow_mode) {
                times.push(slow_mode);
            }
            let weak = cx.entity().downgrade();
            let choices = times
                .iter()
                .map(|seconds| {
                    let (weak, seconds) = (weak.clone(), *seconds);
                    let action: std::rc::Rc<dyn Fn(&mut Window, &mut gpui::App)> = std::rc::Rc::new(move |_, cx| {
                        weak.update(cx, |dialog, cx| {
                            if let Some(form) = &mut dialog.channel_form {
                                form.slow_mode = seconds;
                            }
                            cx.notify();
                        })
                        .ok();
                    });
                    (crate::format::timer_text(seconds), action)
                })
                .collect();
            body.push(labeled(t("channels.form.slowModeTime"), select_box("slow-time", crate::format::timer_text(slow_mode), choices, cx).into_any_element(), cx));
        }
        if !text {
            let form = self.channel_form.as_ref().unwrap();
            let weak = cx.entity().downgrade();
            let pick = |value: f64, apply: fn(&mut ChannelForm, f64)| -> std::rc::Rc<dyn Fn(&mut Window, &mut gpui::App)> {
                let weak = weak.clone();
                std::rc::Rc::new(move |_, cx| {
                    weak.update(cx, |dialog, cx| {
                        if let Some(form) = &mut dialog.channel_form {
                            apply(form, value);
                        }
                        cx.notify();
                    })
                    .ok();
                })
            };
            let qualities = [(0., t("channels.audio.standard")), (96., t("channels.audio.better")), (128., t("channels.audio.great")), (256., t("channels.audio.best"))];
            let quality_label = qualities.iter().find(|(kbps, _)| *kbps == form.bitrate).map(|(_, label)| label.to_string()).unwrap_or_else(|| tr!("channels.audio.custom", rate = form.bitrate));
            let quality_choices = qualities.iter().map(|(kbps, label)| (label.to_string(), pick(*kbps, |form, value| form.bitrate = value))).collect();
            body.push(labeled(t("channels.form.audioQuality"), select_box("audio-quality", quality_label, quality_choices, cx).into_any_element(), cx));
            let limit = form.user_limit;
            body.push(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(5.))
                    .child(div().flex().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).text_color(theme.text2).child(t("channels.form.maxPeople")).child(div().text_color(theme.text1).child(if limit == 0. { t("channels.form.noLimit").to_string() } else { (limit as u32).to_string() })))
                    .child(slider("user-limit", (limit / 99.) as f32, {
                        let weak = weak.clone();
                        move |value, _, cx| {
                            weak.update(cx, |dialog, cx| {
                                if let Some(form) = &mut dialog.channel_form {
                                    form.user_limit = (value * 99.).round() as f64;
                                }
                                cx.notify();
                            })
                            .ok();
                        }
                    }, cx))
                    .into_any_element(),
            );
            let mut limits: Vec<(f64, String)> = vec![(0., t("channels.dialog.screenDefault").into()), (-1., t("common.off").into())];
            limits.extend([1., 2., 3., 4., 5., 10.].iter().map(|limit| (*limit, if *limit == 1. { t("channels.dialog.screenOne").to_string() } else { tr!("channels.screen.upTo", count = limit) })));
            if !limits.iter().any(|(limit, _)| *limit == form.screen_limit) {
                limits.push((form.screen_limit, tr!("channels.screen.upTo", count = form.screen_limit)));
            }
            let screen_label = limits.iter().find(|(limit, _)| *limit == form.screen_limit).map(|(_, label)| label.clone()).unwrap_or_default();
            let screen_choices = limits.iter().map(|(limit, label)| (label.clone(), pick(*limit, |form, value| form.screen_limit = value))).collect();
            body.push(labeled(t("channels.form.screenSharing"), select_box("screen-limit", screen_label, screen_choices, cx).into_any_element(), cx));
            let sounds = form.sounds;
            body.push(Self::form_switch("soundboard", t("channels.form.soundboard"), t("channels.form.soundboardHint"), sounds, |form| &mut form.sounds, cx));
            let watch = form.watch;
            body.push(Self::form_switch("watch-together", t("channels.form.watch"), t("channels.form.watchHint"), watch, |form| &mut form.watch, cx));
        }
        let who = if restricted { t("channels.form.privateNote") } else { t("channels.form.everyoneNote") };
        body.push(named_div("channel-note").text_size(px(12.5)).text_color(theme.text3).child(who).into_any_element());
        let busy = self.busy;
        let ready = !final_name.is_empty() && !busy;
        let editing = channel.is_some();
        let delete_channel = channel.clone();
        let footer = div()
            .flex()
            .w_full()
            .gap(px(8.))
            .when_some(delete_channel, |el, channel| {
                el.child(button("delete-channel", ButtonKind::Danger, ButtonSize::Normal, busy, cx).child(icon("trash", 14., theme.red)).child(t("common.delete")).on_click(cx.listener(move |dialog, _, _, cx| {
                    dialog.deleting_channel = Some((channel.id.clone(), channel.name.clone()));
                    cx.notify();
                })))
                .child(div().flex_1())
            })
            .child(button("cancel", ButtonKind::Default, ButtonSize::Normal, false, cx).child(t("common.cancel")).on_click(cx.listener(|dialog, _, _, cx| dialog.close(cx))))
            .child(button("save-channel", ButtonKind::Primary, ButtonSize::Normal, !ready, cx).child(if busy { t("common.saving") } else if editing { t("common.save") } else { t("channels.form.create") }).when(ready, |el| el.on_click(cx.listener(move |dialog, _, _, cx| dialog.save_channel(cx)))));
        self.modal(Some(if editing { t("channels.edit").into() } else { t("channels.new").into() }), 460., body, Some(footer.into_any_element()), cx)
    }

    /// Asks before a channel is deleted, with its messages, for everyone: over its editor, or by
    /// itself from the channel list's menu. No goes back to what was open.
    pub(super) fn delete_channel_question(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (_, name) = self.deleting_channel.clone()?;
        let (cancel, delete) = (cx.entity().downgrade(), cx.entity().downgrade());
        Some(confirm(
            tr!("channels.deleteTitle", name = name),
            &t("common.delete"),
            t("channels.delete.text").into(),
            move |_, cx| {
                cancel.update(cx, |dialog, cx| dialog.close(cx)).ok();
            },
            move |_, cx| {
                delete.update(cx, |dialog, cx| dialog.delete_channel(cx)).ok();
            },
            cx,
        ))
    }

    /// Deletes the channel asked about, closing this once it's gone, and leaving it if it was open.
    fn delete_channel(&mut self, cx: &mut Context<Self>) {
        let Some((id, _)) = self.deleting_channel.take() else { return };
        // Asked from the list's menu, there's nothing else to go back to.
        let alone = matches!(self.kind, DialogKind::DeleteChannel { .. });
        self.state.update(cx, |state, cx| {
            let server = state.active_server.clone();
            let open = state.active().is_some_and(|server| server.channels.iter().any(|channel| channel.id == id && server.active_key.as_deref() == Some(channel.key.as_str())));
            if alone {
                state.set_overlay(None, cx);
            }
            state.call(server.as_deref(), "deleteChannel", vec![json!(id)], cx, move |state, result, cx| match result {
                Ok(_) => {
                    if open {
                        state.select_conversation(None, cx);
                    }
                    if !alone {
                        state.set_overlay(None, cx);
                    }
                }
                Err(error) => state.toast(error.message, ToastKind::Error, cx),
            });
        });
        cx.notify();
    }

    pub(super) fn save_channel(&mut self, cx: &mut Context<Self>) {
        let DialogKind::Channel { channel_id, .. } = &self.kind else { return };
        let Some(form) = &self.channel_form else { return };
        let channel_id = channel_id.clone();
        let text = form.kind == "text";
        let name = if text { text_channel_name(self.name.read(cx).text()).trim_matches('-').to_string() } else { self.name.read(cx).text().trim().to_string() };
        let mut details = json!({
            "name": name,
            "topic": form.topic.read(cx).text().trim(),
            "category": form.category.read(cx).text().trim(),
            "userLimit": if text { 0. } else { form.user_limit },
            "screenLimit": if text { 0. } else { form.screen_limit },
            "slowMode": if form.slow_on { form.slow_mode } else { 0. },
        });
        // What it says of roles is the owner's and admins' alone to say: the server refuses it
        // from anyone else, even unchanged. A new channel takes it as it's made, with the roles it
        // says nothing of left out; an existing one is told after it's changed, if it changed.
        let manages = self.state.read(cx).active().is_some_and(|server| server.manages());
        let said = json!(cleaned(&form.overrides));
        let permissions_changed = manages
            && channel_id.as_ref().is_some_and(|id| {
                let before = self.state.read(cx).active().and_then(|server| server.channels.iter().find(|channel| channel.id == *id)).map(|channel| channel.permissions.clone()).unwrap_or_default();
                !same_overrides(&form.overrides, &before)
            });
        if manages && channel_id.is_none() {
            details["permissions"] = said.clone();
        }
        if !text && form.bitrate > 0. {
            details["bitrate"] = json!(form.bitrate);
        }
        if !text {
            details["sounds"] = json!(form.sounds);
            details["watch"] = json!(form.watch);
        }
        let (call, permissions) = {
            let state = self.state.read(cx);
            let server = state.active_server.clone();
            match &channel_id {
                Some(id) => {
                    let update = state.core.call(server.as_deref(), "updateChannel", vec![json!(id), details]);
                    // What it says of roles goes once the rest of it is saved, if it changed.
                    let (core, server, id) = (state.core.clone(), server.clone(), id.clone());
                    let then = permissions_changed.then(|| move || core.call(server.as_deref(), "setChannelPermissions", vec![json!(id), said]));
                    (update, then)
                }
                None => {
                    details["type"] = json!(if text { "text" } else { "voice" });
                    (state.core.call(server.as_deref(), "createChannel", vec![details]), None)
                }
            }
        };
        self.busy = true;
        cx.notify();
        let created = channel_id.is_none();
        cx.spawn(async move |dialog, cx| {
            let mut result = call.await;
            // What it says of roles, once the rest of it is saved.
            if let (Ok(_), Some(permissions)) = (&result, permissions) {
                if let Err(error) = permissions().await {
                    result = Err(error);
                }
            }
            dialog
                .update(cx, |dialog, cx| match result {
                    Ok(id) => dialog.state.update(cx, |state, cx| {
                        // Opening a voice channel is coming into it, which making one isn't asking for.
                        if created && text {
                            if let Some(id) = id.as_str() {
                                state.select_conversation(Some(format!("group:{id}")), cx);
                            }
                        }
                        state.set_overlay(None, cx);
                    }),
                    Err(error) => {
                        dialog.busy = false;
                        dialog.state.update(cx, |state, cx| state.toast(error.message, ToastKind::Error, cx));
                        cx.notify();
                    }
                })
                .ok();
        })
        .detach();
    }
}
