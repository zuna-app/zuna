//! A chat's details beside it, used as a person uses them: someone's chat, with their report
//! and its disappearing messages; a group, renamed, its people and what can be done to each,
//! its history, leaving and deleting it; and a channel, edited and muted.

use gpui::TestAppContext;
use serde_json::{Value, json};

use super::*;
use crate::state::{Panel, SharedKind};
use crate::testing::fixtures::*;
use crate::testing::{App as Running, World};

/// The app on a chat with its details open, with nothing ringing to cover the window's top.
fn open(cx: &mut TestAppContext, name: &str, key: &str, change: impl FnOnce(&mut World)) -> Running {
    let mut world = World::new(name);
    world.server["getCalls"] = json!([]);
    change(&mut world);
    let app = Running::open(cx, &world);
    for method in ["updateGroupMeta", "removeMember", "setBlocked", "reportUser", "setDisappearing", "leaveGroup", "deleteGroup", "setHistoryVisible", "mute", "unmute", "setGroupRole"] {
        app.answer(method, |_| Ok(Value::Null));
    }
    app.update(cx, |state, cx| {
        state.settings.reduce_motion = true;
        state.select_server(SERVER, cx);
        state.select_conversation(Some(key.to_string()), cx);
    });
    app.update(cx, |state, cx| state.toggle_panel(Panel::Info, cx));
    app
}

/// Picks an entry of the menu just opened, by its place among the entries, as a click on it does.
fn pick(app: &Running, cx: &mut TestAppContext, entry: usize) {
    let label = cx.read(|cx| crate::ui::menu::open_labels(cx)).get(entry).cloned().expect("a menu is open with that many entries");
    assert!(app.window.update(cx, |_, window, cx| crate::ui::menu::choose(&label, window, cx)).unwrap());
    app.run(cx);
}

/// Scrolls the details down, over where `near` is, so what's at their end is in the window.
fn scroll_to_end(app: &Running, cx: &mut TestAppContext, near: &'static str) {
    let mut window = gpui::VisualTestContext::from_window(app.window.into(), cx);
    let at = window.debug_bounds(near).expect("drawn").center();
    let position = gpui::point(at.x, gpui::px(600.));
    window.simulate_event(gpui::ScrollEvent { position, delta: gpui::ScrollDelta::Pixels(gpui::point(gpui::px(0.), gpui::px(-2000.))), modifiers: gpui::Modifiers::none(), touch_phase: gpui::TouchPhase::Moved, source: gpui::ScrollSource::Pointer });
    app.run(cx);
}

fn panel(app: &Running, cx: &mut TestAppContext) -> Entity<SidePanel> {
    let chat = app.window.update(cx, |root, _, _| root.open_chat()).unwrap().expect("a chat is open");
    cx.read(|cx| chat.read(cx).side_panel()).expect("the details are open")
}

#[gpui::test]
fn someones_role_is_on_their_profile(cx: &mut TestAppContext) {
    let app = open(cx, "panel-role", &format!("user:{CAROL}"), |_| {});
    assert!(app.drawn(cx, "profile-role"), "Carol is an admin");
    // Nothing for Member's, which everyone without another holds.
    app.update(cx, |state, cx| {
        state.servers.get_mut(SERVER).unwrap().users.get_mut(CAROL).unwrap().role = "member".into();
        cx.notify();
    });
    assert!(!app.drawn(cx, "profile-role"));
}

#[gpui::test]
fn someones_chat_reports_them_and_times_its_messages(cx: &mut TestAppContext) {
    let app = open(cx, "panel-dm", &format!("user:{BOB}"), |_| {});
    // Notifications: muted for a while from the switch.
    app.click(cx, "notifications");
    pick(&app, cx, 0);
    assert_eq!(app.calls_of("mute")[0][0], json!(format!("user:{BOB}")));
    // Disappearing messages, from a menu of how long.
    app.click(cx, "disappearing");
    pick(&app, cx, 2);
    assert_eq!(app.calls_of("setDisappearing"), vec![vec![json!(DM), json!(86400.0)]]);
    // A report, for a reason the menu gives, said to have gone.
    app.click(cx, "report");
    pick(&app, cx, 0);
    assert_eq!(app.calls_of("reportUser")[0][0], json!(BOB));
    assert!(app.toasts(cx).contains(&"Reported to the server's admins".to_string()));
}

#[gpui::test]
fn a_group_is_renamed_and_its_people_managed(cx: &mut TestAppContext) {
    let group = format!("group:{GROUP}");
    let app = open(cx, "panel-group", &group, |world| {
        world.server["getConversations"][1]["muted"] = json!(false);
    });
    // Renamed from its card, or not.
    app.click(cx, "edit-group");
    let view = panel(&app, cx);
    let (name, description) = cx.read(|cx| (view.read(cx).edit_name.clone(), view.read(cx).edit_description.clone()));
    assert_eq!(cx.read(|cx| name.read(cx).text().to_string()), "The lab");
    app.click(cx, "cancel-edit");
    assert!(app.calls_of("updateGroupMeta").is_empty());
    app.click(cx, "edit-group");
    name.update(cx, |input, cx| input.set_text("  ", cx));
    description.update(cx, |input, cx| input.set_text("Where we build", cx));
    app.run(cx);
    app.click(cx, "save-edit");
    assert_eq!(app.calls_of("updateGroupMeta"), vec![vec![json!(GROUP), json!({ "name": "The lab", "description": "Where we build" })]], "an emptied name keeps the one it had");
    // Someone in it, from their row: what an admin can do to them.
    app.click(cx, &format!("member-{CAROL}"));
    let entries: Vec<String> = cx.read(|cx| crate::ui::menu::open_labels(cx));
    assert!(entries.iter().any(|entry| entry == "Remove from group"), "{entries:?}");
    let remove = entries.iter().position(|entry| entry == "Remove from group").unwrap();
    pick(&app, cx, remove);
    assert_eq!(app.calls_of("removeMember"), vec![vec![json!(GROUP), json!(CAROL)]]);
    app.click(cx, &format!("member-{BOB}"));
    let entries: Vec<String> = cx.read(|cx| crate::ui::menu::open_labels(cx));
    let block = entries.iter().position(|entry| entry == "Block").unwrap();
    pick(&app, cx, block);
    assert_eq!(app.calls_of("setBlocked"), vec![vec![json!(BOB), json!(true)]]);
    app.click(cx, &format!("member-{BOB}"));
    pick(&app, cx, 0);
    assert_eq!(app.read(cx, |state| state.servers[SERVER].active_key.clone()), Some(format!("user:{BOB}")), "Message opens their chat");
    // Leaving and deleting it.
    app.update(cx, |state, cx| state.select_conversation(Some(group.clone()), cx));
    app.update(cx, |state, cx| state.toggle_panel(Panel::Info, cx));
    scroll_to_end(&app, cx, "leave-group");
    app.click(cx, "delete-group");
    assert_eq!(app.calls_of("deleteGroup"), vec![vec![json!(GROUP)]]);
    app.update(cx, |state, cx| state.select_conversation(Some(group.clone()), cx));
    app.update(cx, |state, cx| state.toggle_panel(Panel::Info, cx));
    scroll_to_end(&app, cx, "leave-group");
    app.click(cx, "leave-group");
    assert_eq!(app.calls_of("leaveGroup"), vec![vec![json!(GROUP)]]);
    assert_eq!(app.read(cx, |state| state.servers[SERVER].active_key.clone()), None);
}

#[gpui::test]
fn a_channels_details_edit_and_mute_it(cx: &mut TestAppContext) {
    let app = open(cx, "panel-channel", &format!("group:{GENERAL}"), |_| {});
    app.click(cx, "channel-mute");
    pick(&app, cx, 4);
    assert_eq!(app.calls_of("mute"), vec![vec![json!(format!("group:{GENERAL}"))]], "until unmuted");
    app.click(cx, "edit-channel");
    assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(crate::state::Overlay::Channel { channel_id: Some(GENERAL.into()), category: None }));
    // A muted one is unmuted at once.
    let app = open(cx, "panel-channel-muted", &format!("group:{GENERAL}"), |world| {
        world.server["getChannels"][0]["conversation"]["muted"] = json!(true);
    });
    app.click(cx, "channel-mute");
    assert_eq!(app.calls_of("unmute"), vec![vec![json!(format!("group:{GENERAL}"))]]);
}

#[gpui::test]
fn a_chats_preferences_and_who_its_with(cx: &mut TestAppContext) {
    let bot = format!("user:{BOT}");
    // A bot's chat says whose bot it is; pinned and hidden from its rows.
    let app = open(cx, "panel-bot", &bot, |_| {});
    app.click(cx, "pin-row");
    assert_eq!(app.calls_of("updatePreferences"), vec![vec![json!({ "pinned": [format!("user:{BOB}"), bot.clone()] })]]);
    app.click(cx, "hide-row");
    assert_eq!(app.calls_of("updatePreferences")[1], vec![json!({ "hidden": [bot.clone()] })]);
    // Someone offline, with a bio, whose chat is muted: unmuted from the switch at once.
    let app = open(cx, "panel-offline", &format!("user:{BOB}"), |world| {
        let bob = &mut world.server["getUsers"][1];
        bob["online"] = json!(false);
        bob["lastSeenAt"] = json!(NOW - 3_600_000.0);
        bob["bio"] = json!("Builds things");
        world.server["getConversations"][0]["muted"] = json!(true);
    });
    app.click(cx, "pin-row");
    assert_eq!(app.calls_of("updatePreferences"), vec![vec![json!({ "pinned": [] })]], "Bob's chat was pinned");
    app.click(cx, "notifications");
    assert_eq!(app.calls_of("unmute"), vec![vec![json!(format!("user:{BOB}"))]]);
    // Someone blocked, whose key changed: unblocked from their profile, and their key compared.
    let app = open(cx, "panel-blocked", &format!("user:{CAROL}"), |_| {});
    app.click(cx, "trust-card");
    assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(crate::state::Overlay::Verify { user_id: CAROL.into() }));
    app.update(cx, |state, cx| state.set_overlay(None, cx));
    std::thread::sleep(std::time::Duration::from_millis(200));
    scroll_to_end(&app, cx, "block");
    app.click(cx, "block");
    assert_eq!(app.calls_of("setBlocked"), vec![vec![json!(CAROL), json!(false)]]);
    // Someone who deleted their account has nothing to verify, block or report.
    let gone = "user:u-gone".to_string();
    let app = open(cx, "panel-gone", &gone, |world| {
        world.server["getConversations"].as_array_mut().unwrap().push(json!({ "key": gone, "kind": "dm", "groupId": "g-gone", "title": "Deleted account", "ready": true, "peerId": "u-gone", "lastActivityAt": NOW, "ownRead": 0,
            "members": [{ "userId": ME, "role": "admin", "joinedAt": NOW }, { "userId": "u-gone", "role": "member", "joinedAt": NOW }] }));
    });
    assert!(app.drawn(cx, "pin-row") && !app.drawn(cx, "trust-card") && !app.drawn(cx, "block"));
}

#[gpui::test]
fn what_a_chat_shared_of_each_kind(cx: &mut TestAppContext) {
    let app = open(cx, "panel-media", &format!("user:{BOB}"), |_| {});
    app.answer("loadMedia", |_| Ok(json!({ "messages": messages(DM), "hasMore": false })));
    let file = "f".repeat(32);
    for kind in [SharedKind::Photo, SharedKind::Video, SharedKind::File, SharedKind::Audio, SharedKind::Link, SharedKind::Voice] {
        app.update(cx, |state, cx| state.toggle_panel(Panel::Media(kind), cx));
        app.run(cx);
        assert_eq!(app.read(cx, |state| state.panel), Some(Panel::Media(kind)));
    }
    // Something listed is found in the chat from its own menu.
    app.update(cx, |state, cx| state.toggle_panel(Panel::Media(SharedKind::File), cx));
    let id = format!("shared-row-m05-{file}");
    let mut window = gpui::VisualTestContext::from_window(app.window.into(), cx);
    let at = window.debug_bounds(Box::leak(id.into_boxed_str())).expect("the file is listed").center();
    window.simulate_event(gpui::MouseDownEvent { position: at, modifiers: gpui::Modifiers::none(), button: gpui::MouseButton::Right, click_count: 1, first_mouse: false });
    app.run(cx);
    pick(&app, cx, 0);
    let chat = app.window.update(cx, |root, _, _| root.open_chat()).unwrap().expect("a chat is open");
    assert_eq!(cx.read(|cx| chat.read(cx).highlighted()), Some("m05".to_string()), "it jumps to the message");
    // A video's tile, which has no picture to show bigger, goes to its message.
    app.update(cx, |state, cx| state.toggle_panel(Panel::Media(SharedKind::Video), cx));
    assert!(app.drawn(cx, &format!("shared-m08-{file}")));
    app.click(cx, &format!("shared-m08-{file}"));
    assert_eq!(cx.read(|cx| chat.read(cx).highlighted()), Some("m08".to_string()));
    // Groups they're in too, opened from there.
    app.update(cx, |state, cx| state.toggle_panel(Panel::Media(SharedKind::Groups), cx));
    app.click(cx, &format!("common-group:{GROUP}"));
    assert_eq!(app.read(cx, |state| state.servers[SERVER].active_key.clone()), Some(format!("group:{GROUP}")));
    // Nothing of a kind left says so.
    let app = open(cx, "panel-media-none", &format!("user:{BOB}"), |_| {});
    app.answer("loadMedia", |_| Ok(json!({ "messages": [], "hasMore": false })));
    app.update(cx, |state, cx| state.toggle_panel(Panel::Media(SharedKind::Photo), cx));
    assert!(!app.drawn(cx, &format!("shared-m04-{file}")));
}

#[gpui::test]
fn a_groups_admins_say_what_its_members_may_do(cx: &mut TestAppContext) {
    let app = open(cx, "panel-group-may", &format!("group:{GROUP}"), |_| {});
    app.answer("setGroupMay", |_| Ok(Value::Null));
    scroll_to_end(&app, cx, "history-visible");
    assert!(["send", "pin", "add", "details"].iter().all(|name| app.drawn(cx, &format!("member-may-{name}"))));
    // Each switch saves the whole list, in its order.
    app.click(cx, "member-may-add");
    assert_eq!(app.calls_of("setGroupMay"), vec![vec![json!(GROUP), json!(["send", "pin", "add"])]]);
    app.click(cx, "member-may-send");
    assert_eq!(app.calls_of("setGroupMay")[1], vec![json!(GROUP), json!(["pin"])]);
}

#[gpui::test]
fn a_groups_members_do_what_its_roster_lets_them(cx: &mut TestAppContext) {
    // A member who isn't an admin, whose roster lets members add people.
    let app = open(cx, "panel-group-member", &format!("group:{GROUP}"), |world| {
        let mut may: Vec<&str> = IN_A_CHAT_MAY.to_vec();
        may.push("group.add");
        world.server["getConversations"][1]["may"] = json!(may);
        world.server["getConversations"][1]["memberMay"] = json!(["send", "pin", "add"]);
    });
    assert!(app.drawn(cx, "add-people"), "the roster lets members add people");
    assert!(!app.drawn(cx, "edit-group"), "but not change its details");
    scroll_to_end(&app, cx, "leave-group");
    assert!(!app.drawn(cx, "member-may-send") && !app.drawn(cx, "history-visible"), "what members may do is the admins' to say");
    // Without it, nobody but admins adds anyone.
    app.update(cx, |state, cx| {
        let group = state.servers.get_mut(SERVER).unwrap().conversations.iter_mut().find(|conversation| conversation.group_id.as_deref() == Some(GROUP)).unwrap();
        group.may.retain(|permission| permission != "group.add");
        cx.notify();
    });
    assert!(!app.drawn(cx, "add-people"));
}

#[gpui::test]
fn a_groups_people_its_history_and_new_members(cx: &mut TestAppContext) {
    let group = format!("group:{GROUP}");
    let app = open(cx, "panel-group-people", &group, |world| {
        let members = &mut world.server["getConversations"][1]["members"];
        members[1]["noKeys"] = json!(true);
        members[2]["notOnRoster"] = json!(true);
        world.server["getConversations"][1]["historyVisible"] = json!(false);
    });
    app.click(cx, "add-people");
    assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(crate::state::Overlay::AddMembers { group_id: GROUP.into() }));
    app.update(cx, |state, cx| state.set_overlay(None, cx));
    std::thread::sleep(std::time::Duration::from_millis(200));
    // Earlier messages for those who join, from the switch, and a refusal said.
    app.answer("updateGroupMeta", |_| Err(crate::testing::refused("Only admins can")));
    scroll_to_end(&app, cx, "history-visible");
    app.click(cx, "history-visible");
    assert_eq!(app.calls_of("updateGroupMeta")[0][3], json!(true));
    assert!(app.toasts(cx).contains(&"Only admins can".to_string()));
    // A channel's own details say what it's for.
    let app = open(cx, "panel-channel-topic", &format!("group:{GENERAL}"), |world| {
        world.server["getChannels"][0]["conversation"]["description"] = json!("Anything goes");
    });
    assert!(app.drawn(cx, "edit-channel"));
}

#[gpui::test]
fn a_long_list_of_photos_scrolls_and_loads_older_ones(cx: &mut TestAppContext) {
    let app = open(cx, "panel-media-scroll", &format!("user:{BOB}"), |_| {});
    // As many photos as a Telegram chat has, more than the panel holds, with older ones to come.
    let photos = |from: usize| -> Vec<Value> {
        (from..from + 60)
            .rev()
            .map(|index| {
                let attachment = json!({ "fileId": format!("{index:032}"), "key": "a2V5", "prefix": "cHJlZml4", "chunks": 1, "name": "photo.jpg", "mime": "image/jpeg", "size": 1000, "width": 640, "height": 480 });
                message(&format!("p{index}"), DM, index as f64 + 1000., BOB, "", json!({ "attachments": [attachment] }))
            })
            .collect()
    };
    let (newest, older) = (photos(60), photos(0));
    app.answer("loadMedia", move |args| Ok(json!({ "messages": if args[2].is_null() { newest.clone() } else { older.clone() }, "hasMore": args[2].is_null() })));
    app.update(cx, |state, cx| state.toggle_panel(Panel::Media(SharedKind::Photo), cx));
    app.run(cx);
    let side = panel(&app, cx);
    let most = cx.read(|cx| f32::from(side.read(cx).scroll.max_offset().y));
    assert!(most > 1000., "the photos go past the panel's end, so it scrolls: {most}");
    scroll_to_end(&app, cx, Box::leak(format!("shared-p100-{:032}", 100).into_boxed_str()));
    assert!(cx.read(|cx| f32::from(side.read(cx).scroll.offset().y)) < -500., "it scrolled");
    let asked: Vec<Value> = app.calls_of("loadMedia").iter().map(|args| args[2].clone()).collect();
    assert!(asked.contains(&json!(1060.)), "older ones are asked for from the oldest shown: {asked:?}");
    // A long list of files scrolls too.
    let files: Vec<Value> = (0..60)
        .map(|index| {
            let attachment = json!({ "fileId": format!("{index:032}"), "key": "a2V5", "prefix": "cHJlZml4", "chunks": 1, "name": "notes.pdf", "mime": "application/pdf", "size": 1000 });
            message(&format!("d{index}"), DM, index as f64 + 2000., BOB, "", json!({ "attachments": [attachment] }))
        })
        .collect();
    app.answer("loadMedia", move |_| Ok(json!({ "messages": files.clone(), "hasMore": false })));
    app.update(cx, |state, cx| state.toggle_panel(Panel::Media(SharedKind::File), cx));
    app.run(cx);
    assert!(cx.read(|cx| f32::from(side.read(cx).scroll.max_offset().y)) > 1000.);
}
