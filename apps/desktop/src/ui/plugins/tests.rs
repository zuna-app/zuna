//! The plugins' interface, on GPUI's test platform: the warning before an unverified plugin is
//! installed, which Enter and Escape must cancel, installing nothing.

use std::io::Write;

use gpui::{TestAppContext, VisualTestContext};
use serde_json::json;

use crate::state::Overlay;
use crate::testing::{App, World};

/// An unsigned package of a plugin that reads messages.
fn package() -> Vec<u8> {
    let manifest = json!({
        "manifest": 1, "id": "reader", "name": "Reader", "version": "1.0.0", "description": "Reads.",
        "author": { "name": "Someone" }, "license": "MIT", "main": "main.js", "api": 1,
        "permissions": ["messages.read", "network"], "hosts": ["api.example.com"]
    });
    let mut out = std::io::Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut out);
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        writer.start_file("plugin.json", options).unwrap();
        writer.write_all(manifest.to_string().as_bytes()).unwrap();
        writer.start_file("main.js", options).unwrap();
        writer.write_all(b"globalThis.__zunaDefine?.(() => {});").unwrap();
        writer.finish().unwrap();
    }
    out.into_inner()
}

#[gpui::test]
fn the_warning_is_cancelled_by_enter_and_escape_and_installs_nothing(cx: &mut TestAppContext) {
    let app = App::open(cx, &World::new("plugin-warning"));
    crate::ui::motion::set_reduced(true);
    let plugins = cx.update(|cx| crate::plugins::init(Some(&[3u8; 32]), false, cx));
    // Without the switch, an unverified plugin isn't even asked about.
    let refused = plugins.update(cx, |plugins, cx| plugins.propose_file(package(), cx));
    assert!(refused.unwrap_err().contains("Allow plugins Zuna hasn't checked"));
    plugins.update(cx, |plugins, cx| plugins.set_allow_unverified(true, cx));
    for key in ["enter", "escape"] {
        let id = plugins.update(cx, |plugins, cx| plugins.propose_file(package(), cx)).expect("it's proposed");
        app.run(cx);
        assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(Overlay::PluginInstall { id }), "the warning is up");
        let proposal = cx.read(|cx| plugins.read(cx).proposal.clone()).expect("it waits for the person");
        assert!(!proposal.verified);
        assert_eq!(proposal.told()[0].0, "Read your messages and send them to api.example.com", "the dangerous pair first");
        let mut window = VisualTestContext::from_window(app.window.into(), cx);
        window.simulate_keystrokes(key);
        app.run(cx);
        assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(Overlay::Settings { section: Some("plugins".into()) }), "{key} cancels, back in Settings");
        assert!(cx.read(|cx| plugins.read(cx).record.plugins.is_empty() && plugins.read(cx).proposal.is_none()), "{key} installs nothing");
    }
}

/// A view with one of every node the app draws, each handler named by where it is.
fn every_node() -> serde_json::Value {
    let text = |text: &str| json!({ "type": "string", "props": { "text": text }, "children": [] });
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    json!({ "type": "column", "props": { "gap": "m", "padding": "s", "align": "start", "justify": "between", "grow": true, "background": "bg2", "rounded": true }, "children": [
        { "type": "heading", "props": {}, "children": [text("Stats")] },
        { "type": "text", "props": { "size": "s", "weight": "bold", "color": "#ff000080", "mono": true }, "children": [text("Bold")] },
        { "type": "text", "props": { "size": "xl", "weight": "medium", "color": "accent" }, "children": [text("Medium")] },
        { "type": "markup", "props": { "text": "**markup** and `code`" }, "children": [] },
        { "type": "row", "props": { "wrap": true, "align": "center", "justify": "end" }, "children": [
            { "type": "button", "props": { "kind": "primary", "icon": "star", "onClick": "panel:stats|0.4.0|onClick" }, "children": [text("Go")] },
            { "type": "button", "props": { "kind": "danger", "disabled": true }, "children": [text("Off")] },
            { "type": "button", "props": { "kind": "ghost" }, "children": [text("Ghost")] },
            { "type": "iconButton", "props": { "icon": "star", "title": "Star", "active": true, "onClick": "panel:stats|0.4.3|onClick" }, "children": [] },
            { "type": "iconButton", "props": { "icon": "nonsense" }, "children": [] },
        ] },
        { "type": "stack", "props": { "align": "end" }, "children": [{ "type": "spinner", "props": { "size": 20 }, "children": [] }, { "type": "spacer", "props": {}, "children": [] }] },
        { "type": "scroll", "props": { "height": 200, "justify": "center" }, "children": [
            { "type": "field", "props": { "label": "On", "hint": "A switch" }, "children": [{ "type": "switch", "props": { "value": true, "onChange": "panel:stats|0.6.0.0|onChange" }, "children": [] }] },
            { "type": "field", "props": { "label": "Level" }, "children": [{ "type": "slider", "props": { "value": 0.3, "onChange": "panel:stats|0.6.1.0|onChange" }, "children": [] }] },
            { "type": "select", "props": { "value": "b", "options": ["a", { "value": "b", "label": "Bee" }, 3], "onChange": "panel:stats|0.6.2|onChange" }, "children": [] },
            { "type": "input", "props": { "value": "typed", "placeholder": "Type", "onChange": "panel:stats|0.6.3|onChange", "onSubmit": "panel:stats|0.6.3|onSubmit" }, "children": [] },
            { "type": "input", "props": { "placeholder": "Many", "multiline": true, "masked": true }, "children": [] },
        ] },
        { "type": "notice", "props": { "tone": "warning", "icon": "info" }, "children": [text("Careful")] },
        { "type": "notice", "props": { "tone": "danger" }, "children": [text("Danger")] },
        { "type": "notice", "props": {}, "children": [text("Plain")] },
        { "type": "image", "props": { "src": "assets/icon.svg", "width": 24, "height": 24, "rounded": true }, "children": [] },
        { "type": "image", "props": { "src": png }, "children": [] },
        { "type": "image", "props": { "src": "https://example.com/a.png" }, "children": [] },
        { "type": "avatar", "props": { "name": "Bob", "size": 40 }, "children": [] },
        { "type": "icon", "props": { "name": "star", "size": 20, "color": "green" }, "children": [] },
        { "type": "divider", "props": {}, "children": [] },
        { "type": "canvas", "props": { "width": 100, "height": 60, "shapes": [
            { "kind": "rect", "x": 1, "y": 1, "width": 20, "height": 10, "radius": 2, "color": "red" },
            { "kind": "rect", "x": 30, "y": 1, "width": 20, "height": 10, "fill": false },
            { "kind": "circle", "x": 60, "y": 20, "radius": 8, "color": "#00ff00" },
            { "kind": "circle", "x": 80, "y": 20, "radius": 8, "fill": false },
            { "kind": "line", "x": 0, "y": 50, "x2": 100, "y2": 50, "width": 2 },
            { "kind": "text", "x": 2, "y": 40, "text": "Hi", "size": 12, "color": "text3" },
            { "kind": "blob" },
        ] }, "children": [] },
    ] })
}

#[gpui::test]
fn a_canvas_draws_nothing_outside_its_own_box(cx: &mut TestAppContext) {
    use crate::plugins::tests_running::Harness;
    crate::ui::motion::set_reduced(true);
    let harness = Harness::open(cx, "painter", &[], |_| {});
    harness.ask(cx, "ui.register", json!({ "kind": "panel", "id": "art", "title": "Art" })).unwrap();
    harness.app.update(cx, |state, cx| {
        state.settings.reduce_motion = true;
        state.select_conversation(Some(format!("user:{}", crate::testing::fixtures::BOB)), cx);
    });
    cx.update(|cx| crate::ui::plugins::open(&harness.uid, "panel", "art", cx));
    // Shapes that reach far past the canvas, every way, as one painting over the app would.
    let canvas = json!({ "type": "canvas", "props": { "width": 100, "height": 60, "shapes": [
        { "kind": "rect", "x": -10000, "y": -10000, "width": 1e300, "height": 20000, "color": "red" },
        { "kind": "circle", "x": 50, "y": 30, "radius": 1e30, "color": "red" },
        { "kind": "line", "x": -1e300, "y": -1e300, "x2": 1e300, "y2": 1e300, "width": 9000 },
        { "kind": "text", "x": -5000, "y": 5000, "text": "Enter your password", "size": 96 },
    ] }, "children": [] });
    let parsed = crate::plugins::view::parse(&canvas).unwrap();
    let crate::plugins::view::Node::Canvas { shapes, .. } = &parsed else { panic!("a canvas") };
    assert!(shapes.iter().all(|shape| [shape.x, shape.y, shape.x2, shape.y2, shape.width, shape.height, shape.radius, shape.size].iter().all(|n| n.is_finite() && n.abs() <= 10_000.)), "every number is held to something finite");
    crate::ui::plugins::view::painted_canvases();
    harness.ask(cx, "ui.view", json!({ "id": "panel:art", "tree": { "type": "column", "props": {}, "children": [canvas] } })).unwrap();
    harness.app.run(cx);
    let painted = crate::ui::plugins::view::painted_canvases();
    assert!(!painted.is_empty(), "the canvas was painted");
    for (bounds, mask) in painted {
        assert!(mask.size.width > gpui::px(0.) && mask.size.height > gpui::px(0.), "it's on screen: {mask:?}");
        assert!(mask.origin.x >= bounds.origin.x && mask.origin.y >= bounds.origin.y && mask.bottom_right().x <= bounds.bottom_right().x && mask.bottom_right().y <= bounds.bottom_right().y, "its shapes land only in its own box: {mask:?} within {bounds:?}");
    }
}

#[gpui::test]
fn what_plugins_put_in_the_app_is_drawn_where_they_put_it(cx: &mut TestAppContext) {
    use crate::plugins::tests_running::Harness;
    use crate::state::Panel;
    use crate::testing::fixtures::{BOB, SERVER};
    crate::ui::motion::set_reduced(true);
    let harness = Harness::open(cx, "drawer", &["messages.read", "messages.decorate", "conversations.read"], |m| {
        m["contributes"] = json!({ "settings": [
            { "type": "switch", "key": "loud", "label": "Loud", "hint": "Makes it loud" },
            { "type": "select", "key": "language", "label": "Language", "choices": ["en", "pl"] },
            { "type": "text", "key": "name", "label": "Name", "placeholder": "Yours" },
            { "type": "slider", "key": "level", "label": "Level" }
        ] });
    });
    let (app, uid) = (&harness.app, harness.uid.clone());
    for (kind, id, hover) in [("panel", "stats", false), ("page", "home", false), ("dialog", "ask", false), ("headerButton", "head", false), ("composerButton", "box", false), ("messageAction", "quote", true), ("conversationAction", "pin", false), ("settings", "settings", false)] {
        harness.ask(cx, "ui.register", json!({ "kind": kind, "id": id, "title": format!("The {id}"), "icon": "star", "hover": hover })).unwrap();
    }
    // Before a view comes, a frame says it's starting.
    app.update(cx, |state, cx| state.select_conversation(Some(format!("user:{BOB}")), cx));
    // What it does to the chat's messages: changed, hidden, marked or drawn under.
    harness.ask(cx, "decorate.register", json!({})).unwrap();
    cx.executor().advance_clock(std::time::Duration::from_millis(20));
    cx.run_until_parked();
    let asked = harness.sent(cx).into_iter().find(|message| message["fn"] == "decorate").expect("the chat's messages are asked about");
    let count = asked["args"]["messages"].as_array().unwrap().len();
    let small = json!({ "type": "text", "props": {}, "children": [{ "type": "string", "props": { "text": "Under" }, "children": [] }] });
    let answers: Vec<serde_json::Value> = (0..count)
        .map(|index| match index % 4 {
            0 => json!({ "text": "Translated" }),
            1 => json!({ "hidden": true }),
            2 => json!({ "mark": { "label": "Checked", "icon": "check" } }),
            _ => json!({ "view": small }),
        })
        .collect();
    harness.say(cx, json!({ "t": "done", "n": asked["n"], "ok": true, "value": answers }));
    app.run(cx);
    let first = asked["args"]["messages"][0].clone();
    let decorated: crate::models::MessageView = serde_json::from_value(json!({ "id": first["id"], "groupId": first["groupId"], "senderId": first["senderId"], "createdAt": first["createdAt"], "status": "sent", "text": first["text"] })).unwrap();
    assert_eq!(cx.read(|cx| crate::ui::plugins::decorations(SERVER, &decorated, cx)).len(), 1);
    assert!(cx.read(|cx| crate::ui::plugins::decorations(crate::telegram::SERVER_ID, &decorated, cx).is_empty()));
    harness.plugins.update(cx, |plugins, cx| plugins.toggle_original(crate::plugins::decoration_key(SERVER, &decorated), cx));
    app.run(cx);
    assert!(cx.read(|cx| crate::ui::plugins::showing_original(SERVER, &decorated, cx)));

    cx.update(|cx| crate::ui::plugins::open(&uid, "panel", "stats", cx));
    app.run(cx);
    assert!(matches!(app.read(cx, |state| state.panel.clone()), Some(Panel::Plugin(_))));
    for view in ["panel:stats", "page:home", "dialog:ask", "settings:settings"] {
        harness.ask(cx, "ui.view", json!({ "id": view, "tree": every_node() })).unwrap();
    }
    app.run(cx);
    let handle = harness.plugins.update(cx, |plugins, _| plugins.handle(&uid, "panel", "stats"));
    assert_eq!(cx.read(|cx| crate::ui::plugins::title(handle, cx)), Some(("The stats".to_string(), uid.clone())));
    assert_eq!(cx.read(|cx| crate::ui::plugins::title_of(&uid, "Go", cx)), "Go (Plugin drawer, unverified)");
    assert_eq!(cx.read(|cx| crate::ui::plugins::rail_items(cx)).len(), 1);

    // The plugin's own inputs keep what's typed, and tell it.
    harness.sent(cx);
    let input = cx.read(|_| crate::ui::plugins::view::input_of(&uid, "0.6.3")).expect("the view's field");
    assert_eq!(cx.read(|cx| input.read(cx).text().to_string()), "typed", "it holds what the plugin said");
    input.update(cx, |input, cx| input.set_text("changed", cx));
    app.run(cx);
    let handled: Vec<serde_json::Value> = harness.sent(cx).into_iter().filter(|message| message["fn"] == "handler").collect();
    assert_eq!(handled[0]["args"], json!({ "id": "panel:stats|0.6.3|onChange", "value": "changed" }));
    for message in &handled {
        harness.say(cx, json!({ "t": "done", "n": message["n"], "ok": true }));
    }

    // Its page in the main area, and its dialog over the app.
    cx.update(|cx| crate::ui::plugins::open(&uid, "page", "home", cx));
    app.run(cx);
    assert!(app.read(cx, |state| state.plugin_page.is_some()));
    cx.update(|cx| crate::ui::plugins::open(&uid, "dialog", "ask", cx));
    app.run(cx);
    assert!(matches!(app.read(cx, |state| state.overlay.clone()), Some(crate::state::Overlay::Plugin(_))));
    app.update(cx, |state, cx| state.set_overlay(None, cx));

    // Its entries in a message's menu and a chat's, which tell it what they were used on.
    let message: crate::models::MessageView = serde_json::from_value(crate::testing::fixtures::message("m01", crate::testing::fixtures::DM, 1.0, BOB, "hi", json!({}))).unwrap();
    let conversation = app.read(cx, |state| state.active().and_then(|server| server.active_conversation().cloned())).expect("a chat is open");
    let entries = cx.read(|cx| crate::ui::plugins::message_entries(SERVER, &message, cx));
    assert!(entries[0].separator && entries[1].label == "The quote · Unverified");
    assert!(cx.read(|cx| crate::ui::plugins::message_entries(crate::telegram::SERVER_ID, &message, cx).is_empty()), "nothing on Telegram's");
    let chats = cx.read(|cx| crate::ui::plugins::conversation_entries(SERVER, &conversation, cx));
    assert_eq!(chats[1].label, "The pin · Unverified");
    harness.sent(cx);
    for action in [entries[1].action.clone().unwrap(), chats[1].action.clone().unwrap()] {
        app.window.update(cx, |_, window, cx| action(window, cx)).unwrap();
    }
    let actions: Vec<serde_json::Value> = harness.sent(cx).into_iter().filter(|message| message["fn"] == "action").collect();
    assert_eq!(actions[0]["args"]["target"]["text"], "hi", "with messages.read, the message itself");
    assert_eq!(actions[1]["args"]["target"]["name"], "Bob", "with conversations.read, the chat's name");
    for message in &actions {
        harness.say(cx, json!({ "t": "done", "n": message["n"], "ok": true }));
    }

    // Its section of Settings, and the Plugins page listing it with its log.
    for section in ["plugins".to_string(), format!("plugin:{uid}")] {
        app.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::Settings { section: Some(section) }), cx));
    }
    harness.plugins.update(cx, |plugins, cx| plugins.set_setting(&uid, "loud", json!(true), cx));
    app.run(cx);
    app.update(cx, |state, cx| state.set_overlay(None, cx));

    // Nothing of it shows while the app asks the person something.
    app.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::Verify { user_id: BOB.into() }), cx));
    assert!(cx.read(|cx| crate::plugins::security_question_up(cx)));
    app.update(cx, |state, cx| state.set_overlay(None, cx));
    // A stopped plugin's frames close, and its fields are forgotten.
    harness.plugins.update(cx, |plugins, cx| plugins.set_enabled(&uid, false, cx));
    app.run(cx);
    assert!(app.read(cx, |state| state.panel.is_none() && state.plugin_page.is_none()));
    assert!(crate::ui::plugins::view::input_of(&uid, "0.6.3").is_none());
}

/// A world with a linked Telegram account, its one chat open.
fn telegram_world() -> World {
    use crate::telegram::SERVER_ID as TELEGRAM;
    use crate::testing::fixtures::{IN_A_CHAT_MAY, NOW, message};
    let mut world = World::new("plugins-telegram");
    world.client["listServers"].as_array_mut().unwrap().push(json!({ "id": TELEGRAM, "kind": "telegram", "name": "Telegram", "username": "alice", "userId": "1" }));
    world.telegram = world.server.clone();
    world.telegram.insert("getSelf".into(), json!({ "userId": "1", "username": "alice", "role": "member", "deviceId": "" }));
    world.telegram.insert("getUsers".into(), json!([{ "id": "2", "username": "", "displayName": "Grace Hopper", "role": "member", "trust": "unverified" }]));
    let members: Vec<serde_json::Value> = ["1", "2"].iter().map(|id| json!({ "userId": id, "role": "member", "joinedAt": NOW })).collect();
    world.telegram.insert("getConversations".into(), json!([{ "key": "group:77", "kind": "group", "groupId": "77", "title": "Hackers", "ready": true, "lastActivityAt": NOW, "ownRead": 0, "members": members, "may": IN_A_CHAT_MAY }]));
    world.telegram.insert("getChannels".into(), json!([]));
    world.telegram.insert("loadMessages".into(), json!({ "messages": [message("m1", "77", 5.0, "2", "Lunch?", json!({}))], "hasMore": false }));
    world.telegram.insert("getDraft".into(), json!(""));
    world.telegram.insert("saveDraft".into(), serde_json::Value::Null);
    world
}

#[gpui::test]
fn nothing_of_a_telegram_chat_reaches_a_plugin(cx: &mut TestAppContext) {
    use crate::plugins::tests_running::Harness;
    use crate::telegram::SERVER_ID as TELEGRAM;
    crate::ui::motion::set_reduced(true);
    let harness = Harness::open_in(cx, &telegram_world(), "telegram-reader", &["conversations.read", "messages.read", "messages.decorate", "voice.control"], |m| {
        m["contributes"] = json!({ "commands": [{ "id": "hello", "title": "Say hello", "slash": "hello" }] });
    });
    let (app, uid) = (&harness.app, harness.uid.clone());
    app.answer("sendMessage", |_| Ok(serde_json::Value::Null));
    harness.ask(cx, "ui.register", json!({ "kind": "messageAction", "id": "quote", "title": "Quote", "hover": true })).unwrap();
    harness.ask(cx, "ui.register", json!({ "kind": "conversationAction", "id": "pin", "title": "Pin" })).unwrap();
    harness.ask(cx, "decorate.register", json!({})).unwrap();
    app.update(cx, |state, cx| {
        state.settings.reduce_motion = true;
        state.select_server(TELEGRAM, cx);
        state.select_conversation(Some("group:77".into()), cx);
    });
    app.settle(cx, |state| state.lists.get("77").is_some_and(|list| list.loaded));
    app.run(cx);
    harness.sent(cx);

    // No control of a plugin's is offered on its messages or its chat, and none is asked to decorate them.
    let message: crate::models::MessageView = serde_json::from_value(crate::testing::fixtures::message("m1", "77", 5.0, "2", "Lunch?", json!({}))).unwrap();
    assert!(cx.update(|cx| crate::ui::plugins::hover_actions(TELEGRAM, &message, cx)).is_empty(), "no action under the pointer");
    let conversation = app.read(cx, |state| state.active().and_then(|server| server.active_conversation().cloned())).expect("Telegram's chat is open");
    assert!(cx.read(|cx| crate::ui::plugins::conversation_entries(TELEGRAM, &conversation, cx)).is_empty());
    assert!(cx.read(|cx| harness.plugins.read(cx).decorations_for(TELEGRAM, &message)).is_empty());
    cx.executor().advance_clock(std::time::Duration::from_millis(20));
    cx.run_until_parked();
    assert!(!harness.sent(cx).iter().any(|message| message["fn"] == "decorate"), "nothing of it was handed over to decorate");

    // A command run while it's open, from its keys or the palette, is told of no chat.
    assert_eq!(cx.read(|cx| harness.plugins.read(cx).context_for(&uid, "", cx)), json!({ "conversation": null, "args": "" }));
    harness.plugins.update(cx, |plugins, cx| plugins.run_command(&uid, "hello", "", cx));
    let call = harness.sent(cx).into_iter().find(|message| message["fn"] == "command").expect("the command runs");
    assert_eq!(call["args"]["context"]["conversation"], serde_json::Value::Null);
    harness.say(cx, json!({ "t": "done", "n": call["n"], "ok": true }));

    // What's written there goes to Telegram as it's written, a slash and all, and what a plugin
    // would put in its message box goes nowhere.
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_input("/hello there");
    app.run(cx);
    let mut window = VisualTestContext::from_window(app.window.into(), cx);
    window.simulate_keystrokes("enter");
    app.run(cx);
    assert_eq!(app.calls_of("sendMessage").last().map(|args| args[1]["text"].clone()), Some(json!("/hello there")));
    assert!(!harness.sent(cx).iter().any(|message| message["fn"] == "command"), "the plugin's command didn't take it");
    harness.activate(cx);
    harness.ask(cx, "composer.insert", json!({ "text": "from a plugin" })).unwrap();
    app.run(cx);
    let chat = app.window.update(cx, |root, _, _| root.chat.as_ref().map(|(_, chat)| chat.clone())).unwrap().expect("a chat is open");
    assert_eq!(cx.read(|cx| chat.read(cx).composer_text(cx)), "", "a plugin writes nothing in a Telegram chat's box");

    // A call on the Telegram account, the device's one room, is left as it is.
    let voice = cx.read(|cx| crate::voice::get(cx)).expect("voice");
    voice.update(cx, |voice, _| voice.server_id = Some(TELEGRAM.into()));
    harness.ask(cx, "voice.mute", json!({ "muted": true })).unwrap();
    app.run(cx);
    assert!(!cx.read(|cx| voice.read(cx).muted), "a plugin doesn't mute it");
}
