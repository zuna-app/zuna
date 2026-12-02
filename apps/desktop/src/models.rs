//! The core's shapes (packages/core/src/types.ts), as the iOS app mirrors them in
//! Models.swift. Lenient: a field the core adds later doesn't stop anything showing.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct ServerInfo {
    pub name: String,
    pub version: String,
    pub has_icon: bool,
    pub claimed: bool,
    pub registration: String,
    pub max_upload_mb: f64,
    /// How many bots one person may have.
    pub max_bots: f64,
    pub retention_days: f64,
    pub emote_set_id: String,
    pub emote_set_name: String,
    pub user_count: f64,
    pub community_key: Option<String>,
    pub voice: Option<f64>,
    pub calls: Option<f64>,
    /// What its admins say about sharing a screen. Absent for anyone not signed in.
    pub screen_share: Option<ScreenRules>,
}

/// How much of the disk a server's data is on is free, which only its admins are told. It's
/// "low" while there's still room but not much, and "full" once nobody can send files.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct StorageStatus {
    /// Bytes.
    pub free: f64,
    pub total: f64,
    pub level: String,
}

impl StorageStatus {
    /// Whether the server's admins should be shown it: the disk is running out or full.
    pub fn needs_attention(&self) -> bool {
        self.level == "low" || self.level == "full"
    }
}

/// What a server's admins say about sharing a screen. Whether anyone may share, with sound, and
/// how many at once hold whatever an app does, and who may in a voice channel is their role's
/// "voice.screen" there. The rest is about media the server can't see, so apps keep to it themselves.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct ScreenRules {
    pub on: bool,
    pub sound: bool,
    pub admins_exempt: bool,
    pub max_per_channel: u32,
    pub max_per_server: u32,
    pub max_height: u32,
    pub max_fps: u32,
    pub max_kbps: u32,
}

impl Default for ScreenRules {
    fn default() -> Self {
        ScreenRules { on: true, sound: true, admins_exempt: false, max_per_channel: 0, max_per_server: 0, max_height: 0, max_fps: 0, max_kbps: 0 }
    }
}

/// A sound on the server's soundboard.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SoundView {
    pub id: String,
    pub name: String,
    pub emoji: String,
    pub duration_ms: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct InvitePreview {
    pub url: String,
    pub code: String,
    pub community_key: Option<String>,
    pub pin: Option<String>,
    /// The key the server's log of keys is signed with and the inviter's head of it, from the link,
    /// which signing up hands back to the core as it came.
    pub log: Option<String>,
    pub setup: bool,
    pub server: ServerInfo,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct AvatarRef {
    pub file_id: String,
    pub key: String,
    pub prefix: String,
    pub chunks: f64,
    pub mime: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct UserView {
    pub id: String,
    pub username: String,
    pub role: String,
    pub display_name: String,
    pub bio: String,
    pub avatar: Option<AvatarRef>,
    pub online: bool,
    pub last_seen_at: Option<f64>,
    pub hides_last_seen: bool,
    pub banned: bool,
    pub deleted: bool,
    pub trust: String,
    pub is_self: bool,
    /// Whether this person's role is below yours, so that what your role may do to people reaches
    /// them: banning, muting for everyone, disconnecting, and for the owner and admins giving a role.
    pub outranked: bool,
    /// Set for a bot, which shows a badge wherever its name does, and never as online or last seen.
    pub bot: Option<BotInfo>,
    /// A bot's commands, which typing "/" in a chat it's in offers. Nobody else has any.
    pub commands: Vec<BotCommand>,
    /// On a linked Telegram account, their first name, which mentioning them by name writes, as Telegram's apps do.
    pub first_name: String,
}

/// A command a bot answers to: what's typed after the "/", and what it's for.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct BotCommand {
    pub command: String,
    pub description: String,
}

/// A button under a bot's message. One with a link opens it, through the same question a link in a
/// message asks. One with data sends that back to the bot when it's pressed.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct MessageButton {
    pub text: String,
    pub url: Option<String>,
    pub data: Option<String>,
}

/// What makes an account a bot's: one a program runs, which reads everything said in the chats it's in.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct BotInfo {
    pub owner_id: String,
    /// Everyone on the server sees it. A private one is only there for its owner and for whoever is in a chat with it.
    pub listed: bool,
    /// Who may add it to a group: "owner", "admins" or "anyone".
    pub add: String,
}

/// A bot as its owner manages it, or one of the server's admins a listed one.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct BotView {
    /// Its account's ID, from when it's made.
    pub id: String,
    pub username: String,
    pub owner_id: String,
    pub listed: bool,
    pub add: String,
    /// Whether it may send files.
    pub files: bool,
    /// The channels a server admin gave it, which are the only ones it joins.
    pub channels: Vec<String>,
    /// Its program has signed up with its setup link. Until then it has no account.
    pub set_up: bool,
    pub created_at: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Attachment {
    pub file_id: String,
    pub key: String,
    pub prefix: String,
    pub chunks: f64,
    pub name: String,
    pub mime: String,
    pub size: f64,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub thumb: Option<String>,
    pub duration: Option<f64>,
    pub voice: Option<bool>,
    pub waveform: Option<String>,
    pub round: Option<bool>,
    pub sticker: Option<bool>,
    /// A GIF, from a linked Telegram account, which sends them as videos: playing by itself, over and over, without sound.
    pub gif: Option<bool>,
    pub share: Option<String>,
}

/// What a decrypted file is kept by: its ID and a hash of the key it was opened with. A message
/// elsewhere can name the same file with any key, and must never be shown this one's copy for it.
pub fn file_cache_id(file_id: &str, key: &str, prefix: &str) -> String {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::hash::{DefaultHasher, Hash, Hasher};

    thread_local! {
        static CACHE: RefCell<HashMap<u64, (String, String, String, String)>> = RefCell::new(HashMap::with_capacity(256));
    }

    let mut hasher = DefaultHasher::new();
    file_id.hash(&mut hasher);
    key.hash(&mut hasher);
    prefix.hash(&mut hasher);
    let fingerprint = hasher.finish();

    let hit = CACHE.with(|cache| {
        let cache = cache.borrow();
        cache.get(&fingerprint).and_then(|(f, k, p, id)| {
            (f == file_id && k == key && p == prefix).then(|| id.clone())
        })
    });
    if let Some(id) = hit {
        return id;
    }

    use sha2::{Digest, Sha256};
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = Sha256::new()
        .chain_update(b"zuna/file-cache/v1|")
        .chain_update(key.as_bytes())
        .chain_update(b"|")
        .chain_update(prefix.as_bytes())
        .finalize();
    let mut out = String::with_capacity(file_id.len() + 1 + 24);
    out.push_str(file_id);
    out.push('-');
    for &byte in &digest[..12] {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }

    CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.len() >= 1024 {
            cache.clear();
        }
        cache.insert(fingerprint, (file_id.to_string(), key.to_string(), prefix.to_string(), out.clone()));
    });
    out
}

impl AvatarRef {
    pub fn cache_id(&self) -> String {
        file_cache_id(&self.file_id, &self.key, &self.prefix)
    }
}

impl Attachment {
    pub fn cache_id(&self) -> String {
        file_cache_id(&self.file_id, &self.key, &self.prefix)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct EmoteRef {
    pub id: String,
    pub animated: Option<bool>,
    pub zero_width: Option<bool>,
    pub owner: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct LinkPreview {
    pub url: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub site_name: Option<String>,
    pub image: Option<PreviewImage>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct PreviewImage {
    pub data: String,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ForwardInfo {
    pub user_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct SharedLocation {
    pub lat: f64,
    pub lon: f64,
    pub accuracy: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ReactionView {
    pub key: String,
    pub emote: Option<EmoteRef>,
    pub user_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SystemEvent {
    #[serde(rename = "type")]
    pub kind: String,
    pub actor_id: Option<String>,
    pub target_ids: Option<Vec<String>>,
    pub seconds: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ReplyPreview {
    pub id: String,
    pub sender_id: String,
    pub text: String,
    pub has_attachment: bool,
    pub deleted: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct MessageView {
    pub id: String,
    pub group_id: String,
    pub seq: Option<f64>,
    /// Whoever's device signed it, from inside: the server isn't told. Empty until it opens.
    pub sender_id: String,
    pub created_at: f64,
    pub edited_at: Option<f64>,
    pub deleted_at: Option<f64>,
    pub pinned_at: Option<f64>,
    pub pinned_by: Option<String>,
    pub status: String,
    pub text: String,
    pub emotes: HashMap<String, EmoteRef>,
    pub attachments: Vec<Attachment>,
    pub mentions: Vec<String>,
    pub reply: Option<ReplyPreview>,
    pub reactions: Vec<ReactionView>,
    pub system: Option<SystemEvent>,
    pub preview: Option<LinkPreview>,
    pub forwarded: Option<ForwardInfo>,
    pub location: Option<SharedLocation>,
    /// Rows of buttons under a bot's message. Empty under anyone else's.
    pub buttons: Vec<Vec<MessageButton>>,
    pub upload_progress: Option<f64>,
    pub time_differs: Option<bool>,
    pub expires_at: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct GroupMemberView {
    pub user_id: String,
    pub role: String,
    pub joined_at: f64,
    pub no_keys: Option<bool>,
    pub not_on_roster: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ConversationView {
    pub key: String,
    pub kind: String,
    pub group_id: Option<String>,
    pub peer_id: Option<String>,
    pub title: String,
    pub avatar: Option<AvatarRef>,
    pub description: String,
    pub last_message: Option<MessageView>,
    pub last_activity_at: f64,
    pub unread: f64,
    pub mentioned: bool,
    pub unread_mentions: f64,
    pub pinned: bool,
    pub muted: bool,
    pub muted_until: Option<f64>,
    pub hidden: bool,
    pub marked_unread: bool,
    pub mentions_only: bool,
    pub blocked: bool,
    /// A direct message with a bot.
    pub bot: bool,
    pub members: Vec<GroupMemberView>,
    pub history_visible: bool,
    pub read_by: HashMap<String, f64>,
    pub own_read: f64,
    pub ready: bool,
    pub removed: bool,
    pub disappear_after: f64,
    pub slow_mode: f64,
    /// When slow mode lets you send here again (ms), or 0 if it does now. Always 0 for whoever it doesn't hold back.
    pub slow_until: f64,
    /// What you may do here (`ConversationPermission` in types.ts), as the core says.
    pub may: Vec<String>,
    /// In a group, what its members who aren't admins may do, as its roster says: "send", "pin",
    /// "add" and "details" (`GroupMay`). Nothing elsewhere.
    pub member_may: Option<Vec<String>>,
}

impl ConversationView {
    /// Whether this person may do something here, as the core says: "messages.moderate",
    /// "slow.exempt", "group.add", "group.details", "group.manage" and the rest.
    pub fn may(&self, permission: &str) -> bool {
        self.may.iter().any(|held| held == permission)
    }

    /// Whether this person is one of the conversation's own admins, as its members say. Only a
    /// linked Telegram account's groups are judged by it, as Telegram holds its own rules: what
    /// someone may do in a conversation of Zuna's is its `may`.
    pub fn is_admin(&self, self_id: &str) -> bool {
        self.members.iter().any(|member| member.user_id == self_id && member.role == "admin")
    }

    /// What it adds to unread counts: its unread messages, or one if only marked, and nothing while muted.
    pub fn counted_unread(&self) -> u32 {
        if self.muted {
            return 0;
        }
        if self.unread > 0.0 { self.unread as u32 } else if self.marked_unread { 1 } else { 0 }
    }

    /// Where its messages live before and after its group exists.
    pub fn list_id(&self) -> String {
        self.group_id.clone().unwrap_or_else(|| format!("pending:{}", self.key))
    }

    /// How far anyone else has read here, for the ticks, or -1 where nobody's reading is known, as in a channel.
    pub fn read_up_to(&self, self_id: &str) -> f64 {
        if self.kind == "channel" {
            return -1.;
        }
        self.read_by.iter().filter(|(id, _)| *id != self_id).map(|(_, seq)| *seq).fold(0., f64::max)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ChannelView {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub key: String,
    pub name: String,
    pub topic: String,
    pub category: String,
    pub bitrate: f64,
    pub position: f64,
    pub user_limit: f64,
    pub screen_limit: f64,
    pub sounds: bool,
    pub watch: bool,
    /// Whether Member doesn't see it, as what it says of Member refuses "channel.view": only the
    /// roles it allows see it and may be in it. Nobody else is told it's there.
    pub restricted: bool,
    /// What it says of each role, by role.
    pub permissions: HashMap<String, ChannelOverride>,
    /// What you may do there (`ChannelPermission` in types.ts), as the core says.
    pub may: Vec<String>,
    pub slow_mode: f64,
    pub unreadable: bool,
    pub conversation: Option<ConversationView>,
}

impl ChannelView {
    /// Whether this person may do something there, as the core says: "voice.screen", "voice.moderate" and the rest.
    pub fn may(&self, permission: &str) -> bool {
        self.may.iter().any(|held| held == permission)
    }
}

/// What a channel says of a role there: what it allows and refuses beyond the role's own permissions.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct ChannelOverride {
    pub allowed: Vec<String>,
    pub refused: Vec<String>,
}

/// One of a server's roles, as anyone on it sees it (`RoleView` in types.ts), which `getRoles` lists
/// in their order: the owner's, Admin, the server's own as its admins put them, then Member.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct RoleView {
    /// Its ID: "owner", "admin", "member", or one of the server's own.
    pub id: String,
    /// Which built-in role it is, or none for one of the server's own.
    pub builtin: Option<String>,
    /// What it's called, or empty if what the server gave couldn't be read or checked.
    pub name: String,
    /// One of the fixed palette's colours, by number, or 0 for none.
    pub colour: u32,
    /// Its place, 0 the highest.
    #[allow(dead_code)]
    pub position: u32,
    pub permissions: Vec<String>,
    /// The name and colour couldn't be read or checked, so they aren't shown.
    #[allow(dead_code)]
    pub unreadable: bool,
}

impl RoleView {
    /// Whether it's this built-in role: "owner", "admin" or "member".
    pub fn is(&self, builtin: &str) -> bool {
        self.builtin.as_deref() == Some(builtin)
    }

    /// What it's called, or that it's unnamed when what the server gave couldn't be read or checked (`roleName`).
    pub fn shown_name(&self) -> String {
        if self.name.is_empty() { crate::i18n::t("serverSettings.roles.unreadable").to_string() } else { self.name.clone() }
    }
}

/// The YouTube video a voice channel or a call watches together, as this device holds it (`WatchView`).
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct WatchView {
    /// New each time a video is put on where nothing was. Pressing Watch is for one session.
    pub session: String,
    pub video: WatchVideoView,
    pub playing: bool,
    /// Milliseconds into the video at `at`.
    pub position: f64,
    /// When that was, by this device's clock, in ms.
    pub at: f64,
    pub rate: f64,
    /// Who made the last change.
    pub changed_by: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct WatchVideoView {
    pub id: String,
    pub started_by: String,
    pub title: String,
    pub author: String,
    pub image: Option<PreviewImage>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct VoiceMember {
    pub channel_id: String,
    pub user_id: String,
    pub device_id: String,
    pub muted: bool,
    pub deafened: bool,
    pub server_muted: bool,
    pub camera: bool,
    pub screen: bool,
    pub since: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct CallView {
    pub group_id: String,
    pub started_by: String,
    pub started_at: f64,
    pub ringing: Vec<String>,
    pub declined: Vec<String>,
}

/// What the other person's app says of itself in a Telegram call.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TelegramCallRemote {
    pub muted: bool,
    pub camera: bool,
    pub screen: bool,
    pub low_battery: bool,
}

/// A call on the linked Telegram account (`TelegramCallView` in types.ts).
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TelegramCallView {
    pub id: i64,
    pub group_id: String,
    pub user_id: String,
    pub outgoing: bool,
    pub video: bool,
    /// "calling", "ringing", "connecting", "on" or "over".
    pub state: String,
    pub received: bool,
    pub connected_at: Option<f64>,
    pub emoji: Vec<String>,
    pub remote: TelegramCallRemote,
    pub ended: Option<String>,
    pub ended_text: String,
    pub rate: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct Emote {
    pub id: String,
    pub name: String,
    pub animated: bool,
    pub zero_width: bool,
    pub width: f64,
    pub height: f64,
    pub owner: String,
}

impl Emote {
    /// What a message or a reaction keeps of an emote it uses (the core's `EmoteRef`).
    pub fn to_ref(&self) -> serde_json::Value {
        serde_json::json!({ "id": self.id, "animated": self.animated, "zeroWidth": self.zero_width, "owner": self.owner })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct EmoteSet {
    pub set_id: String,
    pub set_name: String,
    pub emotes: Vec<Emote>,
}

impl EmoteSet {
    /// The emotes a text uses, by the word that names each, as a message sends them.
    pub fn refs_in(&self, text: &str) -> serde_json::Map<String, serde_json::Value> {
        if self.emotes.is_empty() {
            return serde_json::Map::new();
        }
        // Fast first-byte prefilter: skips words that cannot match any emote in the set.
        let mut first_ascii = [0u64; 2];
        let mut has_non_ascii = false;
        for emote in &self.emotes {
            if let Some(&b) = emote.name.as_bytes().first() {
                if b < 128 {
                    first_ascii[(b >> 6) as usize] |= 1u64 << (b & 63);
                } else {
                    has_non_ascii = true;
                }
            }
        }
        let mut out = serde_json::Map::new();
        for word in text.split_whitespace() {
            let Some(&b) = word.as_bytes().first() else { continue };
            if b < 128 {
                if (first_ascii[(b >> 6) as usize] & (1u64 << (b & 63))) == 0 {
                    continue;
                }
            } else if !has_non_ascii {
                continue;
            }
            if !out.contains_key(word) {
                if let Some(emote) = self.emotes.iter().find(|emote| emote.name == word) {
                    out.insert(word.to_string(), emote.to_ref());
                }
            }
        }
        out
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    pub pinned: Vec<String>,
    pub hidden: Vec<String>,
    pub muted: Vec<String>,
    pub muted_until: Option<HashMap<String, f64>>,
    pub marked_unread: Option<Vec<String>>,
    pub mentions_only: Option<Vec<String>>,
    pub blocked: Option<Vec<String>>,
    pub reported: Option<Vec<String>>,
    pub send_read_receipts: bool,
}

impl Preferences {
    pub fn blocked(&self) -> &[String] {
        self.blocked.as_deref().unwrap_or(&[])
    }

    pub fn reported(&self) -> &[String] {
        self.reported.as_deref().unwrap_or(&[])
    }
}

/// Someone reported to a server's admins, as the admins see it: how often, what for and
/// when last. Never what was said, which the server can't read, nor who reported them.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ReportView {
    pub user_id: String,
    pub count: f64,
    pub reasons: Vec<String>,
    pub last_at: f64,
}

/// Someone banned from a server, as its admins see it: when, and by which admin, whose
/// user ID is empty when the server doesn't know it.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct BanView {
    pub user_id: String,
    pub banned_at: f64,
    pub banned_by: String,
}

/// What someone can be reported for, in the order offered, with the key of what each is called
/// (`REPORT_REASON_LABELS` in lib/report.ts), to look up with `t`.
pub const REPORT_REASONS: [(&str, &str); 4] = [
    ("spam", crate::i18n::mark("details.report.spam")),
    ("harassment", crate::i18n::mark("details.report.harassment")),
    ("inappropriate", crate::i18n::mark("details.report.inappropriate")),
    ("other", crate::i18n::mark("details.report.other")),
];

/// What a reason for reporting someone is called.
pub fn report_reason_label(reason: &str) -> &str {
    REPORT_REASONS.iter().find(|(known, _)| *known == reason).map(|(_, label)| crate::i18n::t(*label)).unwrap_or(reason)
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct DeviceView {
    pub id: String,
    pub created_at: f64,
    pub last_seen_at: f64,
    pub is_current: bool,
    pub name: String,
}

/// What a server says it keeps about the account (`exportServerData`): its answer, to save as
/// it came, and the same in plain words, to show.
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerDataExport {
    pub json: String,
    pub file_name: String,
    pub sections: Vec<ServerDataSection>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerDataSection {
    pub id: String,
    pub title: String,
    pub about: String,
    pub rows: Vec<ServerDataRow>,
}

/// One thing kept. `kind` is "readable", "encrypted", "public", "withheld" or "none".
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerDataRow {
    pub label: String,
    pub value: String,
    pub kind: String,
    pub note: Option<String>,
}

/// A device that signed in to this account after this one, which the person is asked about
/// until they answer (`answerNewDevice`).
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct NewDevice {
    pub id: String,
    pub name: String,
    pub created_at: f64,
    /// "password" or "recovery": the secret it signed in with, if the core can tell.
    pub secret: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SearchResult {
    pub message: MessageView,
    pub conversation_key: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerEntry {
    /// "server", "telegram" for the Telegram account linked on this device, or "archive" for a
    /// backup opened to read (docs/BACKUPS_PLAN.md).
    pub kind: String,
    pub id: String,
    pub url: String,
    pub address: String,
    pub name: String,
    pub has_icon: bool,
    pub username: String,
    pub user_id: String,
    pub role: String,
    pub signed_out: Option<String>,
    /// Set for an opened backup, and only for one.
    pub archive: Option<ArchiveInfo>,
}

impl ServerEntry {
    pub fn is_telegram(&self) -> bool {
        self.kind == "telegram"
    }

    /// A backup opened to read, which never connects and changes nothing.
    pub fn is_archive(&self) -> bool {
        self.kind == "archive"
    }
}

/// What an opened backup says of itself, for its entry and its banner (`ArchiveInfo` in types.ts).
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ArchiveInfo {
    /// When the backup was made (ms).
    pub created_at: f64,
    /// Whether files' chunks are in it.
    pub files: bool,
    /// The device that made it hadn't read every conversation to its end, or couldn't reach the server.
    pub incomplete: bool,
    /// Files that were to be in it but aren't.
    pub files_missing: u32,
    /// The server's picture as a data URL.
    pub icon: Option<String>,
}

/// What every archive's ID begins with (`ARCHIVE_PREFIX` in types.ts).
pub const ARCHIVE_PREFIX: &str = "archive-";

/// Where linking a Telegram account stands (`TelegramLink` in types.ts).
#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TelegramLink {
    /// "starting", "qr", "phone", "code", "email", "password", "signup", "ready", "failed" or "unlinked".
    pub step: String,
    /// For "qr": the `tg://login` address the code holds.
    pub link: String,
    /// For "code": the number it went to, how many digits, where it went, and whether another can be asked for.
    pub phone: String,
    pub length: u32,
    pub via: String,
    pub can_resend: bool,
    /// For "email": the address it went to, partly hidden.
    pub pattern: String,
    /// For "password": the hint the account set.
    pub hint: String,
    /// For "failed": why.
    pub reason: String,
    /// For "unlinked": whether Telegram was told.
    pub signed_out: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerSelf {
    pub user_id: String,
    pub username: String,
    /// A role's ID: "owner", "admin", "member", or one of the server's own.
    pub role: String,
    pub device_id: String,
    /// What this person may do on the server (`SelfPermission` in types.ts): their role's
    /// permissions, and "roles.manage" for its owner and admins.
    pub may: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct SafetyEmoji {
    pub emoji: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default)]
pub struct SafetyCheck {
    pub emoji: Vec<SafetyEmoji>,
    pub trust: String,
    pub covers: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct MessagePage {
    pub messages: Vec<MessageView>,
    pub has_more: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Registered {
    pub server_id: String,
    pub recovery_key: String,
}

/// Where a server serves one of its emotes, at twice its size, which is how every place draws them.
pub fn emote_url(server_url: &str, id: &str) -> String {
    format!("{server_url}/api/emotes/{id}/2x.webp")
}

/// Reads a value from the core, or its default if it doesn't fit.
pub fn from_value<T: for<'de> Deserialize<'de> + Default>(value: Value) -> T {
    serde_json::from_value(value).unwrap_or_else(|error| {
        log::warn!("a value from the core didn't fit: {error}");
        T::default()
    })
}

/// Reads part of a value from the core where it is, as `from_value` does, without copying it
/// first: a message's part of its event holds its link preview's picture.
pub fn from_ref<T: for<'de> Deserialize<'de> + Default>(value: &Value) -> T {
    T::deserialize(value).unwrap_or_else(|error| {
        log::warn!("a value from the core didn't fit: {error}");
        T::default()
    })
}
