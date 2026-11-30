//! Making a backup of the server in front, and opening one, over Settings (docs/BACKUPS_PLAN.md).
//! Making one: whether files go in, the backup's own key shown once with Copy, or a password typed
//! twice instead, then where to save it, then how far along it is, with Cancel. Opening one: the
//! key or the password it was made with, then how far along, and its entry in the rail once done.

use std::path::PathBuf;

use gpui::{App, Div, EventEmitter, Focusable as _};

use super::*;
use crate::format::format_bytes;

/// The dialog is done with, whether or not a backup was made or opened.
pub struct Closed;

#[derive(Clone, PartialEq, Debug)]
pub enum Kind {
    /// A backup of this server.
    Make { server_id: String, server_name: String },
    /// The backup in this file.
    Open { path: PathBuf },
}

pub struct BackupDialog {
    state: Entity<AppState>,
    pub(crate) kind: Kind,
    /// Under way: being written, or read in. Cancel stops it.
    pub(crate) working: bool,
    /// The job its `backup_progress` events and `cancelBackup` name.
    job: String,
    // Making one.
    pub(crate) files: bool,
    /// Messages, files, and the files' size, as the core counts them.
    estimate: Option<(f64, f64, f64)>,
    /// The backup's own key, shown once, until a password is used instead.
    pub(crate) key: Option<String>,
    pub(crate) use_password: bool,
    pub(crate) password: Entity<TextInput>,
    pub(crate) confirm: Entity<TextInput>,
    strength: (u8, String),
    // Opening one.
    /// Whether the file asks for a password, once the core has read its header.
    pub(crate) needs_password: Option<bool>,
    pub(crate) secret: Entity<TextInput>,
    pub(crate) error: Option<String>,
    focused: Option<usize>,
    focus_pending: bool,
    _subscriptions: Vec<Subscription>,
}

impl EventEmitter<Closed> for BackupDialog {}

impl BackupDialog {
    pub fn new(state: Entity<AppState>, kind: Kind, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let make = |cx: &mut Context<Self>, masked: bool| cx.new(|cx| TextInput::new(cx, "").masked(masked));
        let (password, confirm, secret) = (make(cx, true), make(cx, true), make(cx, false));
        let mut subscriptions = vec![cx.observe(&state, |_, _, cx| cx.notify())];
        for (index, input) in [&password, &confirm, &secret].into_iter().enumerate() {
            subscriptions.push(cx.subscribe_in(input, window, move |view, _, event, window, cx| {
                match event {
                    InputEvent::Focused => view.focused = Some(index),
                    InputEvent::Blurred if view.focused == Some(index) => view.focused = None,
                    InputEvent::Changed => {
                        view.error = None;
                        if index == 0 {
                            view.rate(cx);
                        }
                    }
                    InputEvent::Submit => view.submit(window, cx),
                    InputEvent::Escape if !view.working => cx.emit(Closed),
                    _ => {}
                }
                cx.notify();
            }));
        }
        let job = format!("backup-{}", crate::format::now_ms() as u64);
        let mut dialog = BackupDialog {
            state: state.clone(),
            kind: kind.clone(),
            working: false,
            job,
            files: true,
            estimate: None,
            key: None,
            use_password: false,
            password,
            confirm,
            strength: (0, String::new()),
            needs_password: None,
            secret,
            error: None,
            focused: None,
            focus_pending: true,
            _subscriptions: subscriptions,
        };
        match kind {
            Kind::Make { server_id, .. } => {
                let core = state.read(cx).core.clone();
                let (key, estimate) = (core.call(None, "newBackupKey", vec![]), core.call(None, "backupEstimate", vec![json!(server_id)]));
                cx.spawn(async move |view, cx| {
                    let (key, estimate) = futures::join!(key, estimate);
                    view.update(cx, |view, cx| {
                        view.key = key.ok().and_then(|value| value.as_str().map(str::to_string));
                        view.estimate = estimate.ok().map(|value| {
                            let number = |name: &str| value.get(name).and_then(serde_json::Value::as_f64).unwrap_or(0.);
                            (number("messages"), number("files"), number("bytes"))
                        });
                        cx.notify();
                    })
                    .ok();
                })
                .detach();
            }
            Kind::Open { path } => {
                let call = state.read(cx).core.call(None, "backupNeedsPassword", vec![file_value(&path)]);
                cx.spawn(async move |view, cx| {
                    let result = call.await;
                    view.update(cx, |view, cx| {
                        match result {
                            Ok(value) => {
                                let password = value.as_bool().unwrap_or(false);
                                view.needs_password = Some(password);
                                view.secret.update(cx, |input, cx| input.set_masked(password, cx));
                            }
                            Err(error) => view.error = Some(error.message),
                        }
                        view.focus_pending = true;
                        cx.notify();
                    })
                    .ok();
                })
                .detach();
            }
        }
        dialog.rate(cx);
        dialog
    }

    fn rate(&mut self, cx: &mut Context<Self>) {
        let password = self.password.read(cx).text().to_string();
        let rating = self.state.read(cx).core.password_strength(password, Vec::new());
        cx.spawn(async move |view, cx| {
            let strength = rating.await;
            view.update(cx, |view, cx| {
                view.strength = strength;
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Whether what's chosen and typed is enough to go on.
    pub(crate) fn ready(&self, cx: &App) -> bool {
        if self.working {
            return false;
        }
        match &self.kind {
            Kind::Make { .. } if self.use_password => {
                let password = self.password.read(cx).text();
                password.chars().count() >= MIN_PASSWORD && self.strength.0 >= 2 && self.confirm.read(cx).text() == password
            }
            Kind::Make { .. } => self.key.is_some(),
            Kind::Open { .. } => self.needs_password.is_some() && !self.secret.read(cx).text().trim().is_empty(),
        }
    }

    /// The secret as the core takes it: `{ key }` or `{ password }`.
    fn secret_value(&self, cx: &App) -> serde_json::Value {
        match &self.kind {
            Kind::Make { .. } if self.use_password => json!({ "password": self.password.read(cx).text() }),
            Kind::Make { .. } => json!({ "key": self.key.clone().unwrap_or_default() }),
            Kind::Open { .. } if self.needs_password == Some(true) => json!({ "password": self.secret.read(cx).text() }),
            Kind::Open { .. } => json!({ "key": self.secret.read(cx).text() }),
        }
    }

    pub(crate) fn submit(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        if !self.ready(cx) {
            return;
        }
        self.error = None;
        match self.kind.clone() {
            Kind::Make { server_id, server_name } => self.make(server_id, server_name, cx),
            Kind::Open { path } => self.open(path, cx),
        }
        cx.notify();
    }

    /// Asks where to save it, then makes it in the app's cache and moves it there.
    fn make(&mut self, server_id: String, server_name: String, cx: &mut Context<Self>) {
        let downloads = dirs::download_dir().unwrap_or_else(std::env::temp_dir);
        let chosen = cx.prompt_for_new_path(&downloads, Some(&backup_file_name(&server_name)));
        let secret = self.secret_value(cx);
        let (files, job) = (self.files, self.job.clone());
        let core = self.state.read(cx).core.clone();
        cx.spawn(async move |view, cx| {
            let Ok(Ok(Some(path))) = chosen.await else { return };
            let Ok(call) = view.update(cx, |view, cx| {
                view.working = true;
                view.state.update(cx, |state, _| state.backup_progress = None);
                cx.notify();
                core.call(None, "exportBackup", vec![json!(server_id), secret, json!({ "files": files, "job": job, "app": crate::platform::VERSION })])
            }) else {
                return;
            };
            let result = call.await;
            view.update(cx, |view, cx| {
                view.working = false;
                match result {
                    Ok(value) => {
                        let file = value.get("file").cloned().unwrap_or_default();
                        match crate::host::save_value(&file, &path, true) {
                            Ok(()) => {
                                let mut said = t("backups.saved").to_string();
                                if value.get("caughtUp").and_then(serde_json::Value::as_bool) == Some(false) {
                                    said = format!("{said} {}", t("backups.savedOffline"));
                                }
                                let missing = value.get("filesMissing").and_then(serde_json::Value::as_u64).unwrap_or(0);
                                if missing > 0 {
                                    said = format!("{said} {}", tr!("backups.filesMissing", count = missing));
                                }
                                view.state.update(cx, |state, cx| state.toast(said, ToastKind::Info, cx));
                                cx.emit(Closed);
                            }
                            Err(error) => view.error = Some(tr!("settings.data.couldntSave", error = error)),
                        }
                    }
                    Err(error) if error.code.as_deref() == Some("cancelled") => {
                        view.state.update(cx, |state, cx| state.toast(t("errors.backupCancelled"), ToastKind::Info, cx));
                    }
                    Err(error) => view.error = Some(error.message),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn open(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        self.working = true;
        self.state.update(cx, |state, _| state.backup_progress = None);
        let call = self.state.read(cx).core.call(None, "openBackup", vec![file_value(&path), self.secret_value(cx), json!(self.job)]);
        cx.spawn(async move |view, cx| {
            let result = call.await;
            view.update(cx, |view, cx| {
                view.working = false;
                match result {
                    Ok(value) => {
                        let id = value.get("id").and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
                        let already = value.get("already").and_then(serde_json::Value::as_bool).unwrap_or(false);
                        let dropped = value.get("dropped").and_then(serde_json::Value::as_u64).unwrap_or(0);
                        view.state.update(cx, |state, cx| {
                            if already {
                                state.toast(t("backups.alreadyOpen"), ToastKind::Info, cx);
                                state.select_server(&id, cx);
                                state.set_overlay(None, cx);
                            } else {
                                if dropped > 0 {
                                    state.toast(tr!("backups.dropped", count = dropped), ToastKind::Security, cx);
                                }
                                state.add_server(id, true, cx);
                            }
                        });
                        cx.emit(Closed);
                    }
                    Err(error) if error.code.as_deref() == Some("cancelled") || error.message == t("errors.backupCancelled") => {}
                    Err(error) => view.error = Some(error.message),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn cancel(&mut self, cx: &mut Context<Self>) {
        if self.working {
            let call = self.state.read(cx).core.call(None, "cancelBackup", vec![json!(self.job)]);
            cx.spawn(async move |_, _| {
                call.await.ok();
            })
            .detach();
        } else {
            cx.emit(Closed);
        }
    }

    fn progress(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = theme(cx);
        let progress = self.state.read(cx).backup_progress.clone().filter(|progress| progress.job == self.job);
        let (label, fraction) = match &progress {
            Some(progress) => (
                match progress.stage.as_str() {
                    "catching_up" => t("backups.progress.catchingUp"),
                    "messages" => t("backups.progress.messages"),
                    "files" => t("backups.progress.files"),
                    _ => t("backups.progress.reading"),
                },
                progress.fraction(),
            ),
            None => (t("backups.progress.starting"), 0.),
        };
        div()
            .flex()
            .flex_col()
            .gap(px(8.))
            .child(div().flex().items_center().gap(px(8.)).text_color(theme.text2).child(spinner(14., theme.text2)).child(label))
            .child(div().h(px(6.)).w_full().rounded(px(3.)).bg(theme.bg4).child(div().h_full().rounded(px(3.)).bg(theme.accent).w(gpui::relative(fraction))))
            .into_any_element()
    }

    fn make_body(&self, cx: &mut Context<Self>) -> Div {
        let theme = theme(cx);
        let mut body = div().flex().flex_col().gap(px(14.));
        let size = match self.estimate {
            Some((messages, files, bytes)) => tr!("backups.make.contents", messages = messages as u64, files = files as u64, size = format_bytes(bytes)),
            None => String::new(),
        };
        let files_on = self.files;
        body = body.child(Self::option_row(
            t("backups.make.files"),
            if size.is_empty() { t("backups.make.filesHint").to_string() } else { format!("{} {size}", t("backups.make.filesHint")) },
            switch("backup-files", files_on, cx).on_click(cx.listener(move |view, _, _, cx| {
                view.files = !files_on;
                cx.notify();
            })),
            &theme,
        ));
        if self.use_password {
            let password = self.password.read(cx).text().to_string();
            let confirm = self.confirm.read(cx).text().to_string();
            let hint = if password.is_empty() { tr!("settings.security.passwordMinimum", count = MIN_PASSWORD) } else if self.strength.1.is_empty() { String::new() } else { crate::ui::password_strength(self.strength.0).to_string() };
            let mismatch = (!confirm.is_empty() && !password.starts_with(&confirm)).then(|| t("common.passwordsDontMatch").to_string());
            body = body
                .child(div().text_color(theme.text2).child(t("backups.make.passwordText")))
                .child(field(Some(t("backups.make.password")), self.password.clone(), None, Some(hint), self.focused == Some(0), None, cx))
                .child(field(Some(t("backups.make.confirm")), self.confirm.clone(), mismatch, None, self.focused == Some(1), None, cx))
                .child(link_button("backup-use-key", t("backups.make.useKey"), cx).on_click(cx.listener(|view, _, _, cx| {
                    view.use_password = false;
                    cx.notify();
                })));
        } else {
            let key = self.key.clone().unwrap_or_default();
            let copy = key.clone();
            body = body
                .child(div().text_color(theme.text2).child(t("backups.make.keyText")))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .p(px(12.))
                        .rounded(RADIUS_M)
                        .bg(theme.bg2)
                        .border_1()
                        .border_color(theme.line)
                        .child(named_div("backup-key").flex_1().min_w_0().font_family(crate::theme::FONT_MONO).text_size(px(13.)).child(key))
                        .child(button("backup-copy-key", ButtonKind::Default, ButtonSize::Small, self.key.is_none(), cx).child(icon("copy", 13., theme.text1)).child(t("backups.make.copy")).on_click(cx.listener(move |view, _, _, cx| {
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(copy.clone()));
                            view.state.update(cx, |state, cx| state.toast(t("backups.make.copied"), ToastKind::Info, cx));
                        }))),
                )
                .child(link_button("backup-use-password", t("backups.make.usePassword"), cx).on_click(cx.listener(|view, _, _, cx| {
                    view.use_password = true;
                    view.focus_pending = true;
                    cx.notify();
                })));
        }
        body
    }

    fn open_body(&self, cx: &mut Context<Self>) -> Div {
        let theme = theme(cx);
        let mut body = div().flex().flex_col().gap(px(14.));
        let Some(password) = self.needs_password else { return body.child(spinner(16., theme.text3)) };
        let label = if password { t("backups.open.password") } else { t("backups.open.key") };
        body = body
            .child(div().text_color(theme.text2).child(if password { t("backups.open.passwordText") } else { t("backups.open.keyText") }))
            .child(field(Some(label), self.secret.clone(), None, None, self.focused == Some(2), None, cx));
        body
    }

    fn option_row(title: &str, hint: String, control: impl IntoElement, theme: &Theme) -> AnyElement {
        div()
            .flex()
            .items_center()
            .gap(px(12.))
            .child(div().flex_1().min_w_0().flex().flex_col().gap(px(2.)).child(div().font_weight(FontWeight::MEDIUM).child(title.to_string())).child(div().text_size(px(12.5)).text_color(theme.text2).child(hint)))
            .child(control)
            .into_any_element()
    }
}

impl SettingsView {
    /// The dialog that makes a backup or opens one.
    pub(crate) fn open_backup_dialog(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        let state = self.state.clone();
        let dialog = cx.new(|cx| BackupDialog::new(state, kind, window, cx));
        self._subscriptions.push(cx.subscribe(&dialog, |view, _, _: &Closed, cx| {
            view.backup = None;
            cx.notify();
        }));
        self.backup = Some(dialog);
        cx.notify();
    }

    /// "Back up this server", on the server's Your data page.
    pub(super) fn backup_section(&mut self, server: &crate::state::ServerState, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let (server_id, server_name) = (server.entry.id.clone(), server.entry.name.clone());
        vec![
            Self::divider(&theme),
            Self::subheading(t("backups.make.title")),
            div().mt(px(-8.)).text_size(px(13.)).text_color(theme.text2).child(tr!("backups.make.lead", server = server_name)).into_any_element(),
            div()
                .child(button("make-backup", ButtonKind::Default, ButtonSize::Normal, false, cx).child(icon("hard-drive", 14., theme.text1)).child(t("backups.make.button")).on_click(cx.listener(move |view, _, window, cx| {
                    view.open_backup_dialog(Kind::Make { server_id: server_id.clone(), server_name: server_name.clone() }, window, cx)
                })))
                .into_any_element(),
        ]
    }

    /// The backups opened on this device, each with Remove, and "Open a backup…", in Connections.
    pub(super) fn backup_list(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = theme(cx);
        let state = self.state.read(cx);
        let archives: Vec<_> = state.order.iter().filter_map(|id| state.servers.get(id)).filter(|server| server.entry.is_archive()).map(|server| server.entry.clone()).collect();
        let mut parts = vec![
            Self::divider(&theme),
            Self::subheading(t("backups.list.title")),
            div().mt(px(-8.)).text_size(px(12.5)).text_color(theme.text2).child(t("backups.list.hint")).into_any_element(),
        ];
        for entry in archives {
            let image = self.state.update(cx, |state, cx| state.archive_icon(&entry, cx));
            let made = entry.archive.as_ref().map(|archive| crate::format::format_day(archive.created_at)).unwrap_or_default();
            let row_id = SharedString::from(format!("archive-row-{}", entry.id));
            let remove_id = SharedString::from(format!("remove-archive-{}", entry.id));
            let (state, id) = (self.state.clone(), entry.id.clone());
            parts.push(
                named_div(row_id)
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .py(px(8.))
                    .text_size(px(14.))
                    .child(avatar(AvatarProps { name: entry.name.clone(), seed: entry.address.clone(), image, size: 32., online: false, rounded: true, dot_border: theme.bg_chat }, cx).opacity(0.6))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(div().font_weight(FontWeight::MEDIUM).truncate().child(entry.name.clone()))
                            .child(div().mt(px(1.)).text_size(px(12.5)).text_color(theme.text2).truncate().child(tr!("backups.list.made", date = made, username = entry.username))),
                    )
                    .child(button(remove_id, ButtonKind::Danger, ButtonSize::Small, false, cx).child(t("backups.remove")).on_click(move |_, _, cx| {
                        state.update(cx, |state, cx| state.set_overlay(Some(crate::state::Overlay::LeaveServer { server_id: id.clone(), from_section: Some("connections".into()) }), cx))
                    }))
                    .into_any_element(),
            );
        }
        parts.push(
            div()
                .child(button("open-backup", ButtonKind::Default, ButtonSize::Normal, false, cx).child(icon("folder-open", 14., theme.text1)).child(t("backups.open.button")).on_click(cx.listener(|_, _, window, cx| {
                    let chosen = cx.prompt_for_paths(gpui::PathPromptOptions { files: true, directories: false, multiple: false, prompt: None });
                    cx.spawn_in(window, async move |view, cx| {
                        let Ok(Ok(Some(paths))) = chosen.await else { return };
                        let Some(path) = paths.into_iter().next() else { return };
                        view.update_in(cx, |view, window, cx| view.open_backup_dialog(Kind::Open { path }, window, cx)).ok();
                    })
                    .detach();
                })))
                .into_any_element(),
        );
        parts
    }
}

/// A file on disk as the core takes one (`$file` in apps/ios/core-bundle/src/wire.ts).
fn file_value(path: &std::path::Path) -> serde_json::Value {
    json!({ "$file": { "path": path.to_string_lossy(), "type": "application/octet-stream" } })
}

/// `<server>-<date>.zunabackup`, with nothing a file system refuses in its name.
pub fn backup_file_name(server_name: &str) -> String {
    let safe: String = server_name.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' }).collect();
    let safe = safe.trim_matches(['-', '.']);
    let day = chrono::Local::now().format("%Y-%m-%d");
    format!("{}-{day}.zunabackup", if safe.is_empty() { "zuna" } else { safe })
}

/// A button that reads as a link, under what it changes.
fn link_button(id: &'static str, label: &str, cx: &App) -> gpui::Stateful<Div> {
    let theme = theme(cx);
    named_div(id).text_size(px(13.)).text_color(theme.accent_text).cursor_pointer().hover(|style| style.underline()).child(label.to_string())
}

impl Render for BackupDialog {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = theme(cx);
        if self.focus_pending {
            self.focus_pending = false;
            match (&self.kind, self.use_password) {
                (Kind::Make { .. }, true) => self.password.focus_handle(cx).focus(window, cx),
                (Kind::Open { .. }, _) if self.needs_password.is_some() => self.secret.focus_handle(cx).focus(window, cx),
                _ => {}
            }
        }
        let (title, text, action) = match &self.kind {
            Kind::Make { server_name, .. } => (t("backups.make.title").to_string(), tr!("backups.make.text", server = server_name), t("backups.make.save")),
            Kind::Open { path } => (t("backups.open.title").to_string(), path.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default(), t("backups.open.open")),
        };
        let body = if self.working {
            div().child(self.progress(cx))
        } else {
            match &self.kind {
                Kind::Make { .. } => self.make_body(cx),
                Kind::Open { .. } => self.open_body(cx),
            }
        };
        let ready = self.ready(cx);
        let working = self.working;
        named_div("backup-layer")
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .p(px(28.))
            .bg(theme::color(theme::black_a(0.6)))
            .occlude()
            .child(
                named_div("backup-dialog")
                    .w(px(480.))
                    .flex()
                    .flex_col()
                    .bg(theme.bg1)
                    .border_1()
                    .border_color(theme.line_strong)
                    .rounded(px(14.))
                    .shadow(shadow_l())
                    .child(div().pt(px(16.)).px(px(20.)).pb(px(4.)).text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).child(title))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(14.))
                            .px(px(20.))
                            .pt(px(10.))
                            .pb(px(20.))
                            .text_size(px(13.5))
                            .child(div().text_color(theme.text2).child(text))
                            .child(body)
                            .when_some(self.error.clone(), |el, error| el.child(named_div("backup-error").text_size(px(12.5)).text_color(theme.red).child(error))),
                    )
                    .child(
                        div()
                            .flex()
                            .justify_end()
                            .gap(px(8.))
                            .px(px(20.))
                            .pb(px(16.))
                            .child(button("backup-cancel", ButtonKind::Ghost, ButtonSize::Normal, false, cx).child(t("common.cancel")).on_click(cx.listener(|view, _, _, cx| view.cancel(cx))))
                            .when(!working, |el| {
                                el.child(button("backup-confirm", ButtonKind::Primary, ButtonSize::Normal, !ready, cx).child(action).when(ready, |el| el.on_click(cx.listener(|view, _, window, cx| view.submit(window, cx)))))
                            }),
                    ),
            )
    }
}

#[cfg(test)]
mod tests {
    //! An opened backup in the app, as a person comes across it: its entry in the rail, a chat
    //! with the banner where the message box was and a menu that changes nothing, removing it
    //! after asking, and the dialogs that make and open one.

    use gpui::{TestAppContext, VisualTestContext};
    use serde_json::{Value, json};

    use super::*;
    use crate::testing::fixtures::*;
    use crate::testing::{App as Running, World};

    /// What an `ArchiveSession` has, which is all the app may ask of one.
    const READS: [&str; 19] = [
        "getConversations", "getUsers", "getEmotes", "getPreferences", "getSelf", "getConnectionState", "getInfo", "getChannels", "getVoiceMembers",
        "getCalls", "getSounds", "getNewDevices", "loadMessages", "loadAround", "loadNewer", "messageById", "loadPins", "search", "unreadMentions",
    ];
    const READS_TOO: [&str; 5] = ["searchCoverage", "mediaCounts", "loadMedia", "downloadFile", "downloadChunk"];

    fn settings_of(app: &Running, cx: &mut TestAppContext) -> Entity<SettingsView> {
        app.window.update(cx, |root, _, _| root.settings.as_ref().and_then(|(_, view)| view.clone().downcast::<SettingsView>().ok())).unwrap().expect("Settings are open")
    }

    fn quiet(world: World) -> World {
        let mut world = world;
        // No call ringing, whose card would cover what's tested.
        world.server["getCalls"] = json!([]);
        world
    }

    #[gpui::test]
    fn an_opened_backup_is_read_and_never_written(cx: &mut TestAppContext) {
        let app = Running::open(cx, &quiet(World::new("archive-reading").with_archive()));
        app.update(cx, |state, cx| {
            state.settings.reduce_motion = true;
            state.select_server(ARCHIVE, cx);
        });
        crate::ui::motion::set_reduced(true);
        app.run(cx);
        assert!(app.drawn(cx, &format!("rail-button-{ARCHIVE}")), "it's an entry of its own in the rail");
        assert!(app.drawn(cx, "archive-notice"), "its chats say it's a backup, and that it's missing some");
        app.update(cx, |state, cx| state.select_conversation(Some(format!("user:{BOB}")), cx));
        app.settle(cx, |state| state.lists.get(DM).is_some_and(|list| list.loaded));
        app.run(cx);
        assert!(app.drawn(cx, "archive-banner"), "the banner is where the message box would be");
        assert!(app.drawn(cx, "archive-mark"));
        // A message's menu has what reads, and nothing that changes anything.
        let chat = app.window.update(cx, |root, _, _| root.chat.as_ref().map(|(_, chat)| chat.clone())).unwrap().expect("a chat is open");
        let at = cx.read(|cx| chat.read(cx).row_point(0)).expect("drawn");
        let mut window = VisualTestContext::from_window(app.window.into(), cx);
        window.simulate_mouse_move(at, None, gpui::Modifiers::none());
        window.simulate_mouse_down(at, gpui::MouseButton::Right, gpui::Modifiers::none());
        window.simulate_mouse_up(at, gpui::MouseButton::Right, gpui::Modifiers::none());
        app.run(cx);
        let labels = cx.read(|cx| crate::ui::menu::open_labels(cx));
        assert!(labels.contains(&t("message.action.copyText").to_string()), "{labels:?}");
        for changes in [t("message.action.reply"), t("message.action.forward"), t("message.action.pin"), t("message.action.deleteForEveryone"), t("common.edit")] {
            assert!(!labels.contains(&changes.to_string()), "{changes} in {labels:?}");
        }
        assert!(cx.read(|cx| crate::ui::menu::open_reactions(cx)).is_empty(), "nothing to react with");
        app.update(cx, |_, cx| crate::ui::menu::close_menu(cx));
        // Nothing was fetched for it: its emotes show by their names.
        assert!(app.read(cx, |state| !state.pictures.keys().any(|key| key.starts_with('/'))), "an emote's picture was asked for");
        // The app asked it only what it has.
        for call in app.calls().into_iter().filter(|call| call.server.as_deref() == Some(ARCHIVE)) {
            assert!(READS.contains(&call.method.as_str()) || READS_TOO.contains(&call.method.as_str()), "{} was asked of an archive", call.method);
        }
    }

    #[gpui::test]
    fn an_opened_backup_is_removed_after_asking(cx: &mut TestAppContext) {
        let app = Running::open(cx, &quiet(World::new("archive-removing").with_archive()));
        app.answer("closeArchive", |_| Ok(Value::Null));
        app.update(cx, |state, cx| {
            state.settings.reduce_motion = true;
            state.select_server(SERVER, cx);
            state.set_overlay(Some(Overlay::Settings { section: Some("connections".into()) }), cx);
        });
        app.run(cx);
        // Apart from the servers, with no Leave of its own.
        assert!(app.drawn(cx, &format!("archive-row-{ARCHIVE}")));
        assert!(!app.drawn(cx, &format!("connection-server-{ARCHIVE}")));
        app.click(cx, &format!("remove-archive-{ARCHIVE}"));
        assert_eq!(app.read(cx, |state| state.overlay.clone()), Some(Overlay::LeaveServer { server_id: ARCHIVE.into(), from_section: Some("connections".into()) }));
        app.click(cx, "cancel");
        assert!(app.calls_of("closeArchive").is_empty());
        app.click(cx, &format!("remove-archive-{ARCHIVE}"));
        app.click(cx, "leave");
        assert_eq!(app.calls_of("closeArchive"), vec![vec![json!(ARCHIVE)]]);
        assert!(app.calls_of("leaveServer").is_empty(), "a backup is never a server signed out of");
        assert!(!app.read(cx, |state| state.servers.contains_key(ARCHIVE)));
    }

    #[gpui::test]
    fn a_backup_is_made_with_its_own_key_or_a_password(cx: &mut TestAppContext) {
        let app = Running::open(cx, &quiet(World::new("archive-making")));
        app.answer("newBackupKey", |_| Ok(json!("ABCD-EFGH")));
        app.answer("backupEstimate", |_| Ok(json!({ "messages": 120, "files": 3, "bytes": 2_000_000 })));
        app.update(cx, |state, cx| {
            state.settings.reduce_motion = true;
            state.select_server(SERVER, cx);
            state.set_overlay(Some(Overlay::Settings { section: Some("data".into()) }), cx);
        });
        app.run(cx);
        app.click(cx, "make-backup");
        let view = settings_of(&app, cx);
        let dialog = cx.read(|cx| view.read(cx).backup.clone()).expect("the dialog is open");
        assert_eq!(app.calls_of("backupEstimate"), vec![vec![json!(SERVER)]]);
        assert_eq!(cx.read(|cx| dialog.read(cx).key.clone()).as_deref(), Some("ABCD-EFGH"));
        assert!(app.drawn(cx, "backup-key") && cx.read(|cx| dialog.read(cx).ready(cx)), "the key is shown, and that's enough to go on");
        app.click(cx, "backup-files");
        assert!(!cx.read(|cx| dialog.read(cx).files));
        // A password instead, which has to be as strong as an account's and typed twice.
        app.click(cx, "backup-use-password");
        assert!(cx.read(|cx| dialog.read(cx).use_password && !dialog.read(cx).ready(cx)));
        let (password, confirm) = cx.read(|cx| (dialog.read(cx).password.clone(), dialog.read(cx).confirm.clone()));
        password.update(cx, |input, cx| input.set_text("short", cx));
        confirm.update(cx, |input, cx| input.set_text("short", cx));
        app.run(cx);
        assert!(!cx.read(|cx| dialog.read(cx).ready(cx)));
        app.click(cx, "backup-use-key");
        assert!(cx.read(|cx| !dialog.read(cx).use_password && dialog.read(cx).ready(cx)));
        // How far along it is, as the core says, while it's written.
        dialog.update(cx, |dialog, _| dialog.working = true);
        let job = cx.read(|cx| dialog.read(cx).job.clone());
        app.event(cx, json!({ "type": "backup_progress", "serverId": SERVER, "job": job, "stage": "files", "done": 1, "total": 4 }));
        assert_eq!(app.read(cx, |state| state.backup_progress.as_ref().map(|progress| progress.fraction())), Some(0.25));
        app.answer("cancelBackup", |_| Ok(Value::Null));
        app.click(cx, "backup-cancel");
        assert_eq!(app.calls_of("cancelBackup"), vec![vec![json!(job)]]);
    }

    #[gpui::test]
    fn a_backup_is_opened_with_what_it_asks_for(cx: &mut TestAppContext) {
        let app = Running::open(cx, &quiet(World::new("archive-opening")));
        app.answer("backupNeedsPassword", |_| Ok(json!(false)));
        app.answer("openBackup", |args| {
            assert_eq!(args[0]["$file"]["path"], json!("/backups/server.zunabackup"));
            assert_eq!(args[1], json!({ "key": "ABCD-EFGH" }));
            Ok(json!({ "id": ARCHIVE, "already": false, "dropped": 2 }))
        });
        let opened = World::new("archive-opening").with_archive();
        let servers = opened.client["listServers"].clone();
        app.answer("listServers", move |_| Ok(servers.clone()));
        app.update(cx, |state, cx| {
            state.settings.reduce_motion = true;
            state.select_server(SERVER, cx);
            state.set_overlay(Some(Overlay::Settings { section: Some("connections".into()) }), cx);
        });
        app.run(cx);
        assert!(app.drawn(cx, "open-backup"));
        let view = settings_of(&app, cx);
        app.window.update(cx, |_, window, cx| view.update(cx, |view, cx| view.open_backup_dialog(Kind::Open { path: "/backups/server.zunabackup".into() }, window, cx))).unwrap();
        app.run(cx);
        let dialog = cx.read(|cx| view.read(cx).backup.clone()).expect("the dialog is open");
        assert_eq!(cx.read(|cx| dialog.read(cx).needs_password), Some(false));
        assert!(!cx.read(|cx| dialog.read(cx).ready(cx)), "nothing typed yet");
        let secret = cx.read(|cx| dialog.read(cx).secret.clone());
        secret.update(cx, |input, cx| input.set_text("ABCD-EFGH", cx));
        app.run(cx);
        app.click(cx, "backup-confirm");
        assert_eq!(app.calls_of("openBackup").len(), 1);
        app.settle(cx, |state| state.servers.contains_key(ARCHIVE));
        assert_eq!(app.read(cx, |state| state.active_server.clone()).as_deref(), Some(ARCHIVE), "it's shown once it's open");
        assert!(app.toasts(cx).iter().any(|toast| toast == &tr!("backups.dropped", count = 2)));
    }
}
