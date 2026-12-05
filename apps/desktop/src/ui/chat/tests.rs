//! The chat, used as a person uses it: typed into, with ":" and "@" and "/" suggesting, links
//! previewed, sent, answered, edited in the box and in place, with files, and messages picked.

use gpui::{Entity, TestAppContext, VisualTestContext};
use serde_json::{Value, json};

use super::*;
use crate::testing::fixtures::*;
use crate::testing::{App, World, refused};

fn chat_of(app: &App, cx: &mut TestAppContext) -> Entity<ChatView> {
    app.window.update(cx, |root, _, _| root.chat.as_ref().map(|(_, chat)| chat.clone())).unwrap().expect("a chat is open")
}

fn open_chat(cx: &mut TestAppContext, world: &World, key: &str) -> (App, Entity<ChatView>) {
    let app = App::open(cx, world);
    app.answer("sendMessage", |_| Ok(Value::Null));
    app.answer("editMessage", |_| Ok(Value::Null));
    app.answer("linkPreview", |args| Ok(json!({ "url": args[0], "title": "A page", "siteName": "example.com" })));
    app.update(cx, |state, cx| {
        state.select_server(SERVER, cx);
        state.select_conversation(Some(key.to_string()), cx);
    });
    let chat = chat_of(&app, cx);
    (app, chat)
}

fn typed(chat: &Entity<ChatView>, cx: &mut TestAppContext) -> String {
    cx.read(|cx| chat.read(cx).composer.read(cx).text().to_string())
}

fn labels(chat: &Entity<ChatView>, cx: &mut TestAppContext) -> Vec<String> {
    cx.read(|cx| chat.read(cx).suggestions.iter().map(|suggestion| suggestion.label.clone()).collect())
}

/// Types into whatever has focus, as the keyboard would, and lets the window draw.
fn type_in(app: &App, cx: &mut TestAppContext, text: &str) {
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_input(text);
    app.run(cx);
}

fn keys(app: &App, cx: &mut TestAppContext, keystrokes: &str) {
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_keystrokes(keystrokes);
    app.run(cx);
}

/// Hands the chat an event from its message box, as the box does.
fn composer_event(app: &App, chat: &Entity<ChatView>, cx: &mut TestAppContext, event: InputEvent) {
    app.window.update(cx, |_, window, cx| chat.update(cx, |chat, cx| chat.on_composer(&event, window, cx))).unwrap();
    app.run(cx);
}

#[gpui::test]
fn mentions_people_on_telegram_by_name(cx: &mut TestAppContext) {
    use crate::telegram::SERVER_ID as TELEGRAM;
    let mut world = World::new("telegram-mentions");
    world.client["listServers"].as_array_mut().unwrap().push(json!({ "id": TELEGRAM, "kind": "telegram", "name": "Telegram", "username": "alice", "userId": "1" }));
    let person = |id: &str, username: &str, name: &str, first: &str| json!({ "id": id, "username": username, "displayName": name, "firstName": first, "role": "member", "trust": "unverified" });
    world.telegram = world.server.clone();
    world.telegram.insert("getSelf".into(), json!({ "userId": "1", "username": "alice", "role": "member", "deviceId": "" }));
    world.telegram.insert(
        "getUsers".into(),
        json!([
            person("1", "alice", "Alice A", "Alice"),
            person("2", "", "Grace [the] Hopper", "Grace"),
            person("3", "linus", "Linus Torvalds", "Linus"),
            // A chat speaking as itself in the group can't be mentioned.
            json!({ "id": "chat:9", "username": "", "displayName": "Grapevine", "role": "member", "trust": "unverified" }),
        ]),
    );
    let members: Vec<Value> = ["1", "2", "3", "chat:9"].iter().map(|id| json!({ "userId": id, "role": "member", "joinedAt": NOW })).collect();
    world.telegram.insert("getConversations".into(), json!([{ "key": "group:77", "kind": "group", "groupId": "77", "title": "Hackers", "ready": true, "lastActivityAt": NOW, "ownRead": 0, "members": members, "may": IN_A_CHAT_MAY }]));
    world.telegram.insert("getChannels".into(), json!([]));
    world.telegram.insert("loadMessages".into(), json!({ "messages": [], "hasMore": false }));
    world.telegram.insert("getDraft".into(), json!(""));
    world.telegram.insert("saveDraft".into(), Value::Null);
    let app = App::open(cx, &world);
    app.answer("sendMessage", |_| Ok(Value::Null));
    app.answer("editMessage", |_| Ok(Value::Null));
    app.update(cx, |state, cx| {
        state.select_server(TELEGRAM, cx);
        state.select_conversation(Some("group:77".into()), cx);
    });
    let chat = chat_of(&app, cx);

    // Someone with no username is offered, by their name, and the name goes in.
    type_in(&app, cx, "hey @gr");
    assert_eq!(labels(&chat, cx), vec!["Grace [the] Hopper"]);
    assert_eq!(cx.read(|cx| chat.read(cx).suggestions[0].hint.clone()), None);
    keys(&app, cx, "tab");
    assert_eq!(typed(&chat, cx), "hey Grace ");
    // Someone with one is mentioned by name too.
    type_in(&app, cx, "and @lin");
    assert_eq!(cx.read(|cx| chat.read(cx).suggestions[0].hint.clone()).as_deref(), Some("@linus"));
    keys(&app, cx, "tab");
    assert_eq!(typed(&chat, cx), "hey Grace and Linus ");
    // What's kept as the draft, and goes to Telegram as one, names whom.
    let kept = app.read(cx, |state| state.drafts.get("group:77").cloned());
    assert_eq!(kept.as_deref(), Some("hey [Grace](tg://user?id=2) and [Linus](tg://user?id=3) "));

    // Typing into a name makes it plain words; typing before one moves it.
    keys(&app, cx, "home");
    type_in(&app, cx, "Oh ");
    keys(&app, cx, "end backspace backspace backspace");
    type_in(&app, cx, "ux ");
    keys(&app, cx, "enter");
    let sent = app.calls_of("sendMessage");
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0][1]["text"], "Oh hey [Grace](tg://user?id=2) and Linux");
    assert_eq!(typed(&chat, cx), "");

    // Editing a message puts its mentions in the box as names, and keeps them.
    let mine = serde_json::from_value(json!({ "id": "m-1", "groupId": "77", "seq": 5.0, "senderId": "1", "createdAt": NOW, "status": "sent", "text": "hi [Grace](tg://user?id=2)" })).unwrap();
    app.update(cx, |state, cx| state.set_editing("77", Some(mine), cx));
    app.run(cx);
    assert_eq!(typed(&chat, cx), "hi Grace");
    type_in(&app, cx, "!");
    keys(&app, cx, "enter");
    let edited = app.calls_of("editMessage");
    assert_eq!(edited.last().map(|args| args[2].clone()), Some(json!("hi [Grace](tg://user?id=2)!")));
}

#[gpui::test]
fn reacts_on_telegram_only_with_what_telegram_takes(cx: &mut TestAppContext) {
    use crate::telegram::SERVER_ID as TELEGRAM;
    let mut world = World::new("telegram-reactions");
    world.client["listServers"].as_array_mut().unwrap().push(json!({ "id": TELEGRAM, "kind": "telegram", "name": "Telegram", "username": "alice", "userId": "1" }));
    world.telegram = world.server.clone();
    world.telegram.insert("getSelf".into(), json!({ "userId": "1", "username": "alice", "role": "member", "deviceId": "" }));
    world.telegram.insert("getUsers".into(), json!([{ "id": "2", "username": "", "displayName": "Grace Hopper", "role": "member", "trust": "unverified" }]));
    let members: Vec<Value> = ["1", "2"].iter().map(|id| json!({ "userId": id, "role": "member", "joinedAt": NOW })).collect();
    world.telegram.insert("getConversations".into(), json!([{ "key": "group:77", "kind": "group", "groupId": "77", "title": "Hackers", "ready": true, "lastActivityAt": NOW, "ownRead": 0, "members": members, "may": IN_A_CHAT_MAY }]));
    world.telegram.insert("getChannels".into(), json!([]));
    world.telegram.insert("loadMessages".into(), json!({ "messages": [message("m1", "77", 5.0, "2", "Lunch?", json!({})), message("m2", "77", 6.0, "2", "Quiet here", json!({}))], "hasMore": false }));
    world.telegram.insert("getDraft".into(), json!(""));
    world.telegram.insert("saveDraft".into(), Value::Null);
    let app = App::open(cx, &world);
    app.answer("toggleReaction", |_| Ok(Value::Null));
    // Telegram takes these on the first message, and nothing on the second.
    app.answer("reactionsFor", |args| Ok(if args[1] == "m1" { json!(["👍", "❤️", "🔥", "🤣", "🎉", "🙏", "👏", "😁"]) } else { json!([]) }));
    app.update(cx, |state, cx| {
        state.settings.reduce_motion = true;
        state.select_server(TELEGRAM, cx);
        state.select_conversation(Some("group:77".into()), cx);
    });
    crate::ui::motion::set_reduced(true);
    app.settle(cx, |state| state.lists.get("77").is_some_and(|list| list.loaded));
    app.run(cx);
    let chat = chat_of(&app, cx);
    // Near a row's bottom, where its message is, under the day's line above the first.
    let row = |cx: &mut TestAppContext, index: usize| cx.read(|cx| chat.read(cx).row_bounds.borrow().get(&index).map(|bounds| gpui::point(bounds.center().x, bounds.bottom() - gpui::px(20.)))).expect("drawn");
    let right_click = |cx: &mut TestAppContext, index: usize| {
        let at = row(cx, index);
        let mut window = VisualTestContext::from_window(app.window.into(), cx);
        window.simulate_mouse_move(at, None, gpui::Modifiers::none());
        window.simulate_mouse_down(at, gpui::MouseButton::Right, gpui::Modifiers::none());
        window.simulate_mouse_up(at, gpui::MouseButton::Right, gpui::Modifiers::none());
        app.run(cx);
        cx.read(|cx| crate::ui::menu::open_reactions(cx))
    };

    // The menu's quick reactions are the first of Telegram's, in its order.
    assert_eq!(right_click(cx, 0), vec!["👍", "❤️", "🔥", "🤣", "🎉", "🙏"]);
    assert_eq!(app.calls_of("reactionsFor")[0], vec![json!("77"), json!("m1")]);
    app.window.update(cx, |_, window, cx| crate::ui::menu::react(1, window, cx)).unwrap();
    app.run(cx);
    assert_eq!(app.calls_of("toggleReaction")[0], vec![json!("77"), json!("m1"), json!("❤️")]);
    std::thread::sleep(std::time::Duration::from_millis(200));
    // Where Telegram takes none, there are none to pick.
    assert!(right_click(cx, 1).is_empty());
    assert!(cx.read(|cx| crate::ui::menu::is_open(cx)));
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
    std::thread::sleep(std::time::Duration::from_millis(200));

    // The picker has only Telegram's, and no emotes.
    let at = row(cx, 0);
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_mouse_move(at, None, gpui::Modifiers::none());
    app.run(cx);
    app.click(cx, "react-m1");
    assert!(cx.read(|cx| crate::ui::picker::is_open(cx)));
    assert!(app.drawn(cx, "emoji-👍") && app.drawn(cx, "emoji-❤️") && app.drawn(cx, "emoji-🤣"));
    assert!(!app.drawn(cx, "emoji-😂") && !app.drawn(cx, "emoji-😮"));
    assert!(!app.drawn(cx, "tab-emotes"));
    app.window.update(cx, |_, window, cx| crate::ui::picker::choose(crate::ui::picker::Pick::Emoji("🔥".into()), window, cx)).unwrap();
    app.run(cx);
    assert_eq!(app.calls_of("toggleReaction")[1], vec![json!("77"), json!("m1"), json!("🔥")]);
}

#[gpui::test]
fn only_who_is_in_a_direct_message_is_suggested_to_mention(cx: &mut TestAppContext) {
    // The two in it: Carol and Helper are on the server, not in it.
    let (app, chat) = open_chat(cx, &World::new("mention-dm"), &format!("user:{BOB}"));
    type_in(&app, cx, "@o");
    assert_eq!(labels(&chat, cx), vec!["Bob"]);
    keys(&app, cx, "backspace");
    type_in(&app, cx, "e");
    assert_eq!(labels(&chat, cx), vec!["Alice"]);
}

#[gpui::test]
fn a_direct_message_with_no_group_yet_suggests_who_it_is_with(cx: &mut TestAppContext) {
    let mut world = World::new("mention-new-dm");
    let conversations = world.server["getConversations"].as_array_mut().unwrap();
    let dm = conversations.iter_mut().find(|conversation| conversation["key"] == json!(format!("user:{BOB}"))).unwrap();
    dm["members"] = json!([]);
    let (app, chat) = open_chat(cx, &world, &format!("user:{BOB}"));
    type_in(&app, cx, "@o");
    assert_eq!(labels(&chat, cx), vec!["Bob"]);
}

#[gpui::test]
fn anyone_on_the_server_is_suggested_to_mention_in_a_channel(cx: &mut TestAppContext) {
    // Helper is on the server, not in the channel.
    let (app, chat) = open_chat(cx, &World::new("mention-channel"), &format!("group:{GENERAL}"));
    type_in(&app, cx, "@e");
    assert_eq!(labels(&chat, cx), vec!["Alice", "Helper"]);
}

#[gpui::test]
fn typing_suggesting_and_sending(cx: &mut TestAppContext) {
    let (app, chat) = open_chat(cx, &World::new("typing"), &format!("user:{BOB}"));
    app.forget_calls();

    // Someone mentioned: "@" and a few letters suggest them, and Tab takes the first.
    type_in(&app, cx, "Hello @bo");
    assert_eq!(app.calls_of("sendTyping"), vec![vec![json!(DM)]], "the other side sees typing");
    assert!(app.read(cx, |state| state.drafts.contains_key(&format!("user:{BOB}"))), "what's typed is kept as a draft");
    assert_eq!(labels(&chat, cx), vec!["Bob"]);
    keys(&app, cx, "tab");
    assert_eq!(typed(&chat, cx), "Hello @bob ");

    // An emote: ":" suggests, arrows move, Enter takes it.
    type_in(&app, cx, ":ka");
    assert_eq!(labels(&chat, cx), vec!["Kappa"]);
    keys(&app, cx, "down up");
    keys(&app, cx, "enter");
    assert_eq!(typed(&chat, cx), "Hello @bob Kappa ");
    // Moving out of a ":" closes its suggestions.
    type_in(&app, cx, ":");
    assert!(!labels(&chat, cx).is_empty());
    keys(&app, cx, "backspace");
    assert!(labels(&chat, cx).is_empty());

    // A link is previewed once typing pauses.
    type_in(&app, cx, "see https://example.com/page");
    cx.executor().advance_clock(std::time::Duration::from_secs(2));
    app.run(cx);
    assert_eq!(app.calls_of("linkPreview"), vec![vec![json!("https://example.com/page")]]);
    assert!(cx.read(|cx| chat.read(cx).link_draft.as_ref().is_some_and(|draft| draft.preview.is_some())));

    keys(&app, cx, "enter");
    let sent = app.calls_of("sendMessage");
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0][0], json!(format!("user:{BOB}")));
    assert_eq!(sent[0][1]["text"], "Hello @bob Kappa see https://example.com/page");
    assert_eq!(sent[0][1]["mentions"], json!([BOB]));
    assert_eq!(sent[0][1]["emotes"]["Kappa"]["id"], "01KAPPA");
    assert_eq!(sent[0][1]["preview"]["title"], "A page");
    // With a preview, the link's video may go above it, as the setting says.
    assert_eq!(sent[0][2]["linkVideo"], json!(true));
    assert_eq!(typed(&chat, cx), "");
    assert!(app.read(cx, |state| !state.drafts.contains_key(&format!("user:{BOB}"))));

    // Nothing typed sends nothing.
    keys(&app, cx, "enter");
    assert_eq!(app.calls_of("sendMessage").len(), 1);

    // With the setting off, a link goes with its preview alone.
    app.update(cx, |state, cx| state.update_settings(|s| s.link_videos = false, cx));
    type_in(&app, cx, "and https://example.com/other");
    cx.executor().advance_clock(std::time::Duration::from_secs(2));
    app.run(cx);
    keys(&app, cx, "enter");
    let sent = app.calls_of("sendMessage");
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[1][1]["preview"]["url"], "https://example.com/other");
    assert!(sent[1][2].get("linkVideo").is_none());

    // Too long to be a message.
    app.window
        .update(cx, |_, _, cx| chat.update(cx, |chat, cx| chat.composer.update(cx, |input, cx| input.set_text("x".repeat(MAX_TEXT_LENGTH + 1), cx))))
        .unwrap();
    keys(&app, cx, "enter");
    assert!(app.toasts(cx).iter().any(|toast| toast.contains("too long")));
}

#[gpui::test]
fn answering_and_editing_from_the_box(cx: &mut TestAppContext) {
    let (app, chat) = open_chat(cx, &World::new("answering"), &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    let first: crate::models::MessageView = app.read(cx, |state| state.lists[DM].items[0].clone());

    // An answer names what it answers, and the answer goes once sent.
    app.update(cx, |state, cx| state.set_reply(DM, Some(first.clone()), cx));
    type_in(&app, cx, "Sure");
    keys(&app, cx, "enter");
    assert_eq!(app.calls_of("sendMessage")[0][1]["replyTo"], "m01");
    assert!(app.read(cx, |state| !state.reply_to.contains_key(DM)));

    // Escape lets go of an answer, then of the open panel.
    app.update(cx, |state, cx| state.set_reply(DM, Some(first.clone()), cx));
    keys(&app, cx, "escape");
    assert!(app.read(cx, |state| !state.reply_to.contains_key(DM)));
    app.update(cx, |state, cx| state.toggle_panel(crate::state::Panel::Info, cx));
    composer_event(&app, &chat, cx, InputEvent::Escape);
    assert!(app.read(cx, |state| state.panel.is_none()));

    // Up in an empty box edits this person's last message, which the box then holds.
    keys(&app, cx, "up");
    assert_eq!(app.read(cx, |state| state.editing.get(DM).map(|message| message.id.clone())), Some("m13".to_string()));
    assert_eq!(typed(&chat, cx), "Pinned and :Kappa:");
    // Sent unchanged, it's left as it was.
    keys(&app, cx, "enter");
    assert!(app.calls_of("editMessage").is_empty());
    keys(&app, cx, "up");
    type_in(&app, cx, " edited");
    keys(&app, cx, "enter");
    let edited = app.calls_of("editMessage");
    assert_eq!(edited.len(), 1);
    assert_eq!((edited[0][1].clone(), edited[0][2].clone()), (json!("m13"), json!("Pinned and :Kappa: edited")));
    // Escape stops editing and empties the box.
    keys(&app, cx, "up");
    keys(&app, cx, "escape");
    assert!(app.read(cx, |state| !state.editing.contains_key(DM)));
    assert_eq!(typed(&chat, cx), "");
    // With something typed, Up is only a caret moving.
    type_in(&app, cx, "draft");
    keys(&app, cx, "up");
    assert!(app.read(cx, |state| !state.editing.contains_key(DM)));

    // What was being written, and what it answered, wait aside while a message is edited, and
    // come back once the edit is let go or saved, as on iOS.
    let own = app.read(cx, |state| state.lists[DM].items.iter().find(|message| message.id == "m13").cloned().unwrap());
    app.update(cx, |state, cx| state.set_reply(DM, Some(first.clone()), cx));
    app.update(cx, |state, cx| state.set_editing(DM, Some(own.clone()), cx));
    app.run(cx);
    assert_eq!(typed(&chat, cx), "Pinned and :Kappa:");
    assert!(app.read(cx, |state| !state.reply_to.contains_key(DM)));
    keys(&app, cx, "escape");
    assert_eq!(typed(&chat, cx), "draft");
    assert_eq!(app.read(cx, |state| state.reply_to.get(DM).map(|message| message.id.clone())), Some("m01".to_string()));
    app.update(cx, |state, cx| state.set_editing(DM, Some(own.clone()), cx));
    app.run(cx);
    type_in(&app, cx, "!");
    keys(&app, cx, "enter");
    assert_eq!(app.calls_of("editMessage").len(), 2);
    assert_eq!(typed(&chat, cx), "draft");
    assert_eq!(app.read(cx, |state| state.reply_to.get(DM).map(|message| message.id.clone())), Some("m01".to_string()));
}

#[gpui::test]
fn a_bots_commands_and_files_to_send(cx: &mut TestAppContext) {
    let (app, chat) = open_chat(cx, &World::new("commands"), &format!("user:{BOT}"));
    app.answer("sendWithAttachments", |_| Err(refused("The file is too big.")));
    type_in(&app, cx, "/");
    assert_eq!(labels(&chat, cx), vec!["/start", "/help"]);
    type_in(&app, cx, "h");
    assert_eq!(labels(&chat, cx), vec!["/help"]);
    keys(&app, cx, "enter");
    assert_eq!(typed(&chat, cx), "/help ");
    // Suggestions shown but none picked: Enter makes a new line where Enter doesn't send.
    app.update(cx, |state, _| state.settings.enter_to_send = false);
    keys(&app, cx, crate::testing::CLEAR_KEYS);
    type_in(&app, cx, ":");
    composer_event(&app, &chat, cx, InputEvent::Submit);
    assert_eq!(typed(&chat, cx), ":\n");
    app.update(cx, |state, _| state.settings.enter_to_send = true);
    keys(&app, cx, crate::testing::CLEAR_KEYS);

    // Files dropped on the box go with the next message, read for their chips first.
    let dir = std::env::temp_dir().join(format!("zuna-chat-files-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut paths = Vec::new();
    for (name, bytes) in [("notes.txt", b"some notes".to_vec()), ("tone.wav", vec![0; 64]), ("picture.png", png_bytes())] {
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        paths.push(path);
    }
    paths.push(dir.join("missing.bin"));
    composer_event(&app, &chat, cx, InputEvent::Files(paths));
    assert_eq!(cx.read(|cx| chat.read(cx).files.len()), 3, "three files that are there");
    keys(&app, cx, "enter");
    let sent = app.calls_of("sendWithAttachments");
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0][1].as_array().unwrap().len(), 3);
    assert!(app.toasts(cx).contains(&"The file is too big.".to_string()), "what went wrong is said");
    assert!(cx.read(|cx| chat.read(cx).files.is_empty()));
}

fn png_bytes() -> Vec<u8> {
    let mut out = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_pixel(4, 3, image::Rgb([10, 20, 30])).write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

#[gpui::test]
fn a_channel_edits_in_place_and_waits_in_slow_mode(cx: &mut TestAppContext) {
    let mut world = World::new("channel");
    let general = &mut world.server["getChannels"][0]["conversation"];
    general["slowMode"] = json!(30);
    // As someone whose role slow mode holds back there sees it.
    general["may"] = json!(["messages.send", "messages.files", "messages.react", "messages.pin"]);
    let (app, chat) = open_chat(cx, &world, &format!("group:{GENERAL}"));
    app.answer("loadMessages", |args| Ok(json!({ "messages": [message("c1", args[0].as_str().unwrap(), 1.0, ME, "Mine", json!({}))], "hasMore": false })));
    app.update(cx, |state, cx| state.return_to_latest(GENERAL, cx));

    // One message goes; the next waits for slow mode, and what's typed stays.
    type_in(&app, cx, "First");
    keys(&app, cx, "enter");
    type_in(&app, cx, "Second");
    keys(&app, cx, "enter");
    assert_eq!(app.calls_of("sendMessage").len(), 1);
    assert_eq!(typed(&chat, cx), "Second");
    keys(&app, cx, crate::testing::CLEAR_KEYS);

    // Editing a channel's message happens where it is.
    let mine: crate::models::MessageView = app.read(cx, |state| state.lists[GENERAL].items[0].clone());
    app.update(cx, |state, cx| state.set_editing(GENERAL, Some(mine.clone()), cx));
    assert_eq!(cx.read(|cx| chat.read(cx).inline_editing.clone()), Some("c1".to_string()));
    let editor = cx.read(|cx| chat.read(cx).inline_editor.clone());
    editor.update(cx, |input, cx| input.set_text("Mine, changed", cx));
    chat.update(cx, |chat, cx| chat.on_inline_editor(&InputEvent::Submit, cx));
    app.run(cx);
    assert_eq!(app.calls_of("editMessage")[0][2], json!("Mine, changed"));
    app.update(cx, |state, cx| state.set_editing(GENERAL, Some(mine), cx));
    chat.update(cx, |chat, cx| chat.on_inline_editor(&InputEvent::Escape, cx));
    app.run(cx);
    assert!(app.read(cx, |state| !state.editing.contains_key(GENERAL)));
    assert_eq!(cx.read(|cx| chat.read(cx).inline_editing.clone()), None);
}

#[gpui::test]
fn a_long_message_in_a_channel_wraps_inside_its_row(cx: &mut TestAppContext) {
    let mut world = World::new("channel-long");
    world.server["getCalls"] = json!([]);
    let long = "words that go on and on ".repeat(30);
    world.server.insert("loadMessages".into(), json!({ "messages": [message("c1", GENERAL, 1.0, BOB, long.trim(), json!({}))], "hasMore": false }));
    let (app, _) = open_chat(cx, &world, &format!("group:{GENERAL}"));
    app.update(cx, |state, _| state.settings.reduce_motion = true);
    app.settle(cx, |state| state.lists.get(GENERAL).is_some_and(|list| list.loaded));
    app.run(cx);
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    let text = window.debug_bounds("cmsg-text-c1").expect("drawn");
    let row = window.debug_bounds("cmsg-row-c1").expect("drawn");
    // Within the row's padding on the right, on as many lines as that takes.
    assert!(text.right() <= row.right() - gpui::px(47.), "{text:?} runs past {row:?}");
    assert!(text.size.height > gpui::px(60.), "it wraps: {text:?}");
}

#[gpui::test]
fn a_channel_member_doesnt_see_lists_its_roster_alone(cx: &mut TestAppContext) {
    let mut world = World::new("restricted-members");
    world.server["getCalls"] = json!([]);
    world.server["getChannels"][0]["restricted"] = json!(true);
    // Alice owns the server and Carol is an admin, whose roles see it, so the server's roster
    // names them; Bob is a member, whose role doesn't.
    let roster: Vec<_> = world.server["getChannels"][0]["conversation"]["members"].as_array().unwrap().iter().filter(|member| member["userId"] != BOB).cloned().collect();
    world.server["getChannels"][0]["conversation"]["members"] = json!(roster);
    let (app, _) = open_chat(cx, &world, &format!("group:{GENERAL}"));
    app.update(cx, |state, _| state.settings.reduce_motion = true);
    app.settle(cx, |state| state.lists.get(GENERAL).is_some_and(|list| list.loaded));
    app.run(cx);
    assert!(app.drawn(cx, "member-item-u-alice") && app.drawn(cx, "member-item-u-carol"));
    assert!(!app.drawn(cx, "member-item-u-bob"), "only those whose role sees it read it");
    // Where everyone reads it, everyone is listed.
    app.update(cx, |state, cx| {
        state.servers.get_mut(SERVER).unwrap().channels.iter_mut().find(|channel| channel.id == GENERAL).unwrap().restricted = false;
        cx.notify();
    });
    app.run(cx);
    assert!(app.drawn(cx, "member-item-u-bob"));
}

#[gpui::test]
fn a_channels_people_stand_under_their_roles(cx: &mut TestAppContext) {
    let mut world = World::new("channel-roles");
    world.server["getCalls"] = json!([]);
    // Bob is one of the moderators, and Carol, an admin, is online too.
    world.server["getUsers"][1]["role"] = json!(MODS);
    world.server["getUsers"][2]["online"] = json!(true);
    let key = format!("group:{GENERAL}");
    let (app, chat) = open_chat(cx, &world, &key);
    app.update(cx, |state, _| state.settings.reduce_motion = true);
    app.settle(cx, |state| state.lists.get(GENERAL).is_some_and(|list| list.loaded));
    app.run(cx);
    let top = |app: &App, cx: &mut TestAppContext, id: &str| VisualTestContext::from_window(app.window.into(), cx).debug_bounds(Box::leak(id.to_string().into_boxed_str())).unwrap_or_else(|| panic!("{id} is drawn")).top();
    // Under the owner's, Admin and Moderators, in the roles' order, each above its people.
    let order: Vec<_> = ["member-group-role-owner", "member-item-u-alice", "member-group-role-admin", "member-item-u-carol", &format!("member-group-role-{MODS}"), "member-item-u-bob"].iter().map(|id| top(&app, cx, id)).collect();
    assert!(order.windows(2).all(|pair| pair[0] < pair[1]), "{order:?}");
    assert!(!app.drawn(cx, "member-group-online"), "nobody online holds Member's");
    // An author's name is in their role's colour, if it has one, in a channel alone.
    let conversation = app.read(cx, |state| state.servers[SERVER].find_conversation(&key).cloned()).expect("the channel");
    let colours = chat.update(cx, |chat, cx| chat.chat_context(&conversation, cx)).expect("a context").role_colours;
    assert_eq!(colours, HashMap::from([(BOB.to_string(), 4)]), "Moderators are green, and the built-in roles have no colour");
    // Bob a member again: he's under Online.
    app.update(cx, |state, cx| {
        state.servers.get_mut(SERVER).unwrap().users.get_mut(BOB).unwrap().role = "member".into();
        cx.notify();
    });
    assert!(app.drawn(cx, "member-group-online") && !app.drawn(cx, &format!("member-group-role-{MODS}")));
    assert!(top(&app, cx, "member-group-online") < top(&app, cx, "member-item-u-bob"));
}

/// Sets what this person may do in the general channel, as the core would say after their role changed.
fn may_in_general(app: &App, cx: &mut TestAppContext, may: &[&str]) {
    let may: Vec<String> = may.iter().map(|permission| permission.to_string()).collect();
    app.update(cx, |state, cx| {
        let channel = state.servers.get_mut(SERVER).unwrap().channels.iter_mut().find(|channel| channel.id == GENERAL).unwrap();
        channel.conversation.as_mut().unwrap().may = may;
        cx.notify();
    });
}

/// Moves the pointer over something drawn, as hovering a message shows what's over it.
fn hover(app: &App, cx: &mut TestAppContext, id: &str) {
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    let at = window.debug_bounds(Box::leak(id.to_string().into_boxed_str())).unwrap_or_else(|| panic!("{id} is drawn")).center();
    window.simulate_mouse_move(at, None, gpui::Modifiers::none());
    app.run(cx);
}

#[gpui::test]
fn a_channel_holds_this_person_to_their_role(cx: &mut TestAppContext) {
    let mut world = World::new("channel-may");
    world.server["getCalls"] = json!([]);
    world.server.insert("loadMessages".into(), json!({ "messages": [message("c1", GENERAL, 1.0, ME, "Mine", json!({})), message("c2", GENERAL, 2.0, BOB, "Theirs", json!({}))], "hasMore": false }));
    let (app, chat) = open_chat(cx, &world, &format!("group:{GENERAL}"));
    app.update(cx, |state, _| state.settings.reduce_motion = true);
    app.settle(cx, |state| state.lists.get(GENERAL).is_some_and(|list| list.loaded));
    app.run(cx);
    // With everything, as the owner: files, voice and video messages, reactions, editing and pins.
    assert!(app.drawn(cx, "record-voice") && app.drawn(cx, "record-round") && !app.drawn(cx, "read-only"));
    hover(&app, cx, "cmsg-row-c1");
    assert!(app.drawn(cx, "react-c1") && app.drawn(cx, "quick-c1-👍") && app.drawn(cx, "edit-c1"));
    app.click(cx, "more-c1");
    let labels = cx.read(|cx| crate::ui::menu::open_labels(cx));
    assert!(labels.contains(&"Edit".to_string()) && labels.contains(&"Pin".to_string()), "{labels:?}");
    assert_eq!(cx.read(|cx| crate::ui::menu::open_reactions(cx)).len(), crate::ui::message::QUICK_REACTIONS.len());
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
    std::thread::sleep(std::time::Duration::from_millis(200));

    // A role that may write, and nothing more: no files, recordings, reactions or pins.
    may_in_general(&app, cx, &["messages.send"]);
    assert!(!app.drawn(cx, "record-voice") && !app.drawn(cx, "record-round"), "voice and video messages are files");
    app.click(cx, "attach");
    assert_eq!(cx.read(|cx| crate::ui::menu::open_labels(cx)), vec!["Location".to_string()]);
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
    std::thread::sleep(std::time::Duration::from_millis(200));
    // Nor are files pasted or dropped taken, nor dragged over the chat asked for.
    let file = crate::testing::data_dir().join("role-may.txt");
    std::fs::write(&file, "words").unwrap();
    chat.update(cx, |chat, cx| chat.add_files(vec![file.clone()], cx));
    app.run(cx);
    assert!(cx.read(|cx| chat.read(cx).files.is_empty()), "nothing staged");
    hover(&app, cx, "cmsg-row-c1");
    assert!(!app.drawn(cx, "react-c1") && !app.drawn(cx, "quick-c1-👍"), "no reactions to add");
    assert!(app.drawn(cx, "edit-c1"), "writing is editing too");
    app.click(cx, "more-c1");
    let labels = cx.read(|cx| crate::ui::menu::open_labels(cx));
    assert!(labels.contains(&"Edit".to_string()) && !labels.contains(&"Pin".to_string()), "{labels:?}");
    assert!(cx.read(|cx| crate::ui::menu::open_reactions(cx)).is_empty(), "no quick reactions over the menu");
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
    std::thread::sleep(std::time::Duration::from_millis(200));
    // Pinning, by itself.
    may_in_general(&app, cx, &["messages.send", "messages.pin"]);
    hover(&app, cx, "cmsg-row-c2");
    app.click(cx, "more-c2");
    assert!(cx.read(|cx| crate::ui::menu::open_labels(cx)).contains(&"Pin".to_string()));
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
    std::thread::sleep(std::time::Duration::from_millis(200));

    // A role that may not write: a line where the message box was, and no editing.
    may_in_general(&app, cx, &["messages.react"]);
    assert!(app.drawn(cx, "read-only") && !app.drawn(cx, "attach") && !app.drawn(cx, "emoji"));
    hover(&app, cx, "cmsg-row-c1");
    assert!(!app.drawn(cx, "edit-c1") && app.drawn(cx, "react-c1"));
    app.click(cx, "more-c1");
    assert!(!cx.read(|cx| crate::ui::menu::open_labels(cx)).contains(&"Edit".to_string()));
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
}

#[gpui::test]
fn a_group_only_its_admins_write_in_says_so(cx: &mut TestAppContext) {
    let mut world = World::new("group-may");
    world.server["getCalls"] = json!([]);
    // A member, where the roster lets members pin and nothing more.
    world.server["getConversations"][1]["may"] = json!(["messages.pin"]);
    world.server["getConversations"][1]["memberMay"] = json!(["pin"]);
    world.server.insert("loadMessages".into(), json!({ "messages": messages(GROUP), "hasMore": false }));
    let (app, _) = open_chat(cx, &world, &format!("group:{GROUP}"));
    app.settle(cx, |state| state.lists.get(GROUP).is_some_and(|list| list.loaded));
    app.run(cx);
    assert!(app.drawn(cx, "read-only") && !app.drawn(cx, "attach") && !app.drawn(cx, "record-voice"), "a line where the message box was");
    // No reactions, as sending takes those too, but pins.
    hover(&app, cx, "msg-row-m10");
    assert!(!app.drawn(cx, "react-m10") && app.drawn(cx, "more-m10"));
    app.click(cx, "more-m10");
    assert!(cx.read(|cx| crate::ui::menu::open_labels(cx)).contains(&"Pin".to_string()));
    assert!(cx.read(|cx| crate::ui::menu::open_reactions(cx)).is_empty());
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
}

#[gpui::test]
fn a_direct_message_keeps_everything(cx: &mut TestAppContext) {
    let mut world = World::new("dm-may");
    world.server["getCalls"] = json!([]);
    let (app, _) = open_chat(cx, &world, &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    app.run(cx);
    assert!(app.drawn(cx, "record-voice") && !app.drawn(cx, "read-only"));
    app.click(cx, "attach");
    assert_eq!(cx.read(|cx| crate::ui::menu::open_labels(cx)), vec!["Photo or file".to_string(), "Location".to_string()]);
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
    std::thread::sleep(std::time::Duration::from_millis(200));
    hover(&app, cx, "msg-row-m03");
    assert!(app.drawn(cx, "react-m03"));
    app.click(cx, "more-m03");
    assert!(cx.read(|cx| crate::ui::menu::open_labels(cx)).contains(&"Pin".to_string()));
    assert!(!cx.read(|cx| crate::ui::menu::open_reactions(cx)).is_empty());
}

#[gpui::test]
fn a_file_that_couldnt_be_downloaded_is_asked_for_again_with_a_click(cx: &mut TestAppContext) {
    let (app, _) = open_chat(cx, &World::new("media-retry"), &format!("user:{BOB}"));
    let reachable = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let answers = reachable.clone();
    app.answer("downloadFile", move |_| {
        if answers.load(std::sync::atomic::Ordering::SeqCst) { Ok(crate::host::bytes(b"the file's bytes")) } else { Err(refused("Couldn't download the file. Check your connection.")) }
    });
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    app.run(cx);
    // The fixtures' files are one file, which the video message asks for as it's drawn.
    let key = crate::models::Attachment { file_id: "f".repeat(32), key: "a2V5".into(), prefix: "cHJlZml4".into(), ..Default::default() }.cache_id();
    let failed = |app: &App, cx: &mut TestAppContext| app.read(cx, |state| matches!(state.media_files.get(&key), Some(crate::state::MediaFile::Failed)));
    let asked = |app: &App| app.calls_of("downloadFile").len();
    // Jumped to, which brings its message into view.
    let show = |app: &App, cx: &mut TestAppContext, message: &str| {
        app.update(cx, |state, cx| state.jump_to_message(DM, message, cx));
        cx.update(|cx| app.window.update(cx, |_, window, _| window.refresh()).unwrap());
        app.run(cx);
    };
    assert!(failed(&app, cx));
    // Drawn again, it isn't asked for over and over.
    let before = asked(&app);
    app.update(cx, |_, cx| cx.notify());
    app.run(cx);
    show(&app, cx, "m08");
    assert_eq!(asked(&app), before);
    assert!(app.drawn(cx, &format!("video-retry-{key}")), "the video says it failed");

    // A click on each kind asks for it again, once it can be had, and it's here.
    reachable.store(true, std::sync::atomic::Ordering::SeqCst);
    for (id, message) in [("video", "m08"), ("round", "m07"), ("voice-play", "m06"), ("audio-play", "m08")] {
        app.update(cx, |state, cx| {
            state.videos.remove(&key);
            state.media_files.insert(key.clone(), crate::state::MediaFile::Failed);
            state.clips.insert(key.clone(), crate::state::ClipState::Failed);
            cx.notify();
        });
        show(&app, cx, message);
        let before = asked(&app);
        app.click(cx, &format!("{id}-{key}"));
        app.settle(cx, |state| !matches!(state.media_files.get(&key), Some(crate::state::MediaFile::Loading) | None));
        assert_eq!(asked(&app), before + 1, "{id} asked again");
        assert!(app.read(cx, |state| matches!(state.media_files.get(&key), Some(crate::state::MediaFile::Ready(_)))), "{id}'s file is here");
    }
}

#[gpui::test]
fn picking_messages_by_dragging_across_them(cx: &mut TestAppContext) {
    let (app, chat) = open_chat(cx, &World::new("picking-messages"), &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    // The rows the list has drawn, top to bottom, that are messages that can be picked.
    let rows: Vec<(String, gpui::Point<gpui::Pixels>)> = cx.read(|cx| {
        let chat = chat.read(cx);
        let mut drawn: Vec<(usize, gpui::Bounds<gpui::Pixels>)> = chat.row_bounds.borrow().iter().map(|(index, bounds)| (*index, *bounds)).collect();
        drawn.sort_by_key(|(index, _)| *index);
        drawn.into_iter().filter(|(index, _)| *index < chat.rows.len()).map(|(index, bounds)| (chat.rows[index].0.clone(), bounds.center())).collect()
    });
    let pickable: Vec<&(String, gpui::Point<gpui::Pixels>)> = rows.iter().filter(|(id, _)| ["m02", "m03", "m04", "m05"].contains(&id.as_str())).collect();
    assert!(pickable.len() >= 2, "the list drew its messages: {rows:?}");
    let (from, to) = (pickable[0].1, pickable[pickable.len() - 1].1);
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_mouse_down(from, gpui::MouseButton::Left, gpui::Modifiers::none());
    window.simulate_mouse_move(to, Some(gpui::MouseButton::Left), gpui::Modifiers::none());
    window.simulate_mouse_up(to, gpui::MouseButton::Left, gpui::Modifiers::none());
    app.run(cx);
    let picked = app.read(cx, |state| state.selection.clone().map(|(_, ids)| ids).unwrap_or_default());
    assert!(picked.len() >= 2, "dragging across messages picks them: {picked:?}");

    // Dragging from one that's picked lets go of what it crosses.
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_mouse_down(to, gpui::MouseButton::Left, gpui::Modifiers::none());
    window.simulate_mouse_move(from, Some(gpui::MouseButton::Left), gpui::Modifiers::none());
    window.simulate_mouse_up(from, gpui::MouseButton::Left, gpui::Modifiers::none());
    app.run(cx);
    assert!(app.read(cx, |state| state.selection.is_none()), "nothing's left picked");

    // Picked by hand, the bar shows instead of the box, and a click there lets them go.
    app.update(cx, |state, cx| state.toggle_selected(DM, Some("m13"), cx));
    app.update(cx, |state, cx| state.toggle_selected(DM, None, cx));
    assert!(app.read(cx, |state| state.selection.is_none()));
}

/// Right-clicks a row of the list, scrolled into view first, and gives what its menu offers.
fn right_click_row(app: &App, chat: &Entity<ChatView>, cx: &mut TestAppContext, index: usize) -> Vec<String> {
    // Jumped to, as a reply's quote or a search result does, which brings it into view.
    let id = cx.read(|cx| chat.read(cx).rows[index].0.clone());
    app.update(cx, |state, cx| state.jump_to_message(DM, &id, cx));
    // Drawn again where the jump put it, so its bounds are this frame's.
    cx.update(|cx| app.window.update(cx, |_, window, _| window.refresh()).unwrap());
    app.run(cx);
    let Some(point) = cx.read(|cx| chat.read(cx).row_bounds.borrow().get(&index).map(|bounds| bounds.center())) else { return Vec::new() };
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    // The pointer comes to it first, so the window knows what's under it.
    window.simulate_mouse_move(point, None, gpui::Modifiers::none());
    window.simulate_mouse_down(point, gpui::MouseButton::Right, gpui::Modifiers::none());
    window.simulate_mouse_up(point, gpui::MouseButton::Right, gpui::Modifiers::none());
    app.run(cx);
    cx.update(|cx| crate::ui::menu::open_labels(cx))
}

fn choose(app: &App, cx: &mut TestAppContext, label: &str) -> bool {
    let chosen = app.window.update(cx, |_, window, cx| crate::ui::menu::choose(label, window, cx)).unwrap();
    app.run(cx);
    chosen
}

#[gpui::test]
fn every_messages_menu(cx: &mut TestAppContext) {
    let (app, chat) = open_chat(cx, &World::new("menus"), &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    for method in ["deleteMessage", "discardMessage", "retryMessage", "setPinned", "toggleReaction"] {
        app.answer(method, |_| Ok(Value::Null));
    }
    // Dialogs and menus fade over real time, which the test's clock doesn't move, and a dialog
    // fading out still takes the clicks meant for the list.
    crate::ui::motion::set_reduced(true);
    let rows = cx.read(|cx| chat.read(cx).rows.len());
    let mut chat = chat;
    let mut offered = std::collections::BTreeSet::new();
    for index in 0..rows {
        let labels = right_click_row(&app, &chat, cx, index);
        for label in labels {
            offered.insert(label.clone());
            // Forwarding opens a dialog, after which the test window's right clicks reach no message
            // (a dialog opened and closed any other way does the same), so it's chosen once, last.
            // Deleting asks first, in a dialog too, which `deleting_asks_first` chooses.
            if label == "Forward" || label == "Delete for everyone" {
                continue;
            }
            // Open again for each choice, as each closes it.
            right_click_row(&app, &chat, cx, index);
            assert!(choose(&app, cx, &label), "{label} is offered");
            // A submenu, as who read it, opens its own entries, and the first is picked.
            if let Some(first) = cx.update(|cx| crate::ui::menu::open_labels(cx)).first().cloned() {
                choose(&app, cx, &first);
            }
            app.update(cx, |state, cx| {
                state.set_overlay(None, cx);
                state.toggle_selected(DM, None, cx);
                state.set_reply(DM, None, cx);
                state.set_editing(DM, None, cx);
                state.select_conversation(Some(format!("user:{BOB}")), cx);
            });
            chat = chat_of(&app, cx);
        }
        // A quick reaction from the top of the menu.
        if !right_click_row(&app, &chat, cx, index).is_empty() {
            app.window.update(cx, |_, window, cx| crate::ui::menu::react(0, window, cx)).unwrap();
            app.run(cx);
        }
    }
    right_click_row(&app, &chat, cx, 0);
    assert!(choose(&app, cx, "Forward"));
    assert!(app.read(cx, |state| matches!(state.overlay, Some(crate::state::Overlay::Forward { .. }))));
    for label in ["Reply", "Forward", "Select", "Copy text", "Edit", "Pin", "Unpin", "Try again", "Discard", "Delete for everyone"] {
        assert!(offered.contains(label), "some message offers {label}: {offered:?}");
    }
    assert!(!app.calls_of("toggleReaction").is_empty());
    assert!(!app.calls_of("setPinned").is_empty());
    assert!(!app.calls_of("retryMessage").is_empty());
}

#[gpui::test]
fn deleting_asks_first(cx: &mut TestAppContext) {
    let (app, chat) = open_chat(cx, &World::new("delete-asks"), &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    app.answer("deleteMessage", |_| Ok(Value::Null));
    app.answer("deleteMessages", |_| Ok(Value::Null));
    crate::ui::motion::set_reduced(true);
    let rows = cx.read(|cx| chat.read(cx).rows.len());
    let index = (0..rows).rev().find(|index| right_click_row(&app, &chat, cx, *index).iter().any(|label| label == "Delete for everyone")).expect("a message of this account's");
    let id = cx.read(|cx| chat.read(cx).rows[index].0.clone());
    right_click_row(&app, &chat, cx, index);
    assert!(choose(&app, cx, "Delete for everyone"));
    assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(crate::state::Overlay::DeleteMessages { group_id: DM.into(), ids: vec![id.clone()], list_id: None }));
    assert!(app.calls_of("deleteMessage").is_empty(), "nothing's deleted before the answer");
    app.click(cx, "confirm-cancel");
    assert_eq!(app.read(cx, |state| state.overlay.clone()), None);
    assert!(app.calls_of("deleteMessage").is_empty());

    app.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::DeleteMessages { group_id: DM.into(), ids: vec![id.clone()], list_id: None }), cx));
    app.click(cx, "confirm-action");
    assert_eq!(app.calls_of("deleteMessage"), vec![vec![json!(DM), json!(id)]]);
    assert_eq!(app.read(cx, |state| state.overlay.clone()), None);

}

/// Apart from `deleting_asks_first`, as a click after a dialog in the test window reaches nothing.
#[gpui::test]
fn deleting_picked_messages_asks_first(cx: &mut TestAppContext) {
    let (app, _) = open_chat(cx, &World::new("delete-picked"), &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    app.answer("deleteMessages", |_| Ok(Value::Null));
    crate::ui::motion::set_reduced(true);
    let id = "m13".to_string();
    // Picked ones are asked about together, and let go of once deleted.
    app.update(cx, |state, cx| state.toggle_selected(DM, Some(&id), cx));
    app.run(cx);
    app.click(cx, "delete-selection");
    assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(crate::state::Overlay::DeleteMessages { group_id: DM.into(), ids: vec![id.clone()], list_id: Some(DM.into()) }));
    assert!(app.calls_of("deleteMessages").is_empty());
    app.click(cx, "confirm-action");
    assert_eq!(app.calls_of("deleteMessages"), vec![vec![json!(DM), json!([id])]]);
    assert!(app.read(cx, |state| state.selection.is_none()));
}

#[gpui::test]
fn a_right_click_on_a_picture_offers_to_save_it(cx: &mut TestAppContext) {
    let (app, _) = open_chat(cx, &World::new("save-picture"), &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    app.answer("downloadFile", |_| Ok(crate::host::bytes(b"the picture")));
    crate::ui::motion::set_reduced(true);
    app.update(cx, |state, cx| {
        state.settings.reduce_motion = true;
        state.jump_to_message(DM, "m04", cx);
    });
    app.run(cx);
    let tile: &'static str = Box::leak(format!("tile-m04-{}", "f".repeat(32)).into_boxed_str());
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    // Where it's drawn once the list has come to it.
    window.run_until_parked();
    window.update(|window, _| window.refresh());
    window.run_until_parked();
    let at = window.debug_bounds(tile).expect("the picture is drawn").center();
    window.simulate_mouse_move(at, None, gpui::Modifiers::none());
    window.simulate_mouse_down(at, gpui::MouseButton::Right, gpui::Modifiers::none());
    window.simulate_mouse_up(at, gpui::MouseButton::Right, gpui::Modifiers::none());
    app.run(cx);
    // Save first, then the message's own entries.
    let labels = cx.update(|cx| crate::ui::menu::open_labels(cx));
    assert_eq!(labels.first().map(String::as_str), Some("Save"), "{labels:?}");
    assert!(labels.contains(&"Reply".to_string()), "{labels:?}");
    assert!(choose(&app, cx, "Save"));
    assert!(cx.did_prompt_for_new_path());
    let target = crate::testing::data_dir().join("saved-photo.png");
    let chosen = target.clone();
    cx.simulate_new_path_selection(move |_| Some(chosen));
    app.run(cx);
    assert_eq!(app.calls_of("downloadFile").last().map(|args| args[0]["fileId"].clone()), Some(json!("f".repeat(32))));
    assert_eq!(std::fs::read(&target).unwrap(), b"the picture");
    assert!(app.toasts(cx).contains(&"Saved".to_string()));
}

#[gpui::test]
fn an_empty_chat_says_whose_it_is_and_offers_to_verify(cx: &mut TestAppContext) {
    let mut world = World::new("empty-chats");
    world.server.insert("loadMessages".into(), json!({ "messages": [], "hasMore": false }));
    world.server["getCalls"] = json!([]);
    // Carol's keys changed, and she's no longer blocked, so her chat offers to compare them.
    world.server["getConversations"][4]["blocked"] = json!(false);
    world.server["getPreferences"]["blocked"] = json!([]);
    let (app, _) = open_chat(cx, &world, &format!("user:{CAROL}"));
    app.update(cx, |state, _| state.settings.reduce_motion = true);
    app.click(cx, "verify-empty");
    assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(crate::state::Overlay::Verify { user_id: CAROL.into() }));
    // A group's, your own notes', and a chat with someone verified ask for nothing.
    for key in [format!("group:{GROUP}"), format!("user:{ME}"), format!("user:{BOB}")] {
        app.update(cx, |state, cx| {
            state.set_overlay(None, cx);
            state.select_conversation(Some(key.clone()), cx);
        });
        assert!(!app.drawn(cx, "verify-empty"), "{key}");
    }
}

#[gpui::test]
fn the_at_button_goes_to_each_unread_mention_in_turn(cx: &mut TestAppContext) {
    let mut world = World::new("mentions");
    world.server["getCalls"] = json!([]);
    world.server.insert("loadMessages".into(), json!({ "messages": crate::testing::fixtures::messages(GROUP), "hasMore": false }));
    let (app, _) = open_chat(cx, &world, &format!("group:{GROUP}"));
    app.answer("unreadMentions", |_| Ok(json!([{ "id": "m02", "seq": 2 }, { "id": "m03", "seq": 3 }])));
    app.answer("markMentionSeen", |_| Ok(Value::Null));
    app.update(cx, |state, cx| {
        state.settings.reduce_motion = true;
        state.select_conversation(None, cx);
    });
    app.update(cx, |state, cx| state.select_conversation(Some(format!("group:{GROUP}")), cx));
    assert!(app.drawn(cx, "to-mention"));
    app.click(cx, "to-mention");
    assert_eq!(app.calls_of("markMentionSeen"), vec![vec![json!(GROUP), json!("m02")]], "the oldest first, seen as it's gone to");
    let chat = chat_of(&app, cx);
    assert_eq!(cx.read(|cx| chat.read(cx).mentions.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>()), vec!["m03".to_string()], "the next waits");
}

#[gpui::test]
fn emotes_among_words_and_alone_large(cx: &mut TestAppContext) {
    let kappa = json!({ "Kappa": { "id": "01KAPPA", "owner": "someone" } });
    let messages = json!([
        message("e1", DM, 1.0, BOB, "look Kappa here, and a long line of words after it that wraps somewhere along the way", json!({ "emotes": kappa })),
        message("e2", DM, 2.0, BOB, "Kappa Kappa", json!({ "emotes": kappa })),
        message("e3", DM, 3.0, ME, "> Kappa quoted\nKappa", json!({ "emotes": kappa })),
    ]);
    let mut world = World::new("emote-messages");
    world.server["getCalls"] = json!([]);
    world.server.insert("loadMessages".into(), json!({ "messages": messages, "hasMore": false }));
    let (app, _) = open_chat(cx, &world, &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    assert_eq!(crate::markup::jumbo_size("Kappa Kappa", &serde_json::from_value(kappa.clone()).unwrap()), 2);
    // And in a channel, as its lines draw them.
    let mut channel = World::new("emote-channel");
    channel.server["getCalls"] = json!([]);
    channel.server.insert("loadMessages".into(), json!({ "messages": [message("c1", GENERAL, 1.0, BOB, "Kappa", json!({ "emotes": kappa })), message("c2", GENERAL, 2.0, BOB, "words Kappa words", json!({ "emotes": kappa }))], "hasMore": false }));
    let (app, _) = open_chat(cx, &channel, &format!("group:{GENERAL}"));
    app.settle(cx, |state| state.lists.get(GENERAL).is_some_and(|list| list.loaded));
}

#[gpui::test]
fn every_line_a_group_tells_of_itself_and_a_bots_buttons(cx: &mut TestAppContext) {
    let system = |id: &str, seq: f64, kind: &str, extra: Value| {
        let mut line = json!({ "type": kind, "actorId": BOB });
        if let (Some(into), Value::Object(extra)) = (line.as_object_mut(), extra) {
            into.extend(extra);
        }
        message(id, GROUP, seq, BOB, "", json!({ "system": line }))
    };
    let sticker = json!({ "fileId": "s".repeat(32), "key": "a2V5", "prefix": "cHJlZml4", "chunks": 1, "name": "sticker.webp", "mime": "image/webp", "size": 2000, "sticker": true, "width": 512, "height": 256 });
    let messages = json!([
        system("s01", 1.0, "group_created", json!({})),
        system("s02", 2.0, "member_added", json!({ "targetIds": [CAROL, BOT] })),
        system("s03", 3.0, "member_removed", json!({ "targetIds": [CAROL] })),
        system("s04", 4.0, "member_left", json!({})),
        system("s05", 5.0, "member_rejoined", json!({})),
        system("s06", 6.0, "unexpected_join", json!({})),
        system("s07", 7.0, "identity_changed", json!({})),
        system("s08", 8.0, "identity_rotated", json!({})),
        system("s09", 9.0, "device_added", json!({ "actorId": null })),
        system("s10", 10.0, "timer_changed", json!({ "seconds": 3600 })),
        system("s11", 11.0, "timer_changed", json!({ "seconds": 0 })),
        message("b01", GROUP, 12.0, BOT, "Pick one", json!({ "buttons": [[{ "text": "Yes", "data": "y" }, { "text": "The docs", "url": "https://example.com/docs" }], [{ "text": "No", "data": "n" }]] })),
        message("b02", GROUP, 13.0, BOT, "", json!({ "attachments": [sticker] })),
    ]);
    let mut world = World::new("system-lines");
    world.server["getCalls"] = json!([]);
    world.server.insert("loadMessages".into(), json!({ "messages": messages, "hasMore": false }));
    let (app, _) = open_chat(cx, &world, &format!("group:{GROUP}"));
    app.answer("pressButton", |_| Ok(Value::Null));
    app.settle(cx, |state| state.lists.get(GROUP).is_some_and(|list| list.loaded));
    app.run(cx);
    for line in [
        "Bob created this group".to_string(),
        "Bob added Carol, the bot Helper".into(),
        "Bob removed Carol".into(),
        "Bob left the group".into(),
        "Bob rejoined this chat".into(),
        "Bob joined without being added by a member. Check whether you expected them to join.".into(),
        "Bob's security key changed. Verify it before trusting new messages.".into(),
        "Bob's security key has changed since you verified it. You can compare keys again.".into(),
        "Someone added a device".into(),
        format!("Bob set messages to disappear after {}", crate::format::timer_text(3600.)),
        "Bob turned off disappearing messages".into(),
    ] {
        assert!(app.drawn(cx, &format!("system: {line}")), "{line}");
    }
    // A button with data sends it back, where it was pressed; one with a link opens it.
    app.click(cx, "msg-button-b01-1-0");
    assert_eq!(app.calls_of("pressButton"), vec![vec![json!(GROUP), json!("b01"), json!(1), json!(0)]]);
    app.click(cx, "msg-button-b01-0-1");
    assert_eq!(app.calls_of("pressButton").len(), 1, "a link isn't pressed");
    assert!(app.drawn(cx, &format!("sticker-b02-{}", "s".repeat(32))) || cx.read(|cx| app.state.read(cx).pictures.contains_key(&format!("file:{}", crate::models::file_cache_id(&"s".repeat(32), "a2V5", "cHJlZml4")))), "a sticker loads its picture by itself");
}

#[test]
fn a_file_to_send_is_typed_by_its_name() {
    let dir = std::env::temp_dir().join(format!("zuna-file-types-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    for (name, mime) in [
        ("a.JPG", "image/jpeg"), ("a.jpeg", "image/jpeg"), ("a.png", "image/png"), ("a.gif", "image/gif"), ("a.webp", "image/webp"), ("a.mp4", "video/mp4"), ("a.mov", "video/quicktime"),
        ("a.webm", "video/webm"), ("a.bmp", "image/bmp"), ("a.avif", "image/avif"), ("a.heic", "image/heic"), ("a.svg", "image/svg+xml"), ("a.mkv", "video/x-matroska"),
        ("a.avi", "video/x-msvideo"), ("a.mp3", "audio/mpeg"), ("a.m4a", "audio/mp4"), ("a.aac", "audio/aac"), ("a.ogg", "audio/ogg"), ("a.oga", "audio/ogg"), ("a.opus", "audio/opus"),
        ("a.wav", "audio/wav"), ("a.flac", "audio/flac"), ("a.pdf", "application/pdf"), ("a.txt", "text/plain"), ("a.log", "text/plain"), ("a.md", "text/markdown"), ("a.csv", "text/csv"),
        ("a.json", "application/json"), ("a.zip", "application/zip"), ("a.7z", "application/x-7z-compressed"), ("a.gz", "application/gzip"), ("a.tar", "application/x-tar"),
        ("a.doc", "application/msword"), ("a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), ("a.xls", "application/vnd.ms-excel"),
        ("a.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), ("a.ppt", "application/vnd.ms-powerpoint"),
        ("a.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"), ("a.unknown", "application/octet-stream"), ("noextension", "application/octet-stream"),
    ] {
        let path = dir.join(name);
        std::fs::write(&path, b"not really one").unwrap();
        let file = sending::file_for_sending(&path);
        assert_eq!((file["name"].as_str().unwrap(), file["mime"].as_str().unwrap()), (name, mime));
        assert!(file.get("width").is_none(), "{name} can't be read as what it says it is, so it has no size");
    }
    // A real picture has its size and a small preview.
    let path = dir.join("real.png");
    std::fs::write(&path, png_bytes()).unwrap();
    let file = sending::file_for_sending(&path);
    assert!(file["width"].as_u64().is_some() && file["thumb"].as_str().is_some_and(|thumb| thumb.starts_with("data:image/")), "{file}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[gpui::test]
fn a_channels_messages_answered_reacted_to_and_picked(cx: &mut TestAppContext) {
    let messages = json!([
        message("c1", GENERAL, 1.0, CAROL, "Hidden words", json!({})),
        message("c2", GENERAL, 2.0, BOB, "About that", json!({ "reply": { "id": "c0", "senderId": BOB, "text": "", "hasAttachment": false, "deleted": true },
            "reactions": [{ "key": "👍", "userIds": [ME] }, { "key": "Kappa", "emote": { "id": "01KAPPA", "animated": false }, "userIds": [BOB] }] })),
        message("c3", GENERAL, 3.0, BOB, "And this", json!({ "reply": { "id": "c1", "senderId": CAROL, "text": "Hidden words", "hasAttachment": false, "deleted": false } })),
        message("c4", GENERAL, 4.0, BOB, "Passed on", json!({ "forwarded": {} })),
    ]);
    let mut world = World::new("channel-messages");
    world.server["getCalls"] = json!([]);
    world.server.insert("loadMessages".into(), json!({ "messages": messages, "hasMore": false }));
    let (app, _) = open_chat(cx, &world, &format!("group:{GENERAL}"));
    app.answer("toggleReaction", |_| Ok(Value::Null));
    app.update(cx, |state, _| state.settings.reduce_motion = true);
    app.settle(cx, |state| state.lists.get(GENERAL).is_some_and(|list| list.loaded));
    app.run(cx);
    // Someone blocked is hidden until asked for.
    app.click(cx, "show-c1");
    assert!(!app.drawn(cx, "show-c1"));
    // A reaction is taken back or joined from its chip, an emote's with the emote.
    app.click(cx, "creaction-c2-👍");
    app.click(cx, "creaction-c2-Kappa");
    let calls = app.calls_of("toggleReaction");
    assert_eq!(calls[0], vec![json!(GENERAL), json!("c2"), json!("👍")]);
    assert_eq!((calls[1][2].clone(), calls[1].len()), (json!("Kappa"), 4));
    // What's over a message under the pointer: forwarding it, more, and a reaction to pick.
    let hover = |cx: &mut TestAppContext, id: &'static str| {
        let mut window = VisualTestContext::from_window(app.window.into(), cx);
        let at = window.debug_bounds(id).expect("drawn").center();
        window.simulate_mouse_move(at, None, gpui::Modifiers::none());
        app.run(cx);
    };
    hover(cx, "cmsg-row-c2");
    app.click(cx, "forward-c2");
    assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(crate::state::Overlay::Forward { server_id: SERVER.into(), group_id: GENERAL.into(), ids: vec!["c2".into()] }));
    app.update(cx, |state, cx| state.set_overlay(None, cx));
    std::thread::sleep(std::time::Duration::from_millis(200));
    hover(cx, "cmsg-row-c2");
    app.click(cx, "more-c2");
    let entries = cx.read(|cx| crate::ui::menu::open_labels(cx));
    assert!(entries.iter().any(|entry| entry == "Reply"), "{entries:?}");
    assert!(choose(&app, cx, "Reply"));
    assert_eq!(app.read(cx, |state| state.reply_to.get(GENERAL).map(|message| message.id.clone())), Some("c2".into()));
    hover(cx, "cmsg-row-c2");
    app.click(cx, "react-c2");
    assert!(cx.read(|cx| crate::ui::picker::is_open(cx)), "the picker of reactions");
    app.window.update(cx, |_, window, cx| crate::ui::picker::choose(crate::ui::picker::Pick::Emoji("🎉".into()), window, cx)).unwrap();
    app.run(cx);
    assert_eq!(app.calls_of("toggleReaction")[2], vec![json!(GENERAL), json!("c2"), json!("🎉")]);
    assert!(!cx.read(|cx| crate::ui::picker::is_open(cx)));
    std::thread::sleep(std::time::Duration::from_millis(200));
    // A right click's menu, with reactions over it.
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    let at = window.debug_bounds("cmsg-row-c3").unwrap().center();
    window.simulate_event(gpui::MouseDownEvent { position: at, modifiers: gpui::Modifiers::none(), button: gpui::MouseButton::Right, click_count: 1, first_mouse: false });
    app.run(cx);
    assert!(cx.read(|cx| crate::ui::menu::is_open(cx)));
    app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
    std::thread::sleep(std::time::Duration::from_millis(200));
    // Picking messages, a click at a time.
    app.update(cx, |state, cx| state.toggle_selected(GENERAL, Some("c2"), cx));
    app.click(cx, "cmsg-row-c3");
    assert_eq!(app.read(cx, |state| state.selection.clone()), Some((GENERAL.to_string(), vec!["c2".to_string(), "c3".to_string()])));
    app.click(cx, "cmsg-row-c2");
    assert_eq!(app.read(cx, |state| state.selection.clone()), Some((GENERAL.to_string(), vec!["c3".to_string()])));
}

#[gpui::test]
fn a_messages_text_is_selected_stretched_and_copied(cx: &mut TestAppContext) {
    let messages = json!([
        message("t1", DM, 1.0, BOB, "The first line of words to pick from\n\nand a second block after it", json!({})),
        message("t2", DM, 2.0, BOB, "Another one", json!({})),
    ]);
    let mut world = World::new("text-selection");
    world.server["getCalls"] = json!([]);
    world.server.insert("loadMessages".into(), json!({ "messages": messages, "hasMore": false }));
    let (app, _) = open_chat(cx, &world, &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    app.run(cx);
    let pieces = crate::ui::selection::drawn_pieces("t1");
    let text = pieces.first().expect("its text is drawn").0;
    assert!(text.size.height > gpui::px(40.), "on several lines: {pieces:?}");
    let top = |x: f32| gpui::point(text.left() + gpui::px(x), text.top() + gpui::px(8.));
    let bottom = |x: f32| gpui::point(text.left() + gpui::px(x), text.bottom() - gpui::px(8.));
    // Dragged from its start down to its last line: what's between, lines and all.
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_mouse_move(top(1.), None, gpui::Modifiers::none());
    window.simulate_mouse_down(top(1.), gpui::MouseButton::Left, gpui::Modifiers::none());
    window.simulate_mouse_move(bottom(30.), Some(gpui::MouseButton::Left), gpui::Modifiers::none());
    window.simulate_mouse_up(bottom(30.), gpui::MouseButton::Left, gpui::Modifiers::none());
    app.run(cx);
    let selected = crate::ui::selection::text_in("t1").expect("something's selected");
    assert!(selected.starts_with("The first line") && selected.contains('\n') && !selected.ends_with("after it"), "{selected:?}");
    assert_eq!(crate::ui::selection::text(), Some(selected.clone()));
    // Copied with the keys a browser copies with.
    keys(&app, cx, if cfg!(target_os = "macos") { "cmd-c" } else { "ctrl-c" });
    assert_eq!(cx.read_from_clipboard().and_then(|item| item.text()), Some(selected));
    // Shift stretches it, within that message.
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_mouse_down(top(40.), gpui::MouseButton::Left, gpui::Modifiers::shift());
    window.simulate_mouse_up(top(40.), gpui::MouseButton::Left, gpui::Modifiers::shift());
    app.run(cx);
    let shorter = crate::ui::selection::text_in("t1").expect("still selected");
    assert!(!shorter.contains('\n') && shorter.len() < 20, "{shorter:?}");
    assert_eq!(crate::ui::selection::text_in("t2"), None);
    // Typing lets go of it, and so does a click with nothing to select.
    type_in(&app, cx, "x");
    assert_eq!(crate::ui::selection::text(), None);
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_mouse_down(top(1.), gpui::MouseButton::Left, gpui::Modifiers::none());
    window.simulate_mouse_up(top(1.), gpui::MouseButton::Left, gpui::Modifiers::none());
    app.run(cx);
    assert_eq!(crate::ui::selection::text(), None, "a click without a drag selects nothing");
}

#[gpui::test]
fn the_box_in_each_state_a_chat_can_be_in(cx: &mut TestAppContext) {
    let mut world = World::new("composer-states");
    world.server["getCalls"] = json!([]);
    let (app, chat) = open_chat(cx, &world, &format!("user:{BOB}"));
    app.update(cx, |state, _| state.settings.reduce_motion = true);
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    let item = |cx: &mut TestAppContext, id: &str| app.read(cx, |state| state.lists[DM].items.iter().find(|message| message.id == id).cloned().unwrap());
    // Editing, let go of from its line above the box, which empties it.
    let mine = item(cx, "m02");
    app.update(cx, |state, cx| state.set_editing(DM, Some(mine), cx));
    app.click(cx, "cancel-context");
    assert!(app.read(cx, |state| !state.editing.contains_key(DM)));
    assert_eq!(typed(&chat, cx), "");
    // A reply, the same way.
    let theirs = item(cx, "m03");
    app.update(cx, |state, cx| state.set_reply(DM, Some(theirs), cx));
    app.click(cx, "cancel-context");
    assert!(app.read(cx, |state| !state.reply_to.contains_key(DM)));
    // A file taken off before it goes.
    let dir = std::env::temp_dir().join(format!("zuna-composer-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("a.txt"), b"a").unwrap();
    composer_event(&app, &chat, cx, InputEvent::Files(vec![dir.join("a.txt")]));
    app.click(cx, "remove-file-0");
    assert!(cx.read(|cx| chat.read(cx).files.is_empty()));
    // A link's preview, put away for this link.
    type_in(&app, cx, "look https://example.com/thing ");
    app.settle(cx, |_| true);
    app.run(cx);
    if app.drawn(cx, "remove-link") {
        app.click(cx, "remove-link");
        assert_eq!(cx.read(|cx| chat.read(cx).dismissed_link.clone()), Some("https://example.com/thing".into()));
    }
    keys(&app, cx, crate::testing::CLEAR_KEYS);
    // Emoji and emotes from the picker go where the cursor is, an emote with a space before it.
    app.click(cx, "emoji");
    assert!(cx.read(|cx| crate::ui::picker::is_open(cx)));
    let pick = |cx: &mut TestAppContext, pick: crate::ui::picker::Pick| {
        app.window.update(cx, |_, window, cx| crate::ui::picker::choose(pick, window, cx)).unwrap();
        app.run(cx);
    };
    pick(cx, crate::ui::picker::Pick::Emoji("😀".into()));
    assert!(cx.read(|cx| crate::ui::picker::is_open(cx)), "it stays open for another emoji");
    let kappa: crate::models::Emote = serde_json::from_value(json!({ "id": "01KAPPA", "name": "Kappa", "animated": false, "width": 28, "height": 28 })).unwrap();
    pick(cx, crate::ui::picker::Pick::Emote(kappa));
    assert_eq!(typed(&chat, cx), "😀 Kappa ");
    keys(&app, cx, crate::testing::CLEAR_KEYS);
    // A suggestion taken with the mouse.
    type_in(&app, cx, "@bo");
    let first = cx.read(|cx| chat.read(cx).suggestions.first().map(|suggestion| suggestion.key.clone())).expect("someone's suggested");
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    let at = window.debug_bounds(Box::leak(format!("suggestion-{first}").into_boxed_str())).expect("drawn").center();
    window.simulate_mouse_move(at, None, gpui::Modifiers::none());
    window.simulate_mouse_down(at, gpui::MouseButton::Left, gpui::Modifiers::none());
    window.simulate_mouse_up(at, gpui::MouseButton::Left, gpui::Modifiers::none());
    app.run(cx);
    assert!(typed(&chat, cx).starts_with("@bob"), "{}", typed(&chat, cx));
    keys(&app, cx, crate::testing::CLEAR_KEYS);

    // Someone blocked: no box, but a way to unblock them.
    app.answer("setBlocked", |_| Ok(Value::Null));
    app.update(cx, |state, cx| state.select_conversation(Some(format!("user:{CAROL}")), cx));
    app.click(cx, "unblock");
    assert_eq!(app.calls_of("setBlocked"), vec![vec![json!(CAROL), json!(false)]]);
    // A chat this person was taken out of: removed from this device at once if they like.
    app.answer("forgetConversation", |_| Ok(Value::Null));
    let mut world = World::new("composer-removed");
    world.server["getCalls"] = json!([]);
    world.server["getConversations"][1]["removed"] = json!(true);
    let (app, _) = open_chat(cx, &world, &format!("group:{GROUP}"));
    app.answer("forgetConversation", |_| Ok(Value::Null));
    app.click(cx, "forget");
    assert_eq!(app.calls_of("forgetConversation"), vec![vec![json!(GROUP)]]);
    assert_eq!(app.read(cx, |state| state.servers[SERVER].active_key.clone()), None);
    let _ = std::fs::remove_dir_all(&dir);
}

#[gpui::test]
fn a_channels_box_lets_go_of_a_reply_and_picks(cx: &mut TestAppContext) {
    // A channel's reply line, let go of from its own cross.
    let mut world = World::new("channel-box");
    world.server["getCalls"] = json!([]);
    let (app, _) = open_chat(cx, &world, &format!("group:{GENERAL}"));
    app.settle(cx, |state| state.lists.get(GENERAL).is_some_and(|list| list.loaded));
    let any = app.read(cx, |state| state.lists[GENERAL].items[0].clone());
    app.update(cx, |state, cx| state.set_reply(GENERAL, Some(any), cx));
    app.click(cx, "cancel-reply");
    assert!(app.read(cx, |state| !state.reply_to.contains_key(GENERAL)));
    app.click(cx, "emoji");
    assert!(cx.read(|cx| crate::ui::picker::is_open(cx)), "a channel's box has the picker too");
}

#[gpui::test]
fn the_list_follows_its_messages_as_they_come_go_and_change(cx: &mut TestAppContext) {
    let page = |from: usize, to: usize| (from..=to).map(|n| message(&format!("n{n:02}"), DM, n as f64, if n % 2 == 0 { BOB } else { ME }, &format!("Message number {n}, long enough to take a line of its own"), json!({}))).collect::<Vec<_>>();
    let mut world = World::new("list-changes");
    world.server["getCalls"] = json!([]);
    world.server["getConversations"][0]["unread"] = json!(0);
    world.server.insert("loadMessages".into(), json!({ "messages": page(10, 50), "hasMore": true }));
    let (app, chat) = open_chat(cx, &world, &format!("user:{BOB}"));
    app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
    app.run(cx);
    let ids = |cx: &mut TestAppContext| cx.read(|cx| chat.read(cx).rows.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>());
    let wanted = |cx: &mut TestAppContext| app.read(cx, |state| state.lists[DM].items.iter().map(|item| item.id.clone()).collect::<Vec<_>>());
    let change = |cx: &mut TestAppContext, change: &dyn Fn(&mut Vec<crate::models::MessageView>)| {
        app.update(cx, |state, cx| {
            change(&mut state.lists.get_mut(DM).unwrap().items);
            cx.notify();
        });
        // A new message glides in over 180 ms of the clock on the wall.
        std::thread::sleep(std::time::Duration::from_millis(220));
        app.run(cx);
        assert_eq!(ids(cx), wanted(cx));
    };
    let new = |id: &str, seq: f64| serde_json::from_value::<crate::models::MessageView>(message(id, DM, seq, BOB, "Just now", json!({}))).unwrap();
    // One arrives at the end, and one already there is edited.
    change(cx, &|items| items.push(new("n51", 51.)));
    change(cx, &|items| items[5].text = "Changed since".into());
    change(cx, &|items| {
        items.push(new("n52", 52.));
        items[0].text = "Changed too".into();
    });
    // Older ones above, one gone from the middle, and two there replaced by one.
    change(cx, &|items| items.insert(0, new("n09", 9.)));
    change(cx, &|items| {
        items.remove(20);
    });
    change(cx, &|items| {
        items.splice(10..12, [new("n-x", 20.5)]);
    });
    // Scrolled up, older ones are asked for, and the button down goes back to the newest.
    app.forget_calls();
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    let middle = window.debug_bounds("to-bottom").map(|bounds| bounds.center()).unwrap_or(gpui::point(gpui::px(800.), gpui::px(500.)));
    for _ in 0..6 {
        window.simulate_event(gpui::ScrollEvent { position: gpui::point(middle.x - gpui::px(200.), gpui::px(500.)), delta: gpui::ScrollDelta::Pixels(gpui::point(gpui::px(0.), gpui::px(900.))), modifiers: gpui::Modifiers::none(), touch_phase: gpui::TouchPhase::Moved, source: gpui::ScrollSource::Pointer });
        app.run(cx);
    }
    assert!(!app.calls_of("loadMessages").is_empty(), "older messages, well before the top");
    assert!(app.drawn(cx, "to-bottom"));
    app.click(cx, "to-bottom");
    assert!(cx.read(|cx| chat.read(cx).at_bottom));
}
