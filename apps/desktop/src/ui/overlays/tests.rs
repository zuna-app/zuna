//! The dialogs over the app that make and change things, used as a person uses them: a text
//! channel and a voice one made with each of their settings, one with what it says of roles,
//! one edited and deleted after the system's own question; a group made with a bot among its people, asked
//! about first; people added to one; and messages forwarded to another chat.

use gpui::TestAppContext;
use serde_json::{Value, json};

use super::*;
use crate::testing::fixtures::*;
use crate::testing::{App as Running, World, refused};

fn open(cx: &mut TestAppContext, name: &str, overlay: Overlay) -> Running {
    let mut world = World::new(name);
    world.server["getCalls"] = json!([]);
    let app = Running::open(cx, &world);
    app.update(cx, |state, cx| {
        state.settings.reduce_motion = true;
        state.select_server(SERVER, cx);
        state.set_overlay(Some(overlay), cx);
    });
    app
}

fn dialog(app: &Running, cx: &mut TestAppContext) -> Entity<Dialog> {
    app.window.update(cx, |root, _, _| root.overlay.as_ref().and_then(|(_, view)| view.clone().downcast::<Dialog>().ok())).unwrap().expect("a dialog is up")
}

fn dialog_history(app: &Running, cx: &gpui::App) -> bool {
    app.window.read(cx).ok().and_then(|root| root.overlay.as_ref().and_then(|(_, view)| view.clone().downcast::<Dialog>().ok())).is_some_and(|dialog| dialog.read(cx).history)
}

fn name(app: &Running, cx: &mut TestAppContext, text: &str) {
    let view = dialog(app, cx);
    let input = cx.read(|cx| view.read(cx).name.clone());
    input.update(cx, |input, cx| input.set_text(text, cx));
    app.run(cx);
}

/// Clicks a control, once the dialog is scrolled to bring it into the window if it's out of
/// what shows, as what a channel says of roles pushes the rest of its form down.
fn click_shown(app: &Running, cx: &mut TestAppContext, id: &str) {
    let selector: &'static str = Box::leak(id.to_string().into_boxed_str());
    let mut window = gpui::VisualTestContext::from_window(app.window.into(), cx);
    let bounds = window.debug_bounds(selector).unwrap_or_else(|| panic!("{id} is drawn"));
    let height = window.update(|window, _| window.viewport_size().height);
    if bounds.top() < gpui::px(80.) || bounds.bottom() > height - gpui::px(80.) {
        let position = gpui::point(bounds.center().x, height / 2.);
        let delta = gpui::ScrollDelta::Pixels(gpui::point(gpui::px(0.), height / 2. - bounds.center().y));
        window.simulate_event(gpui::ScrollEvent { position, delta, modifiers: gpui::Modifiers::none(), touch_phase: gpui::TouchPhase::Moved, source: gpui::ScrollSource::Pointer });
        app.run(cx);
    }
    app.click(cx, id);
}

/// Picks an entry of the menu a select opened, by its place, as a click on it does.
fn pick(app: &Running, cx: &mut TestAppContext, select: &str, entry: usize) {
    click_shown(app, cx, select);
    let label = cx.read(|cx| crate::ui::menu::open_labels(cx)).get(entry).cloned().expect("the select's menu is open");
    assert!(app.window.update(cx, |_, window, cx| crate::ui::menu::choose(&label, window, cx)).unwrap());
    app.run(cx);
}

#[test]
fn a_text_channels_name_is_written_as_one() {
    assert_eq!(text_channel_name("My New Channel!"), "my-new-channel!");
    assert_eq!(text_channel_name("trailing "), "trailing-", "a space as it's typed is a dash already");
    assert_eq!(text_channel_name("a  - b"), "a-b", "never two dashes in a row");
}

#[gpui::test]
fn channels_are_made_edited_and_deleted(cx: &mut TestAppContext) {
    let app = open(cx, "channel-dialogs", Overlay::Channel { channel_id: None, category: None });
    app.answer("createChannel", |args| if args[0]["name"] == "taken" { Err(refused("That name is taken.")) } else { Ok(json!("c-new")) });
    // A text channel, its name written as one, held back in slow mode.
    name(&app, cx, "Our Plans");
    let view = dialog(&app, cx);
    let category = cx.read(|cx| view.read(cx).channel_form.as_ref().unwrap().category.clone());
    category.update(cx, |input, cx| input.set_text("Talk", cx));
    click_shown(&app, cx, "slow-mode");
    pick(&app, cx, "slow-time", 4);
    app.click(cx, "save-channel");
    let made = app.calls_of("createChannel");
    assert_eq!((made[0][0]["name"].clone(), made[0][0]["type"].clone(), made[0][0]["category"].clone()), (json!("our-plans"), json!("text"), json!("Talk")));
    assert_eq!(made[0][0]["slowMode"], json!(60.0));
    assert_eq!(made[0][0]["permissions"], json!({}), "it says nothing of any role");
    assert_eq!(app.read(cx, |state| (state.overlay.clone(), state.servers[SERVER].active_key.clone())), (None, Some("group:c-new".into())), "a text channel opens once it's made");

    // A voice one, with its quality, screens and the switches only it has.
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::Channel { channel_id: None, category: None }), cx));
    app.click(cx, "voice");
    name(&app, cx, "  Lounge Two ");
    pick(&app, cx, "audio-quality", 1);
    pick(&app, cx, "screen-limit", 1);
    click_shown(&app, cx, "soundboard");
    click_shown(&app, cx, "watch-together");
    app.click(cx, "save-channel");
    let voice = &app.calls_of("createChannel")[1][0];
    assert_eq!((voice["type"].clone(), voice["name"].clone()), (json!("voice"), json!("Lounge Two")));
    assert!(voice.get("bitrate").is_some() && voice.get("sounds").is_some() && voice.get("watch").is_some());
    assert_eq!(app.read(cx, |state| state.overlay.clone()), None);
    // A refusal says why, and keeps the dialog.
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::Channel { channel_id: None, category: None }), cx));
    name(&app, cx, "taken");
    app.click(cx, "save-channel");
    assert!(app.toasts(cx).contains(&"That name is taken.".to_string()));
    assert!(app.read(cx, |state| state.overlay.is_some()));

    // An existing one is edited, and deleted only once the app's own question says so.
    app.answer("updateChannel", |_| Ok(Value::Null));
    app.answer("deleteChannel", |_| Ok(Value::Null));
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::Channel { channel_id: Some(LOUNGE.into()), category: None }), cx));
    app.click(cx, "save-channel");
    assert_eq!(app.calls_of("updateChannel")[0][0], json!(LOUNGE));
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::Channel { channel_id: Some(GENERAL.into()), category: None }), cx));
    app.click(cx, "delete-channel");
    assert!(app.drawn(cx, "confirm-action"), "asked over the editor");
    app.click(cx, "confirm-cancel");
    assert!(!app.drawn(cx, "confirm-action"));
    assert!(app.drawn(cx, "delete-channel"), "no goes back to the editor");
    assert!(app.calls_of("deleteChannel").is_empty());
    // Escape says no to the question alone, from the field that has focus.
    app.click(cx, "delete-channel");
    let mut window = gpui::VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_keystrokes("escape");
    app.run(cx);
    assert!(!app.drawn(cx, "confirm-action") && app.drawn(cx, "delete-channel"));
    app.click(cx, "delete-channel");
    app.click(cx, "confirm-action");
    assert_eq!(app.calls_of("deleteChannel"), vec![vec![json!(GENERAL)]]);
    assert_eq!(app.read(cx, |state| state.overlay.clone()), None);
}

/// What the channel form being edited says of each role, as it stands.
fn overrides(app: &Running, cx: &mut TestAppContext) -> std::collections::HashMap<String, ChannelOverride> {
    let view = dialog(app, cx);
    cx.read(|cx| view.read(cx).channel_form.as_ref().unwrap().overrides.clone())
}

#[gpui::test]
fn what_a_channel_says_of_roles_is_the_owners_and_admins(cx: &mut TestAppContext) {
    let app = open(cx, "channel-permissions", Overlay::Channel { channel_id: None, category: None });
    app.answer("createChannel", |_| Ok(json!("c-new")));
    // Member's first, and nothing of voice in a text channel.
    assert!(app.drawn(cx, "permission-role") && app.drawn(cx, "perm-channel.view-refuse") && !app.drawn(cx, "perm-voice.moderate-allow"));
    // Member may not see it, which makes it one only some roles see.
    click_shown(&app, cx, "perm-channel.view-refuse");
    assert_eq!(overrides(&app, cx)["member"].refused, vec!["channel.view".to_string()]);
    // Moderators may, and the list marks the role it says something of.
    click_shown(&app, cx, "permission-role");
    assert_eq!(cx.read(|cx| crate::ui::menu::open_labels(cx)), vec!["Moderators".to_string(), "Member •".to_string()]);
    assert!(app.window.update(cx, |_, window, cx| crate::ui::menu::choose("Moderators", window, cx)).unwrap());
    app.run(cx);
    click_shown(&app, cx, "perm-channel.view-allow");
    // Allowed, then as everywhere again: nothing is said of it.
    click_shown(&app, cx, "perm-messages.pin-allow");
    click_shown(&app, cx, "perm-messages.pin-inherit");
    name(&app, cx, "staff");
    app.click(cx, "save-channel");
    let made = &app.calls_of("createChannel")[0][0];
    assert_eq!(made["permissions"], json!({ "member": { "allowed": [], "refused": ["channel.view"] }, MODS: { "allowed": ["channel.view"], "refused": [] } }));

    // An existing one says what it changed after the rest of it, and nothing when nothing did.
    app.answer("updateChannel", |_| Ok(Value::Null));
    app.answer("setChannelPermissions", |_| Ok(Value::Null));
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::Channel { channel_id: Some(GENERAL.into()), category: None }), cx));
    app.click(cx, "save-channel");
    assert_eq!(app.calls_of("updateChannel").len(), 1);
    assert!(app.calls_of("setChannelPermissions").is_empty(), "nothing changed");
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::Channel { channel_id: Some(GENERAL.into()), category: None }), cx));
    assert!(!app.drawn(cx, "takes-out"));
    click_shown(&app, cx, "perm-channel.view-refuse");
    assert!(app.drawn(cx, "takes-out"), "whoever won't see it now is said to be taken out");
    app.click(cx, "save-channel");
    assert_eq!(app.calls_of("updateChannel")[1][0], json!(GENERAL));
    assert_eq!(app.calls_of("setChannelPermissions"), vec![vec![json!(GENERAL), json!({ "member": { "allowed": [], "refused": ["channel.view"] } })]]);
    let order: Vec<String> = app.calls().into_iter().map(|call| call.method).filter(|method| method == "updateChannel" || method == "setChannelPermissions").collect();
    assert_eq!(order.last().map(String::as_str), Some("setChannelPermissions"), "after the rest of it");
    // A voice channel has voice's too.
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::Channel { channel_id: Some(LOUNGE.into()), category: None }), cx));
    assert!(app.drawn(cx, "perm-voice.moderate-allow"));
}

#[gpui::test]
fn whoever_may_only_manage_channels_says_nothing_of_roles(cx: &mut TestAppContext) {
    let mut world = World::new("channel-permissions-member");
    world.server["getCalls"] = json!([]);
    world.server["getSelf"]["role"] = json!(MODS);
    world.server["getSelf"]["may"] = json!(["channels.manage"]);
    let app = Running::open(cx, &world);
    app.answer("createChannel", |_| Ok(json!("c-new")));
    app.update(cx, |state, cx| {
        state.settings.reduce_motion = true;
        state.select_server(SERVER, cx);
        state.set_overlay(Some(Overlay::Channel { channel_id: None, category: None }), cx);
    });
    assert!(!app.drawn(cx, "permission-role") && !app.drawn(cx, "perm-channel.view-refuse"));
    name(&app, cx, "plans");
    app.click(cx, "save-channel");
    assert!(app.calls_of("createChannel")[0][0].get("permissions").is_none());
}

#[gpui::test]
fn only_admins_hand_on_a_groups_history(cx: &mut TestAppContext) {
    let app = open(cx, "add-members-history", Overlay::AddMembers { group_id: GROUP.into() });
    assert!(app.drawn(cx, "history-shared"), "an admin's new members read what came before");
    // A member the roster lets add people hands on nothing from before.
    app.update(cx, |state, cx| {
        let group = state.servers.get_mut(SERVER).unwrap().conversations.iter_mut().find(|conversation| conversation.group_id.as_deref() == Some(GROUP)).unwrap();
        group.may = ["messages.send", "messages.files", "messages.react", "messages.pin", "group.add"].map(String::from).to_vec();
        cx.notify();
    });
    assert!(!app.drawn(cx, "history-shared"));
}

#[gpui::test]
fn a_group_with_a_bot_in_it_asks_first(cx: &mut TestAppContext) {
    let app = open(cx, "group-dialogs", Overlay::NewGroup);
    app.answer("createGroup", |_| Ok(json!("g-new")));
    app.answer("addMembers", |_| Ok(Value::Null));
    name(&app, cx, "Planning");
    // Its switch stays inside the dialog, beside its words, rather than pushed past its edge.
    let bounds = |cx: &mut TestAppContext, id: &'static str| gpui::VisualTestContext::from_window(app.window.into(), cx).debug_bounds(id).unwrap();
    let (switch, row) = (bounds(cx, "history"), bounds(cx, Box::leak(format!("person-{BOB}").into_boxed_str())));
    assert!(switch.right() <= row.right() + gpui::px(8.), "{switch:?} beside {row:?}");
    for id in [BOB, BOT, CAROL, CAROL] {
        app.click(cx, &format!("person-{id}"));
    }
    app.click(cx, "history");
    assert!(cx.read(|cx| dialog_history(&app, cx)), "history on");
    app.click(cx, "create");
    let view = dialog(&app, cx);
    assert!(cx.read(|cx| view.read(cx).asking), "the bot is asked about first");
    app.click(cx, "confirm-cancel");
    assert!(app.calls_of("createGroup").is_empty());
    app.click(cx, "create");
    app.click(cx, "confirm-action");
    let made = &app.calls_of("createGroup")[0];
    assert_eq!(made[0], json!("Planning"));
    let mut members: Vec<String> = serde_json::from_value(made[1].clone()).unwrap();
    members.sort();
    assert_eq!(members, vec![BOB.to_string(), BOT.to_string()], "Carol picked and unpicked");
    assert_eq!(app.read(cx, |state| state.servers[SERVER].active_key.clone()), Some("group:g-new".into()));

    // People added to a group, the bot again asked about.
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::AddMembers { group_id: DM.into() }), cx));
    app.click(cx, &format!("person-{BOT}"));
    app.click(cx, "add");
    app.click(cx, "confirm-action");
    assert_eq!(app.calls_of("addMembers"), vec![vec![json!(DM), json!([BOT])]]);
}

#[gpui::test]
fn messages_are_forwarded_to_another_chat(cx: &mut TestAppContext) {
    let app = open(cx, "forward-dialog", Overlay::Forward { server_id: SERVER.into(), group_id: DM.into(), ids: vec!["m01".into(), "m05".into()] });
    app.answer("forwardMessages", |args| if args[4] == "group:g-lab" { Err(refused("You can't write there.")) } else { Ok(Value::Null) });
    app.click(cx, &format!("forward-{SERVER}-group:{GROUP}"));
    assert!(app.toasts(cx).contains(&"You can't write there.".to_string()));
    app.click(cx, &format!("forward-{SERVER}-user:{CAROL}"));
    assert_eq!(app.calls_of("forwardMessages").last().unwrap(), &vec![json!(SERVER), json!(DM), json!(["m01", "m05"]), json!(SERVER), json!(format!("user:{CAROL}"))]);
    assert_eq!(app.read(cx, |state| (state.overlay.clone(), state.servers[SERVER].active_key.clone())), (None, Some(format!("user:{CAROL}"))));
}

#[gpui::test]
fn leaving_a_server_watching_youtube_and_joining_on_this_device(cx: &mut TestAppContext) {
    // Leaving the server signs this device out of it and forgets it here.
    let app = open(cx, "dialog-leave", Overlay::LeaveServer { server_id: SERVER.into(), from_section: None });
    app.answer("leaveServer", |_| Ok(Value::Null));
    app.click(cx, "leave");
    assert_eq!(app.calls_of("leaveServer"), vec![vec![json!(SERVER)]]);
    assert!(app.read(cx, |state| !state.servers.contains_key(SERVER)));

    // A click beside a dialog puts it away, and so does Escape.
    let app = open(cx, "dialog-beside", Overlay::LeaveServer { server_id: SERVER.into(), from_section: None });
    let mut window = gpui::VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_click(gpui::point(gpui::px(4.), gpui::px(600.)), gpui::Modifiers::none());
    app.run(cx);
    assert_eq!(app.read(cx, |state| state.overlay.clone()), None);
    std::thread::sleep(std::time::Duration::from_millis(200));
    app.update(cx, |state, cx| state.set_overlay(Some(Overlay::LeaveServer { server_id: SERVER.into(), from_section: None }), cx));
    let view = dialog(&app, cx);
    app.window.update(cx, |_, window, cx| view.read(cx).focus.clone().focus(window, cx)).unwrap();
    gpui::VisualTestContext::from_window(app.window.into(), cx).simulate_keystrokes("escape");
    app.run(cx);
    assert_eq!(app.read(cx, |state| state.overlay.clone()), None);

    // YouTube, asked about first: then a link to put on, which waits for a voice channel.
    let app = open(cx, "dialog-youtube", Overlay::WatchConsent { then_link: true });
    app.click(cx, "watch-agree");
    assert!(app.read(cx, |state| state.settings.play_youtube));
    assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(Overlay::WatchLink));
    name(&app, cx, "https://youtu.be/dQw4w9WgXcQ");
    let view = dialog(&app, cx);
    let input = cx.read(|cx| view.read(cx).name.clone());
    input.update(cx, |_, cx| cx.emit(InputEvent::Submit));
    app.run(cx);
    assert_eq!(cx.read(|cx| view.read(cx).link_error.clone()), Some("Join the voice channel to watch together.".into()));
    input.update(cx, |_, cx| cx.emit(InputEvent::Escape));
    app.run(cx);
    assert_eq!(app.read(cx, |state| state.overlay.clone()), None);
    let app = open(cx, "dialog-youtube-watch", Overlay::WatchConsent { then_link: false });
    app.click(cx, "watch-agree");
    assert_eq!(app.read(cx, |state| state.overlay.clone()), None, "the video in the room plays");

    // Another device of theirs is in a room: wherever that is, said in words, and cancelled.
    for from in [LOUNGE, GENERAL, "c-news", DM, GROUP, "g-unknown"] {
        let moving = crate::voice::VoiceMove { server_id: SERVER.into(), channel_id: if from == DM { DM.into() } else { LOUNGE.into() }, return_to: None, how: Default::default(), from: from.into() };
        let app = open(cx, &format!("dialog-move-{from}"), Overlay::MoveVoice(moving));
        assert!(app.drawn(cx, "move-voice"), "{from}");
        app.click(cx, "cancel");
        assert_eq!(app.read(cx, |state| state.overlay.clone()), None);
    }
}
