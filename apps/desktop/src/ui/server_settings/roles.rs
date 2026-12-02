//! A server's roles, in its settings, for its owner and admins, who alone manage them
//! (`RolesSection.tsx`): in their order, the server's own dragged into another, each opened to
//! edit its name, colour and permissions, each saved as it's changed, and one made at once.

use gpui::EventEmitter;
use serde_json::Value;

use super::*;
use crate::i18n::mark;
use crate::theme::RADIUS_S;

/// How long a role's name may be, as the core holds it (`MAX_ROLE_NAME`).
const MAX_NAME: usize = 32;

/// Each permission a role's editor shows, by name, with the keys of what it's called and what
/// it lets someone do, in the groups the editor shows them in.
const GROUPS: [(&str, &[(&str, &str, &str)]); 3] = [
    (
        mark("serverSettings.roles.groupServer"),
        &[
            ("server.manage", mark("roles.permissions.serverManage"), mark("roles.permissions.serverManageHint")),
            ("channels.manage", mark("roles.permissions.channelsManage"), mark("roles.permissions.channelsManageHint")),
            ("sounds.manage", mark("roles.permissions.soundsManage"), mark("roles.permissions.soundsManageHint")),
            ("emotes.manage", mark("roles.permissions.emotesManage"), mark("roles.permissions.emotesManageHint")),
            ("invites.create", mark("roles.permissions.invitesCreate"), mark("roles.permissions.invitesCreateHint")),
            ("invites.manage", mark("roles.permissions.invitesManage"), mark("roles.permissions.invitesManageHint")),
            ("members.ban", mark("roles.permissions.membersBan"), mark("roles.permissions.membersBanHint")),
            ("reports.view", mark("roles.permissions.reportsView"), mark("roles.permissions.reportsViewHint")),
            ("groups.create", mark("roles.permissions.groupsCreate"), mark("roles.permissions.groupsCreateHint")),
            ("bots.create", mark("roles.permissions.botsCreate"), mark("roles.permissions.botsCreateHint")),
        ],
    ),
    (
        mark("serverSettings.roles.groupText"),
        &[
            ("channel.view", mark("roles.permissions.channelView"), mark("roles.permissions.channelViewHint")),
            ("messages.send", mark("roles.permissions.messagesSend"), mark("roles.permissions.messagesSendHint")),
            ("messages.files", mark("roles.permissions.messagesFiles"), mark("roles.permissions.messagesFilesHint")),
            ("messages.react", mark("roles.permissions.messagesReact"), mark("roles.permissions.messagesReactHint")),
            ("messages.pin", mark("roles.permissions.messagesPin"), mark("roles.permissions.messagesPinHint")),
            ("messages.moderate", mark("roles.permissions.messagesModerate"), mark("roles.permissions.messagesModerateHint")),
            ("slow.exempt", mark("roles.permissions.slowExempt"), mark("roles.permissions.slowExemptHint")),
        ],
    ),
    (
        mark("serverSettings.roles.groupVoice"),
        &[
            ("voice.join", mark("roles.permissions.voiceJoin"), mark("roles.permissions.voiceJoinHint")),
            ("voice.speak", mark("roles.permissions.voiceSpeak"), mark("roles.permissions.voiceSpeakHint")),
            ("voice.camera", mark("roles.permissions.voiceCamera"), mark("roles.permissions.voiceCameraHint")),
            ("voice.screen", mark("roles.permissions.voiceScreen"), mark("roles.permissions.voiceScreenHint")),
            ("voice.sounds", mark("roles.permissions.voiceSounds"), mark("roles.permissions.voiceSoundsHint")),
            ("voice.watch", mark("roles.permissions.voiceWatch"), mark("roles.permissions.voiceWatchHint")),
            ("voice.moderate", mark("roles.permissions.voiceModerate"), mark("roles.permissions.voiceModerateHint")),
        ],
    ),
];

/// The keys of the palette's colours' names, by number from 1, for those who can't tell them apart.
const COLOUR_NAMES: [&str; 12] = [
    mark("roles.colours.red"),
    mark("roles.colours.orange"),
    mark("roles.colours.amber"),
    mark("roles.colours.green"),
    mark("roles.colours.teal"),
    mark("roles.colours.cyan"),
    mark("roles.colours.blue"),
    mark("roles.colours.indigo"),
    mark("roles.colours.violet"),
    mark("roles.colours.pink"),
    mark("roles.colours.brown"),
    mark("roles.colours.grey"),
];

/// Said when Escape is pressed in a role's name, for the settings to do what Escape does there.
pub struct Escaped;

/// One of the server's own roles, dragged to another place among them.
#[derive(Clone)]
pub struct RoleDrag {
    id: String,
    name: String,
}

impl Render for RoleDrag {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = theme(cx);
        div().px(px(10.)).py(px(6.)).rounded(RADIUS_S).bg(theme.bg3).border_1().border_color(theme.line_strong).shadow(shadow_m()).text_size(px(14.)).text_color(theme.text1).child(self.name.clone())
    }
}

/// How many people hold a role, bots aside, as they hold none.
fn holders(server: &ServerState, role: &RoleView) -> usize {
    server.users.values().filter(|user| user.bot.is_none() && !user.deleted && !user.banned && server.role_of(user).is_some_and(|held| held.id == role.id)).count()
}

/// What a built-in role is, beside its people.
fn hint_of(role: &RoleView) -> Option<&'static str> {
    match role.builtin.as_deref() {
        Some("owner") => Some(t("serverSettings.roles.ownerHint")),
        Some("admin") => Some(t("serverSettings.roles.adminHint")),
        Some("member") => Some(t("serverSettings.roles.memberHint")),
        _ => None,
    }
}

/// A section's heading among a role's permissions (`.settings-subhead`).
fn subhead(text: &str, cx: &gpui::App) -> AnyElement {
    div().mt(px(8.)).text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(theme(cx).text3).child(text.to_uppercase()).into_any_element()
}

pub struct ServerRoles {
    state: Entity<AppState>,
    /// The role whose editor is open, by ID, which shows once the server lists it.
    editing: Option<String>,
    /// The open role's name as typed, and the role it was filled in from.
    name: Entity<TextInput>,
    named: Option<String>,
    /// The role being dragged, and the order of the server's own while it is, which is kept
    /// once it's let go of until the core has it.
    dragging: Option<String>,
    drag_order: Option<Vec<String>>,
    /// Whether deleting the open role is being asked about.
    deleting: bool,
    busy: bool,
    _subscriptions: Vec<Subscription>,
}

impl EventEmitter<Escaped> for ServerRoles {}

impl ServerRoles {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let name = cx.new(|cx| TextInput::new(cx, ""));
        let subscriptions = vec![
            cx.observe(&state, |_, _, cx| cx.notify()),
            cx.subscribe(&name, |view, _, event: &InputEvent, cx| {
                match event {
                    InputEvent::Submit => view.save_name(cx),
                    InputEvent::Escape => cx.emit(Escaped),
                    _ => {}
                }
                cx.notify();
            }),
        ];
        ServerRoles { state, editing: None, name, named: None, dragging: None, drag_order: None, deleting: false, busy: false, _subscriptions: subscriptions }
    }

    /// The role whose editor is open, once the server lists it.
    fn open_role(&self, cx: &gpui::App) -> Option<RoleView> {
        let id = self.editing.as_deref()?;
        self.state.read(cx).active()?.roles.iter().find(|role| role.id == id).cloned()
    }

    /// Back to the list, from a role's editor.
    pub(super) fn back(&mut self, cx: &mut Context<Self>) {
        self.editing = None;
        self.deleting = false;
        cx.notify();
    }

    fn open(&mut self, id: String, cx: &mut Context<Self>) {
        self.editing = Some(id);
        self.named = None;
        self.deleting = false;
        cx.notify();
    }

    /// Calls the server's session, with a toast if it fails, and `then` with its answer if it doesn't.
    fn call(&mut self, method: &'static str, args: Vec<Value>, then: impl FnOnce(&mut Self, Value, &mut Context<Self>) + 'static, cx: &mut Context<Self>) {
        let Some(server) = self.state.read(cx).active_server.clone() else { return };
        let call = self.state.read(cx).core.call(Some(&server), method, args);
        self.busy = true;
        cx.notify();
        cx.spawn(async move |view, cx| {
            let result = call.await;
            view.update(cx, |view, cx| {
                view.busy = false;
                match result {
                    Ok(value) => then(view, value, cx),
                    Err(error) => view.state.update(cx, |state, cx| state.toast(error.message, ToastKind::Error, cx)),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Makes a role at once, named for now, with no colour and what Member may do, and opens it.
    fn create(&mut self, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let permissions = self.state.read(cx).active().and_then(|server| server.roles.iter().find(|role| role.is("member"))).map(|role| role.permissions.clone()).unwrap_or_default();
        let made = json!({ "name": t("serverSettings.roles.newName"), "colour": 0, "permissions": permissions });
        self.call(
            "createRole",
            vec![made],
            |view, id, cx| {
                if let Some(id) = id.as_str() {
                    view.open(id.to_string(), cx);
                }
            },
            cx,
        );
    }

    fn change(&mut self, id: &str, changes: Value, cx: &mut Context<Self>) {
        self.call("updateRole", vec![json!(id), changes], |_, _, _| {}, cx);
    }

    fn save_name(&mut self, cx: &mut Context<Self>) {
        let Some(role) = self.open_role(cx).filter(|role| role.builtin.is_none()) else { return };
        let name: String = self.name.read(cx).text().trim().chars().take(MAX_NAME).collect();
        let name = name.trim_end().to_string();
        if name.is_empty() || name == role.name || self.busy {
            return;
        }
        self.change(&role.id, json!({ "name": name }), cx);
    }

    /// Gives a role a permission it hasn't, or takes one it has.
    fn toggle(&mut self, role: &RoleView, permission: &str, cx: &mut Context<Self>) {
        let on = !role.permissions.iter().any(|held| held == permission);
        let mut next: Vec<String> = role.permissions.iter().filter(|held| *held != permission).cloned().collect();
        if on {
            next.push(permission.to_string());
        }
        self.change(&role.id, json!({ "permissions": next }), cx);
    }

    /// Asks before the open role is deleted, over all of the settings, which is why they draw it.
    pub(super) fn delete_confirm(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.deleting {
            return None;
        }
        let role = self.open_role(cx)?;
        let (cancel, delete) = (cx.entity().downgrade(), cx.entity().downgrade());
        let id = role.id.clone();
        Some(crate::ui::overlays::confirm(
            t("serverSettings.roles.delete").to_string(),
            t("serverSettings.roles.delete"),
            tr!("serverSettings.roles.deleteConfirm", name = role.shown_name()),
            move |_, cx| {
                cancel
                    .update(cx, |view, cx| {
                        view.deleting = false;
                        cx.notify();
                    })
                    .ok();
            },
            move |_, cx| {
                delete
                    .update(cx, |view, cx| {
                        view.deleting = false;
                        view.call("deleteRole", vec![json!(id)], |view, _, cx| view.back(cx), cx);
                    })
                    .ok();
            },
            cx,
        ))
    }

    /// Says no to deleting the role being asked about, and whether one was.
    pub(super) fn cancel_delete(&mut self, cx: &mut Context<Self>) -> bool {
        let asking = std::mem::take(&mut self.deleting);
        if asking {
            cx.notify();
        }
        asking
    }

    /// Moves the role being dragged to where another is, once the pointer is past that one's
    /// middle the way it's going, as a channel is dragged.
    pub(super) fn drag_role_over(&mut self, drag: &RoleDrag, target: &str, order: &[String], past_middle: f32, cx: &mut Context<Self>) {
        if self.dragging.as_deref() != Some(drag.id.as_str()) {
            self.dragging = Some(drag.id.clone());
            cx.notify();
        }
        if drag.id == target {
            return;
        }
        let mut next = self.drag_order.clone().unwrap_or_else(|| order.to_vec());
        let (Some(from), Some(to)) = (next.iter().position(|id| *id == drag.id), next.iter().position(|id| id == target)) else { return };
        if (from < to && past_middle < 0.) || (from > to && past_middle > 0.) {
            return;
        }
        let moved = next.remove(from);
        next.insert(to, moved);
        self.drag_order = Some(next);
        cx.notify();
    }

    /// Puts the server's own roles in the order one was dragged into, shown until the core has it.
    pub(super) fn drop_role(&mut self, cx: &mut Context<Self>) {
        self.dragging = None;
        cx.notify();
        let Some(order) = self.drag_order.clone() else { return };
        let Some(server) = self.state.read(cx).active_server.clone() else { return };
        let call = self.state.read(cx).core.call(Some(&server), "orderRoles", vec![json!(order)]);
        cx.spawn(async move |view, cx| {
            let result = call.await;
            view.update(cx, |view, cx| {
                if let Err(error) = result {
                    view.state.update(cx, |state, cx| state.toast(error.message, ToastKind::Error, cx));
                }
                view.drag_order = None;
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// A role in the list: its dot, its name in its colour, how many hold it, and what a built-in one is.
    fn role_row(&self, server: &ServerState, role: &RoleView, handle: bool, cx: &gpui::App) -> gpui::Stateful<gpui::Div> {
        let theme = theme(cx);
        let mut about = tr!("serverSettings.roles.people", count = holders(server, role));
        if let Some(hint) = hint_of(role) {
            about = format!("{about} · {hint}");
        }
        named_div(SharedString::from(format!("role-{}", role.id)))
            .w_full()
            .flex()
            .items_center()
            .gap(px(11.))
            .px(px(10.))
            .py(px(8.))
            .rounded(RADIUS_M)
            .bg(theme.bg2)
            .text_size(px(13.5))
            .when(handle, |el| el.child(icon("grip-vertical", 15., theme.text3)))
            .child(role_dot(role.colour, 12., cx))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .child(div().one_line().font_weight(FontWeight::MEDIUM).text_color(crate::theme::role_colour(role.colour).unwrap_or(theme.text1)).child(role.shown_name()))
                    .child(div().text_size(px(12.)).text_color(theme.text3).child(about)),
            )
    }

    fn list(&mut self, server: &ServerState, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let busy = self.busy;
        let mut own: Vec<RoleView> = server.roles.iter().filter(|role| role.builtin.is_none()).cloned().collect();
        if let Some(dragged) = &self.drag_order {
            own.sort_by_key(|role| dragged.iter().position(|id| *id == role.id).unwrap_or(usize::MAX));
        }
        let order: Vec<String> = own.iter().map(|role| role.id.clone()).collect();
        let reorders = own.len() > 1;
        let builtin = |id: &str| server.roles.iter().find(|role| role.is(id));
        let mut rows = div().flex().flex_col().gap(px(2.));
        for id in ["owner", "admin"] {
            if let Some(role) = builtin(id) {
                rows = rows.child(self.role_row(server, role, false, cx));
            }
        }
        let mut ordered = div()
            .flex()
            .flex_col()
            .gap(px(2.))
            // A dragged role stays where it was dragged to, wherever it's let go of.
            .on_drop(cx.listener(|view, _: &RoleDrag, _, cx| view.drop_role(cx)))
            .on_mouse_up_out(
                gpui::MouseButton::Left,
                cx.listener(|view, _, _, cx| {
                    if view.dragging.is_some() {
                        view.drop_role(cx);
                    }
                }),
            );
        for role in &own {
            let id = role.id.clone();
            let mut row = self.role_row(server, role, reorders, cx).cursor_pointer().hover(move |style| style.bg(theme.bg3)).on_click(cx.listener(move |view, _, _, cx| view.open(id.clone(), cx)));
            if !reorders {
                ordered = ordered.child(row);
                continue;
            }
            row = row
                .on_drag(RoleDrag { id: role.id.clone(), name: role.shown_name() }, |drag, _, _, cx| cx.new(|_| drag.clone()))
                // Where the dragged role will land, as the others make way for it.
                .when(self.dragging.as_deref() == Some(role.id.as_str()), |el| el.bg(theme.hover_strong));
            let (target, order) = (role.id.clone(), order.clone());
            ordered = ordered.child(
                div()
                    .on_drag_move(cx.listener(move |view, event: &gpui::DragMoveEvent<RoleDrag>, _, cx| {
                        let position = event.event.position;
                        if event.bounds.contains(&position) {
                            let drag = event.drag(cx).clone();
                            view.drag_role_over(&drag, &target, &order, f32::from(position.y - event.bounds.center().y), cx);
                        }
                    }))
                    .child(crate::ui::motion::sliding(format!("role-{}", role.id), scroll_handle("server-settings-content"), row)),
            );
        }
        rows = rows.child(ordered);
        if let Some(member) = builtin("member") {
            rows = rows.child(self.role_row(server, member, false, cx).cursor_pointer().hover(move |style| style.bg(theme.bg3)).on_click(cx.listener(|view, _, _, cx| view.open("member".into(), cx))));
        }
        let mut parts = vec![
            ServerSettings::heading(t("serverSettings.sections.roles")),
            ServerSettings::lead(t("serverSettings.roles.lead"), cx),
            div()
                .flex()
                .child(
                    button("create-role", ButtonKind::Primary, ButtonSize::Normal, busy, cx)
                        .child(if busy { spinner(15., theme.text3).into_any_element() } else { icon("plus", 15., theme.on_accent).into_any_element() })
                        .child(t("serverSettings.roles.create"))
                        .when(!busy, |el| el.on_click(cx.listener(|view, _, _, cx| view.create(cx)))),
                )
                .into_any_element(),
            rows.into_any_element(),
        ];
        if reorders {
            parts.push(div().text_size(px(12.5)).text_color(theme.text3).child(t("serverSettings.roles.orderHint")).into_any_element());
        }
        parts
    }

    /// One role's name, colour and permissions, each saved as it's changed, and deleting it.
    /// Member's has no name or colour of its own.
    fn editor(&mut self, role: RoleView, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let busy = self.busy;
        let own = role.builtin.is_none();
        if self.named.as_deref() != Some(role.id.as_str()) {
            self.named = Some(role.id.clone());
            let name = role.name.clone();
            self.name.update(cx, |input, cx| input.set_text(name, cx));
        }
        let colour = crate::theme::role_colour(role.colour);
        let mut parts = vec![
            div()
                .flex()
                .ml(px(-8.))
                .child(button("role-back", ButtonKind::Ghost, ButtonSize::Normal, false, cx).gap(px(4.)).child(icon("chevron-left", 16., theme.text2)).child(t("serverSettings.sections.roles")).on_click(cx.listener(|view, _, _, cx| view.back(cx))))
                .into_any_element(),
            div()
                .flex()
                .items_center()
                .gap(px(10.))
                .child(role_dot(role.colour, 14., cx))
                .child(div().min_w_0().one_line().text_size(px(20.)).font_weight(FontWeight::SEMIBOLD).text_color(colour.unwrap_or(theme.text1)).child(role.shown_name()))
                .into_any_element(),
        ];
        if role.is("member") {
            parts.push(ServerSettings::lead(t("serverSettings.roles.memberHint"), cx));
        }
        if own {
            let typed: String = self.name.read(cx).text().trim().to_string();
            let unchanged = typed.is_empty() || typed == role.name || busy;
            parts.push(
                div()
                    .flex()
                    .items_end()
                    .gap(px(10.))
                    .child(div().flex_1().min_w_0().child(field(Some(t("serverSettings.roles.name")), self.name.clone(), None, None, false, None, cx)))
                    .child(button("save-role-name", ButtonKind::Primary, ButtonSize::Normal, unchanged, cx).h(px(40.)).child(t("common.saveChanges")).when(!unchanged, |el| el.on_click(cx.listener(|view, _, _, cx| view.save_name(cx)))))
                    .into_any_element(),
            );
            let mut swatches = div().flex().flex_wrap().gap(px(8.));
            for number in 0..=COLOUR_NAMES.len() as u32 {
                let label = if number == 0 { t("serverSettings.roles.noColour") } else { t(COLOUR_NAMES[number as usize - 1]) };
                let chosen = role.colour == number;
                let fill = crate::theme::role_colour(number);
                let id = role.id.clone();
                swatches = swatches.child(
                    named_div(SharedString::from(format!("role-colour-{number}")))
                        .relative()
                        .size(px(28.))
                        .rounded_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .border_2()
                        .border_color(if chosen { theme.text1 } else { gpui::transparent_black() })
                        .bg(fill.unwrap_or(theme.bg3))
                        .when(fill.is_none(), |el| el.child(div().absolute().inset_0().rounded_full().border_1().border_color(theme.text3)))
                        .when(chosen, |el| el.child(icon("check", 13., if fill.is_some() { crate::theme::color(crate::theme::hex(0x111111)) } else { theme.text1 })))
                        .tooltip(tooltip(label))
                        .on_click(cx.listener(move |view, _, _, cx| view.change(&id, json!({ "colour": number }), cx))),
                );
            }
            parts.push(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(5.))
                    .child(div().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).text_color(theme.text2).child(t("serverSettings.roles.colour")))
                    .child(swatches)
                    .child(div().text_size(px(12.5)).text_color(theme.text3).child(t("serverSettings.roles.colourHint")))
                    .into_any_element(),
            );
        }
        parts.push(ServerSettings::divider(cx));
        parts.push(subhead(t("serverSettings.roles.permissions"), cx));
        for (title, permissions) in GROUPS {
            parts.push(subhead(t(title), cx));
            for (name, label, hint) in permissions.iter().copied() {
                let held = role.permissions.iter().any(|permission| permission == name);
                let toggled = role.clone();
                let control = switch(SharedString::from(format!("role-permission-{name}")), held, cx).on_click(cx.listener(move |view, _, _, cx| view.toggle(&toggled, name, cx)));
                parts.push(ServerSettings::row(t(label), Some(t(hint)), control.into_any_element(), cx));
            }
        }
        if own {
            parts.push(ServerSettings::divider(cx));
            parts.push(
                div()
                    .flex()
                    .child(
                        button("delete-role", ButtonKind::Danger, ButtonSize::Normal, busy, cx)
                            .child(icon("trash", 15., theme.red))
                            .child(t("serverSettings.roles.delete"))
                            .when(!busy, |el| {
                                el.on_click(cx.listener(|view, _, _, cx| {
                                    view.deleting = true;
                                    cx.notify();
                                }))
                            }),
                    )
                    .into_any_element(),
            );
        }
        parts
    }
}

impl Render for ServerRoles {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(server) = self.state.read(cx).active().cloned() else { return div().into_any_element() };
        let parts = match self.open_role(cx) {
            Some(role) => self.editor(role, cx),
            None => self.list(&server, cx),
        };
        div().flex().flex_col().gap(px(14.)).children(parts).into_any_element()
    }
}

#[cfg(test)]
mod tests {
    //! A server's roles in its settings, as its owner uses them: the list in its order, a role
    //! opened and renamed, coloured, its permissions switched and deleted after asking; Member's
    //! permissions alone; and a role made, opened as it's listed, and dragged above another.

    use gpui::TestAppContext;
    use serde_json::{Value, json};

    use super::*;
    use crate::state::Overlay;
    use crate::testing::fixtures::*;
    use crate::testing::{App as Running, World};

    fn open(cx: &mut TestAppContext, name: &str) -> Running {
        let mut world = World::new(name);
        world.server["getCalls"] = json!([]);
        let app = Running::open(cx, &world);
        for method in ["updateRole", "deleteRole", "orderRoles"] {
            app.answer(method, |_| Ok(Value::Null));
        }
        app.update(cx, |state, cx| {
            state.settings.reduce_motion = true;
            state.select_server(SERVER, cx);
            state.set_overlay(Some(Overlay::ServerSettings { section: Some("roles".into()) }), cx);
        });
        app
    }

    fn page(app: &Running, cx: &mut TestAppContext) -> Entity<ServerRoles> {
        let settings = app.window.update(cx, |root, _, _| root.settings.as_ref().and_then(|(_, view)| view.clone().downcast::<ServerSettings>().ok())).unwrap().expect("the server's settings are open");
        cx.read(|cx| settings.read(cx).roles()).expect("Roles is open")
    }

    /// Clicks a control, once the settings are scrolled to bring it into the window if it's out of
    /// what shows, as the role's permissions are below its name and colour.
    fn click_shown(app: &Running, cx: &mut TestAppContext, id: &str) {
        let selector: &'static str = Box::leak(id.to_string().into_boxed_str());
        let mut window = gpui::VisualTestContext::from_window(app.window.into(), cx);
        let bounds = window.debug_bounds(selector).unwrap_or_else(|| panic!("{id} is drawn"));
        let height = window.update(|window, _| window.viewport_size().height);
        if bounds.top() < gpui::px(60.) || bounds.bottom() > height - gpui::px(20.) {
            let position = gpui::point(bounds.center().x, gpui::px(300.));
            let delta = gpui::ScrollDelta::Pixels(gpui::point(gpui::px(0.), height / 2. - bounds.center().y));
            window.simulate_event(gpui::ScrollEvent { position, delta, modifiers: gpui::Modifiers::none(), touch_phase: gpui::TouchPhase::Moved, source: gpui::ScrollSource::Pointer });
            app.run(cx);
        }
        app.click(cx, id);
    }

    /// What a role may do, as the fixtures' `getRoles` has it.
    fn permissions_of(id: &str) -> Vec<Value> {
        roles().as_array().unwrap().iter().find(|role| role["id"] == id).unwrap()["permissions"].as_array().unwrap().clone()
    }

    #[gpui::test]
    fn roles_are_listed_and_one_is_edited_and_deleted(cx: &mut TestAppContext) {
        let app = open(cx, "server-roles");
        // In their order, the owner's and Admin first, which can't be opened.
        let top = |app: &Running, cx: &mut TestAppContext, id: &str| gpui::VisualTestContext::from_window(app.window.into(), cx).debug_bounds(Box::leak(format!("role-{id}").into_boxed_str())).expect("listed").top();
        let order: Vec<_> = ["owner", "admin", MODS, "member"].iter().map(|id| top(&app, cx, id)).collect();
        assert!(order.windows(2).all(|pair| pair[0] < pair[1]), "in the roles' order: {order:?}");
        app.click(cx, "role-owner");
        app.click(cx, "role-admin");
        assert!(!app.drawn(cx, "role-back"), "neither the owner's nor Admin opens");
        // One of the server's own opens in its editor.
        app.click(cx, &format!("role-{MODS}"));
        assert!(app.drawn(cx, "role-back") && app.drawn(cx, "delete-role"));
        assert!((0..=12).all(|colour| app.drawn(cx, &format!("role-colour-{colour}"))), "no colour and the palette's twelve");
        let view = page(&app, cx);
        let name = cx.read(|cx| view.read(cx).name.clone());
        assert_eq!(cx.read(|cx| name.read(cx).text().to_string()), "Moderators");
        // A permission switched is saved at once, with the rest it holds.
        click_shown(&app, cx, "role-permission-messages.pin");
        let without_pin: Vec<Value> = permissions_of(MODS).into_iter().filter(|permission| permission != "messages.pin").collect();
        assert_eq!(app.calls_of("updateRole"), vec![vec![json!(MODS), json!({ "permissions": without_pin })]]);
        click_shown(&app, cx, "role-permission-voice.moderate");
        let mut with_voice = permissions_of(MODS);
        with_voice.push(json!("voice.moderate"));
        assert_eq!(app.calls_of("updateRole")[1], vec![json!(MODS), json!({ "permissions": with_voice })]);
        // So is a colour picked.
        click_shown(&app, cx, "role-colour-7");
        assert_eq!(app.calls_of("updateRole")[2], vec![json!(MODS), json!({ "colour": 7 })]);
        // A name, once it's changed, and cut to 32 characters.
        click_shown(&app, cx, "save-role-name");
        assert_eq!(app.calls_of("updateRole").len(), 3, "nothing to save while it's the same");
        name.update(cx, |input, cx| input.set_text(format!("  Helpers{}  ", "!".repeat(40)), cx));
        app.run(cx);
        click_shown(&app, cx, "save-role-name");
        assert_eq!(app.calls_of("updateRole")[3], vec![json!(MODS), json!({ "name": format!("Helpers{}", "!".repeat(25)) })]);
        // Deleted only once the question is answered, which goes back to the list.
        click_shown(&app, cx, "delete-role");
        app.click(cx, "confirm-cancel");
        assert!(app.calls_of("deleteRole").is_empty());
        click_shown(&app, cx, "delete-role");
        app.click(cx, "confirm-action");
        assert_eq!(app.calls_of("deleteRole"), vec![vec![json!(MODS)]]);
        assert!(!app.drawn(cx, "role-back") && app.drawn(cx, "role-member"));
    }

    #[gpui::test]
    fn members_role_has_its_permissions_alone(cx: &mut TestAppContext) {
        let app = open(cx, "server-roles-member");
        app.click(cx, "role-member");
        assert!(app.drawn(cx, "role-back"));
        assert!(!app.drawn(cx, "save-role-name") && !app.drawn(cx, "role-colour-0") && !app.drawn(cx, "delete-role"), "Member has no name or colour of its own, and stays");
        click_shown(&app, cx, "role-permission-voice.camera");
        let without: Vec<Value> = permissions_of("member").into_iter().filter(|permission| permission != "voice.camera").collect();
        assert_eq!(app.calls_of("updateRole"), vec![vec![json!("member"), json!({ "permissions": without })]]);
        // Back to the list.
        click_shown(&app, cx, "role-back");
        assert!(app.drawn(cx, "create-role") && !app.drawn(cx, "role-back"));
    }

    #[gpui::test]
    fn a_role_is_made_opened_and_put_in_order(cx: &mut TestAppContext) {
        let app = open(cx, "server-roles-new");
        app.answer("createRole", |_| Ok(json!("r-new")));
        app.click(cx, "create-role");
        assert_eq!(app.calls_of("createRole"), vec![vec![json!({ "name": "New role", "colour": 0, "permissions": permissions_of("member") })]]);
        assert!(!app.drawn(cx, "role-back"), "the list stays until the role is listed");
        // Once the core says the roles changed, it's there, open, under the server's own.
        let mut listed = roles().as_array().unwrap().clone();
        listed.insert(3, json!({ "id": "r-new", "builtin": null, "name": "New role", "colour": 0, "position": 3, "permissions": permissions_of("member"), "unreadable": false }));
        let answer = json!(listed);
        app.answer("getRoles", move |_| Ok(answer.clone()));
        app.event(cx, json!({ "type": "roles", "serverId": SERVER }));
        assert!(app.drawn(cx, "role-back") && app.drawn(cx, "save-role-name"));
        let view = page(&app, cx);
        assert_eq!(cx.read(|cx| view.read(cx).name.read(cx).text().to_string()), "New role");
        // Two of the server's own are dragged into another order, saved as they're let go of.
        app.click(cx, "role-back");
        assert!(app.drawn(cx, &format!("role-{MODS}")) && app.drawn(cx, "role-r-new"));
        let drag = RoleDrag { id: "r-new".into(), name: "New role".into() };
        let order = vec![MODS.to_string(), "r-new".to_string()];
        view.update(cx, |view, cx| view.drag_role_over(&drag, MODS, &order, 5., cx));
        assert_eq!(cx.read(|cx| view.read(cx).drag_order.clone()), None, "not past its middle the way it's going");
        view.update(cx, |view, cx| view.drag_role_over(&drag, MODS, &order, -5., cx));
        assert_eq!(cx.read(|cx| view.read(cx).drag_order.clone()), Some(vec!["r-new".to_string(), MODS.to_string()]));
        view.update(cx, |view, cx| view.drop_role(cx));
        app.run(cx);
        assert_eq!(app.calls_of("orderRoles"), vec![vec![json!(["r-new", MODS])]]);
        assert_eq!(cx.read(|cx| view.read(cx).drag_order.clone()), None, "the core has it");
        // Escape in a role's name is the settings' own Escape, which closes them.
        app.click(cx, "role-r-new");
        let name = cx.read(|cx| view.read(cx).name.clone());
        app.window.update(cx, |_, window, cx| gpui::Focusable::focus_handle(name.read(cx), cx).focus(window, cx)).unwrap();
        app.run(cx);
        gpui::VisualTestContext::from_window(app.window.into(), cx).simulate_keystrokes("escape");
        app.run(cx);
        assert_eq!(app.read(cx, |state| state.overlay.clone()), None);
    }
}
