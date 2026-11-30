//! The title bar, and the rail of servers down the window's left side.

use super::*;
use crate::i18n::t;

impl Root {
    pub(super) fn title_bar(&self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = theme(cx);
        let status = self.state.read(cx).active().and_then(|server| connection_status(server, &theme));
        let control = |id: &'static str, icon_name: &'static str, area: WindowControlArea, close: bool| {
            let button = div()
                .id(id)
                .flex()
                .items_center()
                .justify_center()
                .w(px(46.))
                .h_full()
                .window_control_area(area)
                .text_color(theme.text2)
                .hover(move |style| {
                    if close { style.bg(theme::color(theme::hex(0xc42b1c))).text_color(gpui::white()) } else { style.bg(theme::color(theme::white_a(0.09))) }
                })
                .child(gpui::svg().path(format!("icons/{icon_name}.svg")).size(px(10.)).text_color(theme.text2));
            // Wayland leaves the buttons to the app.
            #[cfg(target_os = "linux")]
            let button = crate::platform::title_button(button, area);
            button
        };
        let drag = div()
            .id("titlebar-drag")
            .flex()
            .flex_1()
            .h_full()
            .items_center()
            .gap(px(8.))
            .window_control_area(WindowControlArea::Drag)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(theme.text2)
                    .child(logo(14.))
                    .child("Zuna"),
            )
            .children(status);
        // Wayland and macOS leave dragging to the app.
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        let drag = crate::platform::title_drag(drag);
        // macOS draws its own three buttons over the title bar's left end, and none in full screen.
        #[cfg(target_os = "macos")]
        let inset = if window.is_fullscreen() { 12. } else { crate::platform::TRAFFIC_LIGHTS_WIDTH };
        #[cfg(not(target_os = "macos"))]
        let inset = 12.;
        // An update that's downloaded and checked: pressing it installs it and starts the app
        // again, as in Telegram. Only where the app updates itself is there ever one. On Linux,
        // where it doesn't, a newer release found and checked opens its page instead.
        let found = crate::platform::updates::current();
        let pill = |id: &'static str| {
            div()
                .id(id)
                .flex()
                .flex_none()
                .items_center()
                .h(px(22.))
                .px(px(11.))
                .mr(px(4.))
                .rounded_full()
                .bg(theme.accent)
                .text_color(theme.on_accent)
                .text_size(px(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .cursor_pointer()
                .hover(|style| style.opacity(0.88))
        };
        let update = match (found.ready, found.available) {
            (Some(update), _) => Some(pill("update-button").tip(tr!("update.titleBar.tip", version = update.label()), Side::Bottom).on_click(|_, _, cx| install_update(cx)).child(t("update.titleBar.button"))),
            (None, Some(update)) => {
                let page = update.page();
                Some(pill("update-available").tip(tr!("update.titleBar.availableTip", version = update.label()), Side::Bottom).on_click(move |_, _, cx| cx.open_url(&page)).child(t("update.titleBar.available")))
            }
            (None, None) => None,
        };
        // Covers the root, whose focus tracking would otherwise take each press here and leave
        // Windows nothing to drag, minimize, maximize or close with.
        div()
            .id("titlebar")
            .occlude()
            .flex()
            .flex_none()
            .items_center()
            .h(TITLEBAR_HEIGHT)
            .pl(px(inset))
            .gap(px(8.))
            .bg(theme.bg0)
            .border_b_1()
            .border_color(theme.line)
            .text_size(px(12.))
            .text_color(theme.text3)
            .child(drag)
            .children(update)
            .when(cfg!(not(target_os = "macos")), |el| {
                el.child(
                    div()
                        .flex()
                        .h_full()
                        .child(control("win-min", "win-minimize", WindowControlArea::Min, false))
                        .child(control("win-max", if window.is_maximized() { "win-restore" } else { "win-maximize" }, WindowControlArea::Max, false))
                        .child(control("win-close", "win-close", WindowControlArea::Close, true)),
                )
            })
    }

    pub(super) fn rail(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = theme(cx);
        let state_entity = self.state.clone();
        let state = self.state.read(cx);
        let active_id = state.active_server.clone();
        // Only what the rail shows: this draws every frame, and a whole server is its people,
        // chats, channels and emotes.
        let servers: Vec<RailItem> = state
            .order
            .iter()
            .filter_map(|id| state.servers.get(id))
            .map(|server| {
                let unread = server.unread();
                let has_new = server.has_new_with_unread(unread);
                RailItem {
                    id: server.entry.id.clone(),
                    name: server.entry.name.clone(),
                    url: server.entry.url.clone(),
                    has_icon: server.entry.has_icon,
                    unread,
                    has_new,
                    telegram: server.entry.is_telegram(),
                    archive: server.entry.is_archive().then(|| server.entry.clone()),
                }
            })
            .collect();
        let me = state.active().and_then(|server| server.me.as_ref().and_then(|me| server.users.get(&me.user_id)).cloned());
        let can_link_telegram = state.can_link_telegram();
        let telegram_icon = state.telegram_icon.clone();
        let mut list = div().flex().flex_col().items_center().gap(px(8.)).w_full();
        for server in servers {
            let id = server.id.clone();
            let active = active_id.as_deref() == Some(id.as_str());
            let unread = server.unread;
            let has_new = server.has_new;
            // An opened backup's picture came in its file: nothing is fetched for one.
            let icon_image = if let Some(entry) = &server.archive {
                self.state.update(cx, |state, cx| state.archive_icon(entry, cx))
            } else if server.has_icon {
                let url = format!("{}/api/icon", server.url);
                self.state.update(cx, |state, cx| state.remote_picture(&url, cx))
            } else {
                None
            };
            let archived = server.archive.as_ref().and_then(|entry| entry.archive.as_ref()).map(|archive| archive.created_at);
            let group = gpui::SharedString::from(format!("rail-{id}"));
            let hovered = self.rail_hovered.as_deref() == Some(id.as_str());
            let pill_height = if active { 28. } else if hovered { 18. } else if has_new { 8. } else { 0. };
            let hover_id = id.clone();
            let select_state = state_entity.clone();
            let select_id = id.clone();
            let dragging = self.rail_dragging.as_deref() == Some(id.as_str());
            let drag = ServerDrag { id: id.clone(), name: server.name.clone(), seed: if server.telegram || archived.is_some() { id.clone() } else { server.url.clone() }, image: icon_image.clone() };
            let (over_state, target) = (state_entity.clone(), id.clone());
            list = list.child(
                div()
                    .id(gpui::ElementId::Name(format!("rail-item-{id}").into()))
                    // Dragged over, the server dragged takes this one's place once the pointer
                    // is past its middle, and the others make way, as on the web.
                    .on_drag_move(cx.listener(move |root, event: &gpui::DragMoveEvent<ServerDrag>, _, cx| {
                        let position = event.event.position;
                        if !event.bounds.contains(&position) {
                            return;
                        }
                        let dragged = event.drag(cx).id.clone();
                        if root.rail_dragging.as_deref() != Some(dragged.as_str()) {
                            root.rail_dragging = Some(dragged.clone());
                            cx.notify();
                        }
                        let past_middle = f32::from(position.y - event.bounds.center().y);
                        over_state.update(cx, |state, cx| state.drag_server_over(&dragged, &target, past_middle, cx));
                    }))
                    .when(dragging, |el| el.opacity(0.4))
                    .group(group.clone())
                    .relative()
                    .w_full()
                    .flex()
                    .justify_center()
                    .on_hover(cx.listener(move |root, over: &bool, _, cx| {
                        if *over {
                            root.rail_hovered = Some(hover_id.clone());
                        } else if root.rail_hovered.as_ref() == Some(&hover_id) {
                            root.rail_hovered = None;
                        }
                        cx.notify();
                    }))
                    // `.rail-pill`: its height moves over 120 ms.
                    .child(motion::transition(
                        div().absolute().left_0().w(px(3.)).rounded_r(px(3.)).bg(theme.text1),
                        format!("rail-pill-{id}"),
                        pill_height,
                        120,
                        motion::ease_out(),
                        |el, height| el.top(px(21. - height / 2.)).h(px(height)),
                    ))
                    .child(
                        named_div(gpui::SharedString::from(format!("rail-button-{id}")))
                            .rounded(RADIUS_L)
                            .cursor_pointer()
                            .tip(
                                match archived {
                                    Some(made) => tr!("backups.railName", name = server.name, date = crate::format::format_day(made)),
                                    None if server.telegram => t("servers.rail.telegram").to_string(),
                                    None => server.name.clone(),
                                },
                                Side::Right,
                            )
                            .on_click(move |_, _, cx| select_state.update(cx, |state, cx| state.select_server(&select_id, cx)))
                            .on_drag(drag, |drag, _, _, cx| cx.new(|_| drag.clone()))
                            // Telegram's picture can be one the person chose, and put back.
                            .when(server.telegram, |button| {
                                let (state, custom) = (state_entity.clone(), telegram_icon.is_some());
                                button.on_mouse_down(gpui::MouseButton::Right, move |event, _, cx| {
                                    let choose = state.clone();
                                    let mut entries = vec![crate::ui::menu::MenuEntry::new(t("servers.rail.changeIcon"), "image", move |_, cx| choose.update(cx, |state, cx| state.choose_telegram_icon(cx)))];
                                    if custom {
                                        let reset = state.clone();
                                        entries.push(crate::ui::menu::MenuEntry::new(t("servers.rail.resetIcon"), "refresh-cw", move |_, cx| reset.update(cx, |state, cx| state.reset_telegram_icon(cx))));
                                    }
                                    crate::ui::menu::open_menu(event.position, entries, false, cx);
                                })
                            })
                            // An opened backup is removed from its menu, which asks first.
                            .when(archived.is_some(), |button| {
                                let (state, id) = (state_entity.clone(), id.clone());
                                button.on_mouse_down(gpui::MouseButton::Right, move |event, _, cx| {
                                    let (state, id) = (state.clone(), id.clone());
                                    let entries = vec![crate::ui::menu::MenuEntry::new(t("backups.remove"), "trash", move |_, cx| {
                                        state.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::LeaveServer { server_id: id.clone(), from_section: None }), cx))
                                    })];
                                    crate::ui::menu::open_menu(event.position, entries, false, cx);
                                })
                            })
                            .map(|button| {
                                if server.telegram {
                                    button.child(telegram_icon_view(telegram_icon.clone(), 42., cx))
                                } else if archived.is_some() {
                                    // Its server's picture, dimmed, with a drive in its corner, as it's a file's, not a server's.
                                    button.child(
                                        div()
                                            .relative()
                                            .child(div().opacity(0.5).child(avatar(
                                                AvatarProps { name: server.name.clone(), seed: server.id.clone(), image: icon_image.clone(), size: 42., online: false, rounded: true, dot_border: theme.bg0 },
                                                cx,
                                            )))
                                            .child(
                                                div()
                                                    .absolute()
                                                    .right(px(-3.))
                                                    .bottom(px(-3.))
                                                    .size(px(20.))
                                                    .rounded_full()
                                                    .bg(theme.bg3)
                                                    .border_2()
                                                    .border_color(theme.bg0)
                                                    .flex()
                                                    .items_center()
                                                    .justify_center()
                                                    .child(icon("hard-drive", 11., theme.text1)),
                                            ),
                                    )
                                } else {
                                    button.child(avatar(
                                        AvatarProps {
                                            name: server.name.clone(),
                                            seed: server.url.clone(),
                                            image: icon_image.clone(),
                                            size: 42.,
                                            online: false,
                                            rounded: true,
                                            dot_border: theme.bg0,
                                        },
                                        cx,
                                    ))
                                }
                            })
                            // Inactive, it's at 72% until the pointer is on it, over 100 ms.
                            .map(|button| motion::transition(button, format!("rail-button-{id}"), if active || hovered { 1. } else { 0.72 }, 100, motion::ease(), |el, opacity| el.opacity(opacity))),
                    )
                    .when(!active && unread > 0, |el| {
                        // `.rail-badge`: 16 px with a 2 px ring around it. A border is inside an
                        // element's size here, where the web's ring is a shadow outside it, so the
                        // box is 20 px and the ring's 2 px are taken off each side, which leaves
                        // the text its 16 px line.
                        el.child(
                            div()
                                .absolute()
                                .right(px(6.))
                                .bottom(px(-5.))
                                .min_w(px(20.))
                                .h(px(20.))
                                .px(px(4.))
                                .rounded(px(10.))
                                .bg(theme.accent)
                                .text_color(theme.on_accent)
                                .text_size(px(10.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .line_height(px(16.))
                                .flex()
                                .items_center()
                                .justify_center()
                                .border_2()
                                .border_color(theme.bg0)
                                .child(if unread > 99 { "99+".to_string() } else { unread.to_string() }),
                        )
                    }),
            );
        }
        let add_state = state_entity.clone();
        list = list.child(
            // `.rail-add`: background 0.1s.
            motion::track_hover(div().id("rail-add"), "rail-add".into())
                .relative()
                .size(px(42.))
                .rounded(RADIUS_L)
                .flex()
                .items_center()
                .justify_center()
                .text_color(theme.text3)
                .cursor_pointer()
                .child(motion::hover_layer("rail-add", theme.hover_strong, RADIUS_L, 100))
                .group("rail-add")
                .tip(if can_link_telegram { t("servers.joinOrTelegram") } else { t("servers.rail.join") }, Side::Right)
                .on_click(move |event, _, cx| {
                    if !add_state.read(cx).can_link_telegram() {
                        return add_state.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::AddServer { link: None, sign_in_url: None }), cx));
                    }
                    // Joining a server, or linking the one Telegram account this device may have.
                    let (join, link) = (add_state.clone(), add_state.clone());
                    crate::ui::menu::open_menu(
                        event.position(),
                        vec![
                            crate::ui::menu::MenuEntry::new(t("servers.rail.join"), "plus", move |_, cx| join.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::AddServer { link: None, sign_in_url: None }), cx))),
                            crate::ui::menu::MenuEntry::new(t("servers.rail.connectTelegram"), "messages-square", move |_, cx| link.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::Telegram), cx))),
                        ],
                        false,
                        cx,
                    );
                })
                .child(gpui::svg().path("icons/plus.svg").size(px(20.)).text_color(theme.text3).group_hover("rail-add", move |style| style.text_color(theme.text1))),
        );
        // Plugins' pages, under a line, each wearing its plugin's name in its tooltip.
        let open_page = self.state.read(cx).plugin_page.and_then(|handle| crate::plugins::get(cx).and_then(|plugins| plugins.read(cx).of_handle(handle)));
        let pages = plugins::rail_items(cx);
        if !pages.is_empty() {
            list = list.child(div().w(px(32.)).h(px(1.)).bg(theme.line_strong));
            for (uid, slot) in pages {
                let active = open_page.as_ref().is_some_and(|(owner, kind, id)| *owner == uid && kind == "page" && *id == slot.id);
                let tip = plugins::title_of(&uid, &slot.title, cx);
                let (owner, id) = (uid.clone(), slot.id.clone());
                list = list.child(
                    icon_button(gpui::ElementId::Name(format!("rail-plugin-{uid}-{}", slot.id).into()), &slot.icon, 19., false, active, cx)
                        .tip(tip, Side::Right)
                        .on_click(move |_, _, cx| plugins::open(&owner, "page", &id, cx)),
                );
            }
        }
        let settings_state = state_entity.clone();
        let profile_state = state_entity.clone();
        let mut footer = div().flex().flex_col().items_center().gap(px(8.)).pt(px(8.)).child(
            icon_button("rail-settings", "settings", 19., false, false, cx)
                .tip(t("settings.title"), Side::Right)
                .on_click(move |_, _, cx| settings_state.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::Settings { section: None }), cx))),
        );
        if let Some(me) = me {
            let server_id = active_id.clone().unwrap_or_default();
            let image = me.avatar.as_ref().and_then(|avatar| self.state.update(cx, |state, cx| state.decrypted_picture(&server_id, avatar, cx)));
            footer = footer.child(
                div()
                    .id("rail-self")
                    .rounded_full()
                    .cursor_pointer()
                    .tip(me.display_name.clone(), Side::Right)
                    .on_click(move |_, _, cx| {
                        profile_state.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::Settings { section: Some("profile".into()) }), cx))
                    })
                    .child(avatar(
                        AvatarProps { name: me.display_name.clone(), seed: me.id.clone(), image, size: 32., online: false, rounded: false, dot_border: theme.bg0 },
                        cx,
                    )),
            );
        }
        div()
            .flex()
            .flex_col()
            .flex_none()
            .items_center()
            .w(RAIL_WIDTH)
            .py(px(10.))
            .gap(px(8.))
            .bg(theme.bg0)
            .border_r_1()
            .border_color(theme.line)
            .child(
                div()
                    .id("rail-list")
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .overflow_y_scroll()
                    // A dragged server stays where it was dragged to, wherever it's let go of.
                    .on_drop(cx.listener(|root, _: &ServerDrag, _, cx| root.drop_server(cx)))
                    .on_mouse_up_out(
                        gpui::MouseButton::Left,
                        cx.listener(|root, _, _, cx| {
                            if root.rail_dragging.is_some() {
                                root.drop_server(cx);
                            }
                        }),
                    )
                    .child(list),
            )
            .child(footer)
    }
}

impl Root {
    /// Keeps the order a server was dragged into once it's let go of.
    pub(super) fn drop_server(&mut self, cx: &mut Context<Self>) {
        if self.rail_dragging.take().is_none() {
            return;
        }
        cx.notify();
        self.state.update(cx, |state, cx| state.save_server_order(cx));
    }
}

/// A server being dragged to another place on the rail, and its icon, which follows the mouse.
#[derive(Clone)]
pub(super) struct ServerDrag {
    pub(super) id: String,
    name: String,
    seed: String,
    image: Option<std::sync::Arc<gpui::Image>>,
}

impl Render for ServerDrag {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = theme(cx);
        div().rounded(RADIUS_L).shadow(shadow_m()).child(avatar(AvatarProps { name: self.name.clone(), seed: self.seed.clone(), image: self.image.clone(), size: 42., online: false, rounded: true, dot_border: theme.bg0 }, cx))
    }
}

/// The linked Telegram account's icon: the picture its person chose, drawn as a server's icon
/// is, or else a drawing of Zuna's own, as Telegram's terms keep its logo for its own apps.
pub(super) fn telegram_icon_view(image: Option<std::sync::Arc<gpui::Image>>, size: f32, cx: &App) -> AnyElement {
    let theme = theme(cx);
    match image {
        Some(image) => cover_image(image, size, size, RADIUS_L, cx).into_any_element(),
        None => div()
            .size(px(size))
            .flex_none()
            .rounded(RADIUS_L)
            .flex()
            .items_center()
            .justify_center()
            .bg(theme.bg3)
            .child(gpui::svg().path("icons/messages-square.svg").size(px(size / 2.)).text_color(theme.text1))
            .into_any_element(),
    }
}

#[cfg(test)]
mod tests {
    use gpui::{TestAppContext, VisualTestContext};
    use serde_json::{Value, json};

    use crate::testing::{App as Running, World};

    #[gpui::test]
    fn servers_are_dragged_into_another_order(cx: &mut TestAppContext) {
        crate::ui::motion::set_reduced(true);
        let app = Running::open(cx, &World::new("rail-drag"));
        app.answer("reorderServers", |_| Ok(Value::Null));
        app.settle(cx, |state| state.order.len() >= 2);
        let order = app.read(cx, |state| state.order.clone());
        // Dragged as the channels are in their test, since a simulated drag starts none here:
        // over the second, not yet past its middle, then past it.
        app.update(cx, |state, cx| state.drag_server_over(&order[0], &order[1], -5., cx));
        assert_eq!(app.read(cx, |state| state.order.clone()), order, "nothing moves before the middle");
        app.update(cx, |state, cx| state.drag_server_over(&order[0], &order[1], 5., cx));
        let mut moved = order.clone();
        moved.swap(0, 1);
        assert_eq!(app.read(cx, |state| state.order.clone()), moved, "the second makes way");
        // Back over where it was, past the middle the other way.
        app.update(cx, |state, cx| state.drag_server_over(&order[0], &order[1], 5., cx));
        assert_eq!(app.read(cx, |state| state.order.clone()), moved, "past the middle the way it isn't going, it stays");
        assert!(app.calls_of("reorderServers").is_empty(), "kept only once it's let go of");
        // Let go of, the order is kept, once.
        app.window
            .update(cx, |root, _, cx| {
                root.rail_dragging = Some(order[0].clone());
                root.drop_server(cx);
                root.drop_server(cx);
            })
            .unwrap();
        app.run(cx);
        assert_eq!(app.calls_of("reorderServers"), vec![vec![json!(moved)]]);
        // One that can't be kept says so.
        app.answer("reorderServers", |_| Err(crate::testing::refused("No.")));
        app.update(cx, |state, cx| state.save_server_order(cx));
        app.run(cx);
        assert!(app.toasts(cx).contains(&"Couldn't save the order of your servers.".to_string()));
        // Every icon on the rail can be dragged, which needs it drawn.
        let selector: &'static str = Box::leak(format!("rail-button-{}", moved[0]).into_boxed_str());
        assert!(VisualTestContext::from_window(app.window.into(), cx).debug_bounds(selector).is_some());
    }
}
