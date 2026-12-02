//! A group's or a channel's details: its picture and name, its members, and what can be done
//! to each.

use super::*;
use crate::i18n::mark;

/// What a group's roster can let its members who aren't admins do, in order, with the keys of
/// what each is called and does (`MEMBERS_MAY` in SidePanel.tsx).
const MEMBERS_MAY: [(&str, &str, &str); 4] = [
    ("send", mark("details.group.maySend"), mark("details.group.maySendHint")),
    ("pin", mark("details.group.mayPin"), mark("details.group.mayPinHint")),
    ("add", mark("details.group.mayAdd"), mark("details.group.mayAddHint")),
    ("details", mark("details.group.mayDetails"), mark("details.group.mayDetailsHint")),
];

impl SidePanel {
    /// A channel's details: what it's for, and what's been shared there. Who's in it is everyone.
    pub(super) fn channel_info(&mut self, server: &ServerState, conversation: &ConversationView, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let restricted = server.channels.iter().any(|channel| Some(&channel.id) == conversation.group_id.as_ref() && channel.restricted);
        let mut parts = Vec::new();
        let mut section = Self::section(cx).child(div().px(px(8.)).py(px(4.)).text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).child(format!("#{}", conversation.title)));
        if !conversation.description.is_empty() {
            section = section.child(div().px(px(8.)).pb(px(6.)).text_size(px(12.)).text_color(theme.text3).child(conversation.description.clone()));
        }
        if server.may("channels.manage") {
            let state = self.state.clone();
            let channel_id = conversation.group_id.clone().unwrap_or_default();
            section = section.child(Self::row("edit-channel", "pencil", t("details.channel.edit").into(), None, false, cx).on_click(move |_, _, cx| {
                state.update(cx, |state, cx| state.set_overlay(Some(Overlay::Channel { channel_id: Some(channel_id.clone()), category: None }), cx))
            }));
        }
        let (state, key, muted) = (self.state.clone(), conversation.key.clone(), conversation.muted);
        section = section.child(
            Self::row(
                "channel-mute",
                if muted { "bell-off" } else { "bell" },
                if muted { t("details.channel.unmute") } else { t("details.channel.mute") }.into(),
                Some(if muted { t("details.channel.mutedHint") } else { t("details.channel.unmutedHint") }.into()),
                false,
                cx,
            )
            .on_click(move |event, _, cx| {
                if muted {
                    state.update(cx, |state, cx| state.act("unmute", vec![json!(key)], cx));
                } else {
                    open_menu(event.position(), mute_entries(key.clone(), state.clone()), true, cx);
                }
            }),
        );
        parts.push(section.into_any_element());
        if let Some(rows) = self.media_rows(server, conversation, cx) {
            parts.push(rows);
        }
        parts.push(
            Self::section(cx)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(11.))
                        .px(px(8.))
                        .py(px(7.))
                        .text_size(px(13.5))
                        .child(icon("lock", 17., theme.text2))
                        .child(div().flex_1().min_w_0().flex().flex_col().child(t("details.channel.encrypted")).child(div().text_size(px(12.)).text_color(theme.text3).child(if restricted { t("details.channel.rolesRead") } else { t("details.channel.everyoneReads") }))),
                )
                .into_any_element(),
        );
        parts
    }

    /// The group's picture and name, which whoever may change its details can change.
    pub(super) fn group_card(&mut self, conversation: &ConversationView, may_edit: bool, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        let group = conversation.group_id.clone().unwrap_or_default();
        let image = conversation.avatar.as_ref().and_then(|avatar| {
            let server_id = self.server_id.clone();
            self.state.update(cx, |state, cx| state.decrypted_picture(&server_id, avatar, cx))
        });
        let picture = div()
            .relative()
            .child(avatar(AvatarProps { name: conversation.title.clone(), seed: group.clone(), image, size: 80., online: false, rounded: false, dot_border: theme.bg1 }, cx))
            .when(may_edit, |el| {
                let (state, server_id, group) = (self.state.clone(), self.server_id.clone(), group.clone());
                el.child(
                    div()
                        .id("group-picture")
                        .absolute()
                        .right(px(-4.))
                        .bottom(px(-4.))
                        .size(px(32.))
                        .rounded_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .bg(theme.bg4)
                        .border_2()
                        .border_color(theme.bg1)
                        .cursor_pointer()
                        .hover(move |style| style.bg(theme.bg5))
                        
                        .on_click(move |_, _, cx| {
                            let picked = crate::media::pick_avatar(cx);
                            let (state, server_id, group) = (state.clone(), server_id.clone(), group.clone());
                            cx.spawn(async move |cx| {
                                let Some(prepared) = picked.await else { return };
                                state
                                    .update(cx, |state, cx| match prepared {
                                        Ok(file) => state.act_on(&server_id, "updateGroupMeta", vec![json!(group), json!({}), crate::host::file(&file.to_string_lossy(), "image/jpeg")], cx),
                                        Err(()) => state.toast(t("media.imageUnprocessable"), crate::state::ToastKind::Error, cx),
                                    });
                            })
                            .detach();
                        })
                        .child(icon("camera", 18., theme.text1)),
                )
            });
        let mut card = div().flex().flex_col().items_center().text_center().gap(px(2.)).pt(px(10.)).px(px(4.)).pb(px(6.)).child(picture);
        if self.editing {
            let (save_state, server_id, save_group) = (self.state.clone(), self.server_id.clone(), group.clone());
            let (name_input, description_input) = (self.edit_name.clone(), self.edit_description.clone());
            let title = conversation.title.clone();
            card = card.child(
                div()
                    .w_full()
                    .mt(px(10.))
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .text_left()
                    .child(field(Some(t("details.group.name")), self.edit_name.clone(), None, None, false, None, cx))
                    .child(field(Some(t("details.group.description")), self.edit_description.clone(), None, None, false, None, cx))
                    .child(
                        div()
                            .flex()
                            .gap(px(8.))
                            .child(button("cancel-edit", ButtonKind::Default, ButtonSize::Small, false, cx).flex_1().justify_center().child(t("common.cancel")).on_click(cx.listener(|panel, _, _, cx| {
                                panel.editing = false;
                                cx.notify();
                            })))
                            .child(button("save-edit", ButtonKind::Primary, ButtonSize::Small, false, cx).flex_1().justify_center().child(t("common.save")).on_click(cx.listener(move |panel, _, _, cx| {
                                let name = name_input.read(cx).text().trim().to_string();
                                let description = description_input.read(cx).text().to_string();
                                let name = if name.is_empty() { title.clone() } else { name };
                                save_state.update(cx, |state, cx| state.act_on(&server_id, "updateGroupMeta", vec![json!(save_group), json!({ "name": name, "description": description })], cx));
                                panel.editing = false;
                                cx.notify();
                            }))),
                    ),
            );
        } else {
            let (title, description) = (conversation.title.clone(), conversation.description.clone());
            card = card.child(
                div()
                    .mt(px(8.))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(div().text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).child(conversation.title.clone()))
                    .when(may_edit, |el| {
                        el.child(icon_button("edit-group", "pencil", 14., true, false, cx).on_click(cx.listener(move |panel, _, window, cx| {
                            panel.edit_name.update(cx, |input, cx| input.set_text(title.clone(), cx));
                            panel.edit_description.update(cx, |input, cx| input.set_text(description.clone(), cx));
                            panel.editing = true;
                            panel.edit_name.focus_handle(cx).focus(window, cx);
                            cx.notify();
                        })))
                    }),
            );
            if !conversation.description.is_empty() {
                card = card.child(div().mt(px(8.)).text_size(px(13.5)).text_color(theme.text2).child(conversation.description.clone()));
            }
        }
        card.into_any_element()
    }

    pub(super) fn group_info(&mut self, server: &ServerState, conversation: &ConversationView, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let self_id = server.self_id().to_string();
        // Nothing in an opened backup can be changed, whoever was its admin.
        let archive = server.entry.is_archive();
        // What this person may do here, as the core says; on a linked Telegram account a group's
        // admins may, as Telegram holds its own rules.
        let telegram = server.entry.is_telegram();
        let may = |permission: &str| !archive && if telegram { conversation.is_admin(&self_id) } else { conversation.may(permission) };
        let (may_details, may_add, manages) = (may("group.details"), may("group.add"), may("group.manage"));
        let group = conversation.group_id.clone().unwrap_or_default();
        let mut parts = vec![self.group_card(conversation, may_details, cx)];
        // A Telegram group says where its lock would be that it isn't end-to-end encrypted.
        if telegram {
            parts.push(Self::telegram_card(cx));
        } else if archive {
            parts.push(Self::archive_card(cx));
        } else {
            parts.push(notice("lock", t("details.group.serverSees"), cx).into_any_element());
        }
        if let Some(rows) = self.media_rows(server, conversation, cx) {
            parts.push(rows);
        }
        let count = conversation.members.len();
        let mut members = Self::section(cx).child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .px(px(8.))
                .py(px(5.))
                .text_size(px(12.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.text3)
                .child(tr!("details.group.members", count = count))
                .when(may_add, |el| {
                    let (state, group) = (self.state.clone(), group.clone());
                    el.child(icon_button("add-people", "user-plus", 15., true, false, cx).tip(t("details.group.addPeople"), Side::Bottom).on_click(move |_, _, cx| {
                        state.update(cx, |state, cx| state.set_overlay(Some(Overlay::AddMembers { group_id: group.clone() }), cx))
                    }))
                }),
        );
        let mut sorted = conversation.members.clone();
        sorted.sort_by_cached_key(|member| (member.role != "admin", server.users.get(&member.user_id).map(|user| user.display_name.to_lowercase()).unwrap_or_default()));
        for member in sorted {
            let user = server.users.get(&member.user_id).cloned();
            let name = user.as_ref().map(|user| user.display_name.clone()).unwrap_or_else(|| t("chat.unknown").into());
            let image = user.as_ref().and_then(|user| user.avatar.clone()).and_then(|avatar| {
                let server_id = self.server_id.clone();
                self.state.update(cx, |state, cx| state.decrypted_picture(&server_id, &avatar, cx))
            });
            let is_me = member.user_id == self_id;
            let username = user.as_ref().map(|user| user.username.clone()).unwrap_or_default();
            let detail = if telegram {
                if username.is_empty() { String::new() } else { format!("@{username}") }
            } else if member.not_on_roster == Some(true) {
                t("details.group.notOnRoster").to_string()
            } else if member.no_keys == Some(true) {
                t("details.group.noKeys").to_string()
            } else {
                format!("@{}", user.as_ref().map(|user| user.username.clone()).unwrap_or_default())
            };
            let menu = self.member_menu(server, conversation, &member.user_id, manages);
            members = members.child(
                named_div(SharedString::from(format!("member-{}", member.user_id)))
                    .w_full()
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .px(px(8.))
                    .py(px(5.))
                    .rounded(RADIUS_M)
                    .text_size(px(13.5))
                    .when(!is_me, |el| el.cursor_pointer().hover(move |style| style.bg(theme.hover)))
                    .on_click(move |event, _, cx| {
                        if !is_me {
                            open_menu(event.position(), menu.clone(), false, cx);
                        }
                    })
                    .child(avatar(AvatarProps { name: name.clone(), seed: member.user_id.clone(), image, size: 36., online: user.as_ref().is_some_and(|user| user.online), rounded: false, dot_border: theme.bg2 }, cx))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .min_w_0()
                                    .font_weight(FontWeight::MEDIUM)
                                    .child(div().min_w_0().one_line().child(name))
                                    .when(user.as_ref().is_some_and(|user| user.bot.is_some()), |el| el.child(div().flex_none().ml(px(6.)).child(bot_badge(cx))))
                                    .when(is_me, |el| el.child(div().flex_none().text_color(theme.text3).child(format!("\u{a0}{}", t("details.group.you"))))),
                            )
                            .child(div().one_line().text_size(px(12.)).text_color(theme.text3).child(detail)),
                    )
                    .when(member.not_on_roster == Some(true), |el| el.child(icon("shield-alert", 14., theme.amber)))
                    .when(member.role == "admin", |el| el.child(icon("crown", 13., theme.text3)))
                    .when(user.as_ref().is_some_and(|user| user.trust == "verified"), |el| el.child(icon("badge-check", 14., theme.text2))),
            );
        }
        parts.push(members.into_any_element());
        // An opened backup ends with who was in it: it has no timer, preferences or leaving.
        if archive {
            return parts;
        }
        // Telegram's own app sets a group's timer, and who reads what came before.
        parts.push(self.disappearing_row(conversation, manages && !telegram, cx));
        if telegram && manages {
            let (state, group) = (self.state.clone(), group.clone());
            parts.push(
                Self::section(cx)
                    .child(Self::row("invite-link", "link", t("details.telegram.copyInvite").into(), Some(t("details.telegram.inviteHint").into()), false, cx).on_click(move |_, _, cx| {
                        state.update(cx, |state, cx| {
                            state.call(Some(crate::telegram::SERVER_ID), "createInvite", vec![json!(group)], cx, |state, result, cx| match result {
                                Ok(value) => {
                                    cx.write_to_clipboard(gpui::ClipboardItem::new_string(value.as_str().unwrap_or_default().to_string()));
                                    state.toast(t("details.telegram.inviteCopied"), crate::state::ToastKind::Info, cx);
                                }
                                Err(error) => state.toast(error.message, crate::state::ToastKind::Error, cx),
                            })
                        })
                    }))
                    .into_any_element(),
            );
        }
        if manages && !telegram {
            let (state, server_id, group) = (self.state.clone(), self.server_id.clone(), group.clone());
            let on = conversation.history_visible;
            parts.push(
                Self::section(cx)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(11.))
                            .px(px(8.))
                            .py(px(7.))
                            .text_size(px(13.5))
                            .child(icon("eye", 17., theme.text2))
                            .child(div().flex_1().min_w_0().flex().flex_col().child(t("details.group.history")).child(div().text_size(px(12.)).text_color(theme.text3).child(t("details.group.historyHint"))))
                            .child(switch("history-visible", on, cx).on_click(move |_, _, cx| {
                                state.update(cx, |state, cx| state.act_on(&server_id, "updateGroupMeta", vec![json!(group), json!({}), serde_json::Value::Null, json!(!on)], cx))
                            })),
                    )
                    .into_any_element(),
            );
            parts.push(self.members_may(conversation, cx));
        }
        parts.push(self.preferences(server, conversation, cx));
        let (state, delete_state, delete_group) = (self.state.clone(), self.state.clone(), group.clone());
        parts.push(
            Self::section(cx)
                .child(Self::row("leave-group", "log-out", t("details.group.leave").into(), None, true, cx).on_click(move |_, _, cx| {
                    state.update(cx, |state, cx| {
                        state.act("leaveGroup", vec![json!(group)], cx);
                        state.select_conversation(None, cx);
                    })
                }))
                .when(manages && !telegram, |el| {
                    el.child(Self::row("delete-group", "trash", t("details.group.delete").into(), None, true, cx).on_click(move |_, _, cx| {
                        delete_state.update(cx, |state, cx| {
                            state.act("deleteGroup", vec![json!(delete_group)], cx);
                            state.select_conversation(None, cx);
                        })
                    }))
                })
                .into_any_element(),
        );
        parts
    }

    /// What a group's members who aren't admins may do, for its admins, who alone change it, in
    /// its roster (MembersMayRows): each switch saves the whole list, kept in its order.
    fn members_may(&self, conversation: &ConversationView, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        // A roster that says nothing lets members write and pin.
        let held = conversation.member_may.clone().unwrap_or_else(|| vec!["send".into(), "pin".into()]);
        let group = conversation.group_id.clone().unwrap_or_default();
        let mut section = Self::section(cx)
            .child(div().px(px(8.)).pt(px(5.)).text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(theme.text3).child(t("details.group.membersMay")))
            .child(div().px(px(8.)).pb(px(4.)).text_size(px(12.)).text_color(theme.text3).child(t("details.group.membersMayHint")));
        for (name, label, hint) in MEMBERS_MAY {
            let on = held.iter().any(|item| item == name);
            let next: Vec<&str> = MEMBERS_MAY.iter().map(|(item, _, _)| *item).filter(|item| if *item == name { !on } else { held.iter().any(|held| held == item) }).collect();
            let (state, server_id, group) = (self.state.clone(), self.server_id.clone(), group.clone());
            section = section.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(11.))
                    .px(px(8.))
                    .py(px(7.))
                    .text_size(px(13.5))
                    .child(div().flex_1().min_w_0().flex().flex_col().child(t(label)).child(div().text_size(px(12.)).text_color(theme.text3).child(t(hint))))
                    .child(switch(SharedString::from(format!("member-may-{name}")), on, cx).on_click(move |_, _, cx| {
                        state.update(cx, |state, cx| state.act_on(&server_id, "setGroupMay", vec![json!(group), json!(next)], cx))
                    })),
            );
        }
        section.into_any_element()
    }

    /// What can be done to someone in a group, from their row: `manages` is whether this person may
    /// remove people and make admins there.
    pub(super) fn member_menu(&self, server: &ServerState, conversation: &ConversationView, user_id: &str, manages: bool) -> Vec<MenuEntry> {
        let state = self.state.clone();
        let group = conversation.group_id.clone().unwrap_or_default();
        let user_id = user_id.to_string();
        let mut entries = Vec::new();
        let (s, key) = (state.clone(), format!("user:{user_id}"));
        entries.push(MenuEntry::new(t("details.member.message"), "check", move |_, cx| s.update(cx, |state, cx| state.select_conversation(Some(key.clone()), cx))));
        // An opened backup's people are only who the file says.
        if server.entry.is_archive() {
            return entries;
        }
        // A Telegram group's people have no keys of Zuna's to verify, and its admins are set in Telegram's app.
        let telegram = server.entry.is_telegram();
        if telegram {
            if manages && user_id != server.self_id() {
                entries.push(MenuEntry::separator());
                let (s, g, id) = (state.clone(), group.clone(), user_id.clone());
                entries.push(MenuEntry::new(t("details.member.remove"), "user-minus", move |_, cx| s.update(cx, |state, cx| state.act("removeMember", vec![json!(g), json!(id)], cx))).danger());
            }
            return entries;
        }
        let (s, id) = (state.clone(), user_id.clone());
        entries.push(MenuEntry::new(t("details.member.verify"), "shield", move |_, cx| s.update(cx, |state, cx| state.set_overlay(Some(Overlay::Verify { user_id: id.clone() }), cx))));
        if user_id != server.self_id() {
            let blocked = server.prefs.blocked().contains(&user_id);
            let (s, id) = (state.clone(), user_id.clone());
            entries.push(MenuEntry::new(if blocked { t("details.member.unblock") } else { t("details.member.block") }, "ban", move |_, cx| s.update(cx, |state, cx| state.act("setBlocked", vec![json!(id), json!(!blocked)], cx))));
        }
        if manages {
            let admin = conversation.is_admin(&user_id);
            let (s, g, id) = (state.clone(), group.clone(), user_id.clone());
            entries.push(MenuEntry::new(if admin { t("details.member.removeAdmin") } else { t("details.member.makeAdmin") }, "crown", move |_, cx| {
                s.update(cx, |state, cx| state.act("setGroupRole", vec![json!(g), json!(id), json!(if admin { "member" } else { "admin" })], cx))
            }));
            entries.push(MenuEntry::separator());
            let (s, g, id) = (state.clone(), group.clone(), user_id.clone());
            entries.push(MenuEntry::new(t("details.member.remove"), "user-minus", move |_, cx| s.update(cx, |state, cx| state.act("removeMember", vec![json!(g), json!(id)], cx))).danger());
        }
        entries
    }
}
