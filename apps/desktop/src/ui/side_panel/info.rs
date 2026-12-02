//! A direct message's details: the person, the chat's preferences, its disappearing messages
//! timer, and reporting them.

use super::*;

impl SidePanel {
    pub(super) fn preferences(&self, server: &ServerState, conversation: &ConversationView, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        let state = self.state.clone();
        let key = conversation.key.clone();
        let muted = conversation.muted;
        let mut section = Self::section(cx).child(
            div()
                .flex()
                .items_center()
                .gap(px(11.))
                .px(px(8.))
                .py(px(7.))
                .min_h(px(36.))
                .text_size(px(13.5))
                .child(icon(if muted { "bell-off" } else { "bell" }, 17., theme.text2))
                .child(div().flex_1().min_w_0().child(t("details.notifications")))
                .child(switch("notifications", !muted, cx).on_click(move |event, _, cx| {
                    if muted {
                        state.update(cx, |state, cx| state.act("unmute", vec![json!(key)], cx));
                    } else {
                        open_menu(event.position(), mute_entries(key.clone(), state.clone()), true, cx);
                    }
                })),
        );
        let telegram = server.entry.is_telegram();
        if conversation.kind == "group" && !telegram {
            let state = self.state.clone();
            let key = conversation.key.clone();
            let on = conversation.mentions_only;
            section = section.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(11.))
                    .px(px(8.))
                    .py(px(7.))
                    .text_size(px(13.5))
                    .child(icon("at-sign", 17., theme.text2))
                    .child(div().flex_1().min_w_0().flex().flex_col().child(t("details.mentionsOnly")).child(div().text_size(px(12.)).text_color(theme.text3).child(t("details.mentionsOnlyHint"))))
                    .child(switch("mentions-only", on, cx).on_click(move |_, _, cx| state.update(cx, |state, cx| state.act("setMentionsOnly", vec![json!(key), json!(!on)], cx)))),
            );
        }
        let toggle = |list: &'static str, current: Vec<String>, key: String, state: Entity<AppState>| {
            move |_: &gpui::ClickEvent, _: &mut Window, cx: &mut gpui::App| {
                let next: Vec<String> = if current.contains(&key) { current.iter().filter(|item| **item != key).cloned().collect() } else { [current.clone(), vec![key.clone()]].concat() };
                state.update(cx, |state, cx| state.act("updatePreferences", vec![json!({ list: next })], cx));
            }
        };
        section = section
            .child(
                Self::row("pin-row", if conversation.pinned { "pin-off" } else { "pin" }, if conversation.pinned { t("details.unpinFromTop") } else { t("details.pinToTop") }.into(), None, false, cx)
                    .on_click(toggle("pinned", server.prefs.pinned.clone(), conversation.key.clone(), self.state.clone())),
            )
            // On Telegram, hiding a chat archives it there, and its Saved messages can't be.
            .when(!(telegram && conversation.peer_id.as_deref() == Some(server.self_id())), |section| section.child({
                let label = match (telegram, conversation.hidden) {
                    (true, true) => t("details.unarchive"),
                    (true, false) => t("details.archive"),
                    (false, true) => t("details.showInList"),
                    (false, false) => t("details.hideFromList"),
                };
                Self::row("hide-row", if conversation.hidden { "eye" } else { "eye-off" }, label.into(), None, false, cx).on_click(toggle("hidden", server.prefs.hidden.clone(), conversation.key.clone(), self.state.clone()))
            }));
        section.into_any_element()
    }

    pub(super) fn info(&mut self, server: &ServerState, conversation: &ConversationView, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if conversation.kind == "channel" {
            return self.channel_info(server, conversation, cx);
        }
        if conversation.kind == "group" {
            return self.group_info(server, conversation, cx);
        }
        let theme = theme(cx);
        let mut parts = Vec::new();
        let peer = conversation.peer_id.as_ref().and_then(|id| server.users.get(id)).cloned();
        let is_self = conversation.peer_id.as_deref() == Some(server.self_id());
        let image = conversation.avatar.as_ref().and_then(|avatar| {
            let server_id = self.server_id.clone();
            self.state.update(cx, |state, cx| state.decrypted_picture(&server_id, avatar, cx))
        });
        let mut card = div()
            .flex()
            .flex_col()
            .items_center()
            .text_center()
            .gap(px(2.))
            .pt(px(10.))
            .px(px(4.))
            .pb(px(6.))
            .child(avatar(
                AvatarProps {
                    name: conversation.title.clone(),
                    seed: conversation.peer_id.clone().or(conversation.group_id.clone()).unwrap_or_default(),
                    image,
                    size: 80.,
                    online: peer.as_ref().is_some_and(|p| p.online),
                    rounded: false,
                    dot_border: theme.bg1,
                },
                cx,
            ))
            .child(div().mt(px(8.)).text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).child(if is_self { peer.as_ref().map(|p| p.display_name.clone()).unwrap_or_default() } else { conversation.title.clone() }));
        if let Some(peer) = &peer {
            // Someone on Telegram may have no username.
            if !peer.deleted && !peer.username.is_empty() {
                card = card.child(div().text_color(theme.text2).child(format!("@{}", peer.username)));
            }
            // Their role, but Member's, which everyone without another holds.
            if let Some(role) = server.shown_role(peer).filter(|_| !peer.deleted) {
                card = card.child(named(div().my(px(3.)), &"profile-role".into()).child(role_chip(role, false, cx)));
            }
            if let (Some(bot), false) = (&peer.bot, peer.deleted) {
                // Nobody is using a bot, so it's never online and was never last seen. Whose it is
                // and what it reads stand there instead.
                let about = if bot.owner_id == server.self_id() {
                    t("details.bot.yours").to_string()
                } else {
                    match server.users.get(&bot.owner_id) {
                        Some(owner) => tr!("details.bot.theirs", name = owner.display_name),
                        None => t("details.bot.someones").to_string(),
                    }
                };
                card = card
                    .child(div().mt(px(2.)).child(bot_badge(cx)))
                    .child(div().mt(px(4.)).text_size(px(12.5)).text_color(theme.text3).child(about));
            } else if !is_self {
                let showing = !peer.deleted && !peer.online;
                crate::ui::components::redraw_last_seen(&mut self.last_seen_tick, peer.last_seen_at.filter(|_| showing), peer.hides_last_seen, cx);
                card = card.child(
                    div()
                        .text_size(px(12.5))
                        .text_color(if peer.online { theme.green } else { theme.text3 })
                        .child(if peer.deleted {
                            t("chat.header.deleted").to_string()
                        } else if peer.online {
                            t("chat.header.online").to_string()
                        } else {
                            format_last_seen(peer.last_seen_at, peer.hides_last_seen, true)
                        }),
                );
            }
            if !peer.bio.is_empty() {
                card = card.child(div().mt(px(8.)).text_size(px(13.5)).text_color(theme.text2).child(peer.bio.clone()));
            }
        }
        parts.push(card.into_any_element());

        // Nothing about keys, blocking or reports for an account that's gone.
        let peer = peer.filter(|peer| !peer.deleted || is_self);
        let telegram = server.entry.is_telegram();
        let archive = server.entry.is_archive();
        if telegram {
            parts.push(Self::telegram_card(cx));
        }
        // An opened backup's people have no keys here to check, and nothing about them can be changed.
        if archive {
            parts.push(Self::archive_card(cx));
            if let Some(rows) = self.media_rows(server, conversation, cx) {
                parts.push(rows);
            }
            return parts;
        }
        if let (Some(peer), false, false) = (&peer, is_self, telegram) {
            let state = self.state.clone();
            let user_id = peer.id.clone();
            let (icon_name, color, title, text, bg) = match peer.trust.as_str() {
                "verified" => ("shield-check", theme.green, t("details.encryption.verified"), t("details.encryption.verifiedHint"), None),
                "changed" => ("shield-alert", theme.amber, t("details.encryption.changed"), t("details.encryption.compareHint"), Some(theme.amber_soft)),
                _ => ("shield", theme.text2, t("details.encryption.notVerified"), t("details.encryption.compareHint"), None),
            };
            parts.push(
                Self::section(cx)
                    .child(div().text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(theme.text3).px(px(8.)).py(px(5.)).child(t("details.encryption.title")))
                    .child(
                        named_div("trust-card")
                            .w_full()
                            .flex()
                            .items_center()
                            .gap(px(11.))
                            .p(px(8.))
                            .rounded(RADIUS_M)
                            .when_some(bg, |el, bg| el.bg(bg))
                            .cursor_pointer()
                            .hover(move |style| style.bg(theme.hover))
                            .on_click(move |_, _, cx| state.update(cx, |state, cx| state.set_overlay(Some(Overlay::Verify { user_id: user_id.clone() }), cx)))
                            .child(icon(icon_name, 20., color))
                            .child(div().flex_1().min_w_0().flex().flex_col().child(div().text_size(px(13.5)).font_weight(FontWeight::MEDIUM).child(title)).child(div().text_size(px(12.5)).text_color(theme.text2).child(text))),
                    )
                    .into_any_element(),
            );
        }

        if let Some(rows) = self.media_rows(server, conversation, cx) {
            parts.push(rows);
        }
        parts.push(self.disappearing_row(conversation, !telegram, cx));

        parts.push(self.preferences(server, conversation, cx));

        if let (Some(peer), false, false) = (&peer, is_self, telegram) {
            let blocked = server.prefs.blocked().contains(&peer.id);
            let reported = server.prefs.reported().contains(&peer.id);
            let state = self.state.clone();
            let id = peer.id.clone();
            parts.push(
                Self::section(cx)
                    .child(
                        Self::row(
                            "block",
                            "ban",
                            if blocked { tr!("details.block.unblock", name = peer.display_name) } else { tr!("details.block.block", name = peer.display_name) },
                            if blocked { None } else { Some(t("details.block.hint").into()) },
                            !blocked,
                            cx,
                        )
                        .on_click(move |_, _, cx| state.update(cx, |state, cx| state.act("setBlocked", vec![json!(id), json!(!blocked)], cx))),
                    )
                    .when(!peer.banned, |el| el.child(self.report_row(peer, reported, cx)))
                    .into_any_element(),
            );
        }
        parts
    }

    /// Where a chat's lock would be in an opened backup: that it's what a file says, and proves nothing.
    pub(super) fn archive_card(cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        Self::section(cx)
            .child(
                named_div("archive-card")
                    .flex()
                    .items_center()
                    .gap(px(11.))
                    .p(px(8.))
                    .child(icon("hard-drive", 20., theme.text2))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(div().text_size(px(13.5)).font_weight(FontWeight::MEDIUM).child(t("backups.mark")))
                            .child(div().text_size(px(12.5)).text_color(theme.text2).child(t("backups.markTip"))),
                    ),
            )
            .into_any_element()
    }

    /// Where a Telegram chat's lock would be: that it isn't end-to-end encrypted, and who keeps it.
    pub(super) fn telegram_card(cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        Self::section(cx)
            .child(div().text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(theme.text3).px(px(8.)).py(px(5.)).child("Telegram"))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(11.))
                    .p(px(8.))
                    .child(icon("cloud", 20., theme.text2))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(div().text_size(px(13.5)).font_weight(FontWeight::MEDIUM).child(t("details.telegram.notEncrypted")))
                            .child(div().text_size(px(12.5)).text_color(theme.text2).child(t("details.telegram.keeps"))),
                    ),
            )
            .into_any_element()
    }

    /// Reporting someone to the server's admins, last in their profile (ReportRow). The admins
    /// learn whom and why, never what was said nor who reported them.
    pub(super) fn report_row(&self, peer: &UserView, reported: bool, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        if reported {
            return div()
                .w_full()
                .flex()
                .items_center()
                .gap(px(11.))
                .px(px(8.))
                .py(px(7.))
                .min_h(px(36.))
                .text_size(px(13.5))
                .text_color(theme.text3)
                .child(icon("flag", 17., theme.text2))
                .child(t("details.report.done"))
                .into_any_element();
        }
        let (state, id) = (self.state.clone(), peer.id.clone());
        Self::row("report", "flag", tr!("details.report.title", name = peer.display_name), Some(t("details.report.hint").into()), true, cx)
            .on_click(move |event, _, cx| {
                let entries = REPORT_REASONS
                    .iter()
                    .map(|&(reason, label)| {
                        let (state, id) = (state.clone(), id.clone());
                        MenuEntry::plain(
                            t(label),
                            std::rc::Rc::new(move |_, cx| {
                                state.update(cx, |state, cx| {
                                    let Some(server) = state.active_server.clone() else { return };
                                    state.call(Some(&server), "reportUser", vec![json!(id), json!(reason)], cx, |state, result, cx| match result {
                                        Ok(_) => state.toast(t("details.report.done"), ToastKind::Info, cx),
                                        Err(error) => state.toast(error.message, ToastKind::Error, cx),
                                    })
                                })
                            }),
                        )
                    })
                    .collect();
                open_menu(event.position(), entries, true, cx);
            })
            .into_any_element()
    }

    // --- Shared media ---

    /// The disappearing messages timer, which only those who may change it can open (DisappearingRow).
    pub(super) fn disappearing_row(&self, conversation: &ConversationView, can_change: bool, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        if conversation.group_id.is_none() || !conversation.ready {
            return div().into_any_element();
        }
        let after = conversation.disappear_after;
        let hint = if after > 0. { tr!("details.disappearing.on", time = timer_text(after)) } else { t("details.disappearing.off").to_string() };
        let state = self.state.clone();
        let group = conversation.group_id.clone().unwrap_or_default();
        let mut row = named_div("disappearing")
            .w_full()
            .flex()
            .items_center()
            .gap(px(11.))
            .px(px(8.))
            .py(px(7.))
            .min_h(px(36.))
            .rounded(RADIUS_M)
            .text_size(px(13.5))
            .child(icon("timer", 17., theme.text2))
            .child(div().flex_1().min_w_0().flex().flex_col().child(t("details.disappearing.title")).child(div().mt(px(1.)).text_size(px(12.)).text_color(theme.text3).child(hint)))
            .child(div().text_color(theme.text3).child(timer_text(after)));
        if can_change {
            row = row.cursor_pointer().hover(move |style| style.bg(theme.hover)).on_click(move |event, _, cx| {
                let choices = [0., 3600., 86400., 7. * 86400., 30. * 86400.];
                let entries = choices
                    .iter()
                    .map(|seconds| {
                        let (state, group, seconds) = (state.clone(), group.clone(), *seconds);
                        let label = format!("{}{}", if seconds == after { "✓ " } else { "" }, timer_text(seconds));
                        MenuEntry::plain(label, std::rc::Rc::new(move |_, cx| state.update(cx, |state, cx| state.act("setDisappearing", vec![json!(group), json!(seconds)], cx))))
                    })
                    .collect();
                open_menu(event.position(), entries, true, cx);
            });
        }
        Self::section(cx).child(row).into_any_element()
    }
}
