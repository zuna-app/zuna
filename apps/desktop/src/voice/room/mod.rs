//! One connection to a voice channel's room on the media server, which only ever sees
//! encrypted media (packages/ui/src/voice/room.ts). Keys come from the channel's MLS group
//! through the core. LiveKit's Rust SDK encrypts frames as livekit-client does, so the
//! desktop, the web and the iPhone open what this sends and the other way round.

mod shared;
mod slots;
#[cfg(test)]
mod tests;

use shared::watch;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use futures::StreamExt;
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use livekit::e2ee::key_provider::{KeyDerivationAlgorithm, KeyProvider, KeyProviderOptions};
use livekit::e2ee::{E2eeOptions, EncryptionType};
use livekit::id::{ParticipantIdentity, TrackSid};
use livekit::options::{AudioEncoding, TrackPublishOptions, VideoCodec, VideoEncoding};
use livekit::prelude::*;
use livekit::webrtc::audio_source::native::NativeAudioSource;
use livekit::webrtc::audio_source::{AudioSourceOptions, RtcAudioSource};
use livekit::webrtc::audio_stream::native::NativeAudioStream;
use livekit::webrtc::prelude::{AudioFrame, I420Buffer, VideoBuffer, VideoFrame, VideoResolution, VideoRotation};
use livekit::webrtc::video_source::RtcVideoSource;
use livekit::webrtc::video_source::native::NativeVideoSource;
use livekit::webrtc::video_stream::native::NativeVideoStream;
use parking_lot::Mutex;
use sha2::Sha256;

use super::audio::{FRAME, Mixer, RATE};
use crate::i18n::t;

/// How long after hearing of a new key this device starts sending under it, so that
/// everyone else has heard too. It keeps listening under both meanwhile.
const NEW_KEY_SEND_DELAY: Duration = Duration::from_millis(1500);
/// How many keys each sender's frames can be under at once, as LiveKit keeps them (VOICE_KEY_RING).
const KEY_RING: i32 = 16;
/// The microphone and a share, in how LiveKit's protocol numbers what can be published.
/// Whether LiveKit's permission lets a source be published: nothing at all when it may publish
/// nothing, as for a role that may neither speak, share nor use the camera, and otherwise any
/// source when it names none, or the ones it names.
pub fn publishes(can_publish: bool, sources: &[i32], source: i32) -> bool {
    can_publish && (sources.is_empty() || sources.contains(&source))
}

pub const CAMERA_SOURCE: i32 = 1;
pub const MICROPHONE_SOURCE: i32 = 2;
pub const SCREEN_SOURCE: i32 = 3;
pub const SCREEN_SOUND_SOURCE: i32 = 4;
const DEFAULT_AUDIO_KBPS: u64 = 64;

/// Who a device is in a room, from its identity, `user.device`: (user, device).
pub fn parse_identity(identity: &str) -> Option<(String, String)> {
    let parts: Vec<&str> = identity.split('.').collect();
    let hex = |text: &str| text.len() == 32 && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
    match parts.as_slice() {
        [user, device] if hex(user) && hex(device) => Some((user.to_string(), device.to_string())),
        _ => None,
    }
}

fn user_of(identity: &str) -> Option<String> {
    parse_identity(identity).map(|(user, _)| user)
}

/// The key one sender's media is under, from the room's key for an epoch (`voiceSenderKey`).
pub fn sender_key(room_key: &[u8], identity: &str) -> Vec<u8> {
    let hkdf = hkdf::Hkdf::<Sha256>::new(Some(&[]), room_key);
    let mut out = vec![0u8; 32];
    hkdf.expand(format!("zuna/voice/sender/v1|{identity}").as_bytes(), &mut out).expect("32 bytes is a valid length");
    out
}

/// Which of a sender's key slots an epoch's key goes in. A few epochs go by before one is reused.
pub fn key_index(epoch: u64) -> i32 {
    (epoch % KEY_RING as u64) as i32
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Connected,
    Reconnecting,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Quality {
    Excellent,
    Good,
    Poor,
    Lost,
    #[default]
    Unknown,
}

/// What the room says, for the voice store.
#[derive(Debug)]
pub enum Event {
    Status(Status),
    /// It went away without being asked to, and why, in LiveKit's words.
    Closed(Option<livekit::DisconnectReason>),
    /// Who's sending what changed.
    Media,
    Speaking(HashSet<String>),
    Quality(Quality),
    /// Someone came in or left, not counting native shares.
    Participants(Option<String>, Option<String>),
    /// What this device may publish changed: an admin's mute, or a share being allowed.
    Permissions,
}

/// A picture to show.
#[derive(Clone)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    /// BGRA, top row first, made into an image where it was decoded, so that a view drawing it
    /// whole hands GPUI this one and copies nothing. `None` only with a `surface`.
    pub image: Option<Arc<gpui::RenderImage>>,
    /// Counts up with each new frame, so a view knows when to draw again.
    pub serial: u64,
    /// On macOS, what VideoToolbox decoded, as it is on the GPU, in place of `image`: GPUI
    /// draws it from there, so it never passes through the CPU.
    #[cfg(target_os = "macos")]
    pub surface: Option<crate::platform::screen_capture::Picture>,
}

impl Frame {
    /// A picture from BGRA pixels, top row first, which it keeps without copying.
    pub(crate) fn of(width: u32, height: u32, bgra: Vec<u8>, serial: u64) -> Frame {
        let image = image::RgbaImage::from_raw(width, height, bgra).map(|buffer| Arc::new(gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(buffer)])));
        Frame { width, height, image, serial, #[cfg(target_os = "macos")] surface: None }
    }
}

/// A picture sent turned, as an iPhone sharing its screen from ReplayKit sends it while lying on
/// its side, turned upright: by `rotation` clockwise, as libwebrtc's own renderers turn it. BGRA,
/// top row first, as it is and with its size.
pub(crate) fn upright(width: u32, height: u32, bgra: Vec<u8>, rotation: VideoRotation) -> (u32, u32, Vec<u8>) {
    let (w, h) = (width as usize, height as usize);
    if rotation == VideoRotation::VideoRotation0 || w == 0 || h == 0 || bgra.len() != w * h * 4 {
        return (width, height, bgra);
    }
    let mut turned = vec![0u8; bgra.len()];
    if rotation == VideoRotation::VideoRotation180 {
        for (to, from) in turned.chunks_exact_mut(4).zip(bgra.chunks_exact(4).rev()) {
            to.copy_from_slice(from);
        }
        return (width, height, turned);
    }
    let clockwise = rotation == VideoRotation::VideoRotation90;
    // In blocks, so that the rows read and the columns written both stay in the cache. The
    // turned picture is `h` wide.
    const BLOCK: usize = 32;
    for top in (0..h).step_by(BLOCK) {
        for left in (0..w).step_by(BLOCK) {
            for y in top..(top + BLOCK).min(h) {
                for x in left..(left + BLOCK).min(w) {
                    let (to_x, to_y) = if clockwise { (h - 1 - y, x) } else { (y, w - 1 - x) };
                    let (from, to) = ((y * w + x) * 4, (to_y * h + to_x) * 4);
                    turned[to..to + 4].copy_from_slice(&bgra[from..from + 4]);
                }
            }
        }
    }
    (height, width, turned)
}

pub type Feed = Arc<Mutex<Option<Frame>>>;

/// Rings each time any video has a new picture, so that a view showing one draws it then.
static PICTURES: std::sync::LazyLock<tokio::sync::watch::Sender<u64>> = std::sync::LazyLock::new(|| tokio::sync::watch::Sender::new(0));

/// Puts a video's new picture in its feed, and rings for it.
pub(crate) fn show(feed: &Feed, frame: Frame) {
    *feed.lock() = Some(frame);
    PICTURES.send_modify(|count| *count = count.wrapping_add(1));
}

/// Changes as any video has a new picture. Pictures that come while one is being drawn
/// ring once between them.
pub fn pictures() -> tokio::sync::watch::Receiver<u64> {
    PICTURES.subscribe()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VideoSource {
    Camera,
    Screen,
}

/// One video someone is sending.
#[derive(Clone)]
pub struct VideoTile {
    pub key: String,
    pub user_id: String,
    pub source: VideoSource,
    pub local: bool,
    /// A share someone else is sending with its sound, which can be made quieter here.
    pub sound: bool,
    pub feed: Feed,
}

impl PartialEq for VideoTile {
    fn eq(&self, other: &Self) -> bool {
        self.key == other.key && self.sound == other.sound
    }
}

struct RemoteAudio {
    user_id: String,
    screen: bool,
    mixer_id: u64,
    /// The loop reading the track. It waits on the next frame, which never comes once the
    /// track is gone, so it's ended from here rather than left to notice.
    task: tokio::task::AbortHandle,
}

struct RemoteVideo {
    feed: Feed,
    task: tokio::task::AbortHandle,
}

// Ending a track's loop drops its stream, which lets go of the track, and for video of its last frame.
impl Drop for RemoteAudio {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Drop for RemoteVideo {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// How loud each person is: their voice, and their share's sound.
pub type Volumes = Arc<dyn Fn(&str, bool) -> f32 + Send + Sync>;

struct Shared {
    mixer: Mixer,
    audio: Mutex<HashMap<TrackSid, RemoteAudio>>,
    videos: Mutex<HashMap<TrackSid, RemoteVideo>>,
    volumes: Mutex<Volumes>,
    closed: AtomicBool,
    identity: String,
    /// The keys in use, newest first: (index, key, epoch).
    keys: Mutex<Vec<(i32, Vec<u8>, u64)>>,
    provider: KeyProvider,
    /// Which epoch each slot holds, and when one that's been replaced is retired. Everyone else's
    /// keys are set under its lock, so that one being set and a slot being retired never cross.
    slots: Mutex<slots::KeySlots>,
    /// Everyone keys have been set for here, whose slots LiveKit keeps until the room is left, whether they're here or not.
    keyed: Mutex<HashSet<String>>,
    /// The timers retiring slots, stopped when the room is left.
    retiring: slots::Timers,
    /// The key index this device sends under.
    sending: Mutex<i32>,
    /// Bumped with each new key, so a delayed switch that's been overtaken does nothing.
    key_serial: AtomicU64,
    /// Who has offered a track without encryption while here. Every app encrypts all it sends, so
    /// that's the media server, or whoever holds its secret, speaking as someone without the group's
    /// key, which LiveKit would play undecrypted. Nothing of theirs is played or drawn until they leave.
    refused: Mutex<HashSet<String>>,
}

pub struct VoiceRoom {
    room: Arc<Room>,
    shared: Arc<Shared>,
    mic: Mutex<Option<(NativeAudioSource, LocalTrackPublication)>>,
    camera: Mutex<Option<(LocalTrackPublication, crate::media::record::Camera, Feed)>>,
    share_sound: Mutex<Option<(NativeAudioSource, LocalTrackPublication)>>,
    /// A share's picture, which goes from this connection, as a browser's does.
    share_video: Mutex<Option<(NativeVideoSource, LocalTrackPublication)>>,
    pub server_muted: AtomicBool,
    pub url: String,
    /// The relays a call through the proxy goes by (voice/proxy.rs).
    relays: Option<Arc<crate::voice::proxy::Relays>>,
}

fn key_options() -> KeyProviderOptions {
    // As in the apps: a key that doesn't open a frame is no reason to give up on it, and
    // HKDF, as a key from the MLS exporter is already random.
    KeyProviderOptions { key_derivation_algorithm: KeyDerivationAlgorithm::HKDF, ratchet_window_size: 0, failure_tolerance: -1, key_ring_size: KEY_RING, ..Default::default() }
}

impl VoiceRoom {
    /// Comes into a room, listening under the room's first key. Throws with something to tell the person.
    pub async fn join(url: String, token: String, identity: String, epoch: u64, room_key: Vec<u8>, mixer: Mixer, volumes: Volumes) -> Result<(VoiceRoom, UnboundedReceiver<Event>), String> {
        let provider = KeyProvider::new(key_options());
        let mut slots = slots::KeySlots::default();
        let (index, _) = slots.take(epoch, std::time::Instant::now());
        provider.set_key(&ParticipantIdentity(identity.clone()), index, sender_key(&room_key, &identity));
        let mut options = RoomOptions::default();
        options.auto_subscribe = true;
        options.adaptive_stream = true;
        options.dynacast = true;
        options.encryption = Some(E2eeOptions { encryption_type: EncryptionType::Gcm, key_provider: provider.clone() });
        // Through the proxy, where one is set, by relays on this device alone.
        let relays = match crate::host::net::proxy() {
            Some(proxy) => Some(crate::voice::proxy::prepare((*proxy).clone()).await?),
            None => None,
        };
        let (room, events) = Room::connect(&url, &token, options).await.map_err(|error| {
            log::warn!("joining a voice room: {error}");
            if let Some(relays) = &relays {
                crate::voice::proxy::finish(relays);
            }
            t("voice.couldntConnect").to_string()
        })?;
        room.e2ee_manager().set_enabled(true);
        let shared = Arc::new(Shared {
            mixer,
            audio: Mutex::new(HashMap::new()),
            videos: Mutex::new(HashMap::new()),
            volumes: Mutex::new(volumes),
            closed: AtomicBool::new(false),
            identity: identity.clone(),
            keys: Mutex::new(vec![(index, room_key, epoch)]),
            provider,
            slots: Mutex::new(slots),
            keyed: Mutex::new(HashSet::new()),
            retiring: slots::Timers::default(),
            sending: Mutex::new(index),
            key_serial: AtomicU64::new(0),
            refused: Mutex::new(HashSet::new()),
        });
        let room = Arc::new(room);
        // Those already here, and everything they send.
        for participant in room.remote_participants().values() {
            shared.install_for(&participant.identity().0);
            for publication in participant.track_publications().values() {
                shared.check_offered(publication, participant);
            }
            for publication in participant.track_publications().values() {
                if let Some(track) = publication.track() {
                    shared.subscribed(&room, track, publication.clone(), participant.clone());
                }
            }
        }
        let (sender, receiver) = unbounded();
        tokio_spawn(watch(room.clone(), shared.clone(), events, sender));
        Ok((VoiceRoom { room, shared, mic: Mutex::new(None), camera: Mutex::new(None), share_sound: Mutex::new(None), share_video: Mutex::new(None), server_muted: AtomicBool::new(false), url, relays }, receiver))
    }

    /// LiveKit's room, for reading its statistics.
    pub fn room_handle(&self) -> &Room {
        &self.room
    }

    /// Whether this device may publish a source, as the media server says.
    pub fn may_publish(&self, source: i32) -> bool {
        self.room.local_participant().permission().is_none_or(|permission| publishes(permission.can_publish, &permission.can_publish_sources, source))
    }

    // --- Keys ---

    /// A new epoch's key: everyone else is listened to under it at once, and this device sends under it a moment later.
    pub fn update_keys(&self, epoch: u64, room_key: Vec<u8>, first: bool) {
        let _runtime = crate::host::tokio().enter();
        let shared = self.shared.clone();
        let index = {
            let mut keys = shared.keys.lock();
            if keys.first().is_some_and(|(_, _, current)| *current == epoch) {
                return;
            }
            let mut slots = shared.slots.lock();
            let (index, retire_at) = slots.take(epoch, std::time::Instant::now());
            if let Some(at) = retire_at {
                shared.retire_at(at);
            }
            keys.insert(0, (index, room_key.clone(), epoch));
            keys.truncate(2);
            log::debug!("voice: listening under epoch {epoch}'s key, in slot {index}");
            for participant in self.room.remote_participants().values() {
                shared.set_key_of(&participant.identity().0, index, sender_key(&room_key, &participant.identity().0));
            }
            index
        };
        let serial = shared.key_serial.fetch_add(1, Ordering::Relaxed) + 1;
        let room = self.room.clone();
        let switch = move || {
            if shared.key_serial.load(Ordering::Relaxed) != serial || shared.closed.load(Ordering::Relaxed) {
                return;
            }
            shared.provider.set_key(&ParticipantIdentity(shared.identity.clone()), index, sender_key(&room_key, &shared.identity));
            *shared.sending.lock() = index;
            shared.apply_sending_index(&room);
        };
        if first {
            switch();
        } else {
            tokio_spawn(async move {
                tokio::time::sleep(NEW_KEY_SEND_DELAY).await;
                switch();
            });
        }
    }


    // --- Microphone ---

    /// The source the microphone's frames go to, before it's published.
    pub fn microphone_source() -> NativeAudioSource {
        NativeAudioSource::new(AudioSourceOptions { echo_cancellation: false, noise_suppression: false, auto_gain_control: false }, RATE, 1, 0)
    }

    /// Publishes the microphone, unless an admin's mute means the media server wouldn't take it.
    pub async fn publish_mic(&self, source: NativeAudioSource, kbps: u64, muted: bool) -> Result<(), String> {
        if self.server_muted.load(Ordering::Relaxed) || self.mic.lock().is_some() {
            return Ok(());
        }
        let track = LocalAudioTrack::create_audio_track("microphone", RtcAudioSource::Native(source.clone()));
        let options = TrackPublishOptions {
            source: TrackSource::Microphone,
            dtx: true,
            red: true,
            audio_encoding: Some(AudioEncoding { max_bitrate: (if kbps > 0 { kbps } else { DEFAULT_AUDIO_KBPS }) * 1000 }),
            ..Default::default()
        };
        let publication = self.room.local_participant().publish_track(LocalTrack::Audio(track), options).await.map_err(|error| error.to_string())?;
        if muted {
            publication.mute();
        }
        self.shared.apply_sending_index(&self.room);
        *self.mic.lock() = Some((source, publication));
        Ok(())
    }

    pub async fn unpublish_mic(&self) {
        let taken = self.mic.lock().take();
        if let Some((_, publication)) = taken {
            self.room.local_participant().unpublish_track(&publication.sid()).await.ok();
        }
    }

    /// The source the microphone sends to, once published.
    pub fn mic_source(&self) -> Option<NativeAudioSource> {
        self.mic.lock().as_ref().map(|(source, _)| source.clone())
    }

    pub fn set_muted(&self, muted: bool) {
        // LiveKit tells the media server from a task of its own, which needs the runtime.
        let _runtime = crate::host::tokio().enter();
        if let Some((_, publication)) = self.mic.lock().as_ref() {
            if muted { publication.mute() } else { publication.unmute() }
        }
    }

    // --- Listening ---

    /// Says how loud everyone is, which also covers being deafened.
    pub fn set_volumes(&self, volumes: Volumes) {
        *self.shared.volumes.lock() = volumes;
        self.shared.apply_volumes();
    }

    // --- Video ---

    /// Everything being sent that can be watched, and from here.
    pub fn videos(&self) -> Vec<VideoTile> {
        let mut tiles = Vec::new();
        let local = self.room.local_participant();
        if let Some((publication, _, feed)) = self.camera.lock().as_ref() {
            if !publication.is_muted() {
                if let Some(user) = user_of(&self.shared.identity) {
                    tiles.push(VideoTile { key: format!("{}/{}", self.shared.identity, publication.sid()), user_id: user, source: VideoSource::Camera, local: true, sound: false, feed: feed.clone() });
                }
            }
        }
        let _ = local;
        // A native share's sound goes out from the person's own connection, beside the picture from another.
        let mut sound = HashSet::new();
        for participant in self.room.remote_participants().values() {
            if let Some(user) = user_of(&participant.identity().0) {
                if participant.track_publications().values().any(|publication| publication.source() == TrackSource::ScreenshareAudio) {
                    sound.insert(user);
                }
            }
        }
        let videos = self.shared.videos.lock();
        for participant in self.room.remote_participants().values() {
            let identity = participant.identity().0;
            let Some((user, _)) = parse_identity(&identity) else { continue };
            for (sid, publication) in participant.track_publications() {
                if publication.kind() != TrackKind::Video || publication.is_muted() {
                    continue;
                }
                let Some(video) = videos.get(&sid) else { continue };
                let source = if publication.source() == TrackSource::Screenshare { VideoSource::Screen } else { VideoSource::Camera };
                tiles.push(VideoTile { key: format!("{identity}/{sid}"), user_id: user.clone(), source, local: false, sound: source == VideoSource::Screen && sound.contains(&user), feed: video.feed.clone() });
            }
        }
        tiles
    }

    pub fn camera_on(&self) -> bool {
        self.camera.lock().is_some()
    }

    /// Turns the camera on or off, or says why it can't come on.
    pub async fn set_camera(&self, on: bool, device: &str) -> Result<(), String> {
        if !on {
            let taken = self.camera.lock().take();
            if let Some((publication, camera, _)) = taken {
                drop(camera);
                self.room.local_participant().unpublish_track(&publication.sid()).await.ok();
            }
            return Ok(());
        }
        if self.camera.lock().is_some() {
            return Ok(());
        }
        let feed: Feed = Arc::new(Mutex::new(None));
        let (width, height) = (1280u32, 720u32);
        let source = NativeVideoSource::new(VideoResolution { width, height }, false);
        let sending = source.clone();
        let preview = feed.clone();
        let serial = AtomicU64::new(0);
        let camera = crate::media::record::Camera::start_feed(device, 720, move |width, height, mut bgra| {
            let mut buffer = I420Buffer::new(width, height);
            let (stride_y, stride_u, stride_v) = buffer.strides();
            let (y, u, v) = buffer.data_mut();
            livekit::webrtc::native::yuv_helper::argb_to_i420(&bgra, width * 4, y, stride_y, u, stride_u, v, stride_v, width as i32, height as i32);
            let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_micros() as i64).unwrap_or(0);
            sending.capture_frame(&VideoFrame { rotation: VideoRotation::VideoRotation0, timestamp_us: at, frame_metadata: None, buffer });
            // Your own camera as you'd see yourself in a mirror, once it's gone out as it is.
            crate::media::mirror(&mut bgra, width as usize);
            show(&preview, Frame::of(width, height, bgra, serial.fetch_add(1, Ordering::Relaxed) + 1));
        })?;
        let track = LocalVideoTrack::create_video_track("camera", RtcVideoSource::Native(source));
        let options = TrackPublishOptions {
            source: TrackSource::Camera,
            video_codec: VideoCodec::VP8,
            simulcast: true,
            video_encoding: Some(VideoEncoding { max_bitrate: 1_700_000, max_framerate: 30. }),
            ..Default::default()
        };
        let publication = self.room.local_participant().publish_track(LocalTrack::Video(track), options).await.map_err(|_| t("voice.camera.none").to_string())?;
        self.shared.apply_sending_index(&self.room);
        *self.camera.lock() = Some((publication, camera, feed));
        Ok(())
    }

    // --- A share's sound ---

    /// Sends the computer's sound beside a share's picture: stereo at 48 kHz.
    pub async fn start_share_sound(&self, kbps: u64) -> Result<NativeAudioSource, String> {
        let source = NativeAudioSource::new(AudioSourceOptions { echo_cancellation: false, noise_suppression: false, auto_gain_control: false }, RATE, 2, 0);
        let track = LocalAudioTrack::create_audio_track("screen-audio", RtcAudioSource::Native(source.clone()));
        let options = TrackPublishOptions { source: TrackSource::ScreenshareAudio, dtx: false, red: false, audio_encoding: Some(AudioEncoding { max_bitrate: kbps * 1000 }), ..Default::default() };
        let publication = self.room.local_participant().publish_track(LocalTrack::Audio(track), options).await.map_err(|error| error.to_string())?;
        self.shared.apply_sending_index(&self.room);
        *self.share_sound.lock() = Some((source.clone(), publication));
        Ok(source)
    }

    pub async fn stop_share_sound(&self) {
        let taken = self.share_sound.lock().take();
        if let Some((_, publication)) = taken {
            self.room.local_participant().unpublish_track(&publication.sid()).await.ok();
        }
    }

    // --- A share's picture ---

    /// Sends a screen share's picture from this connection, as a browser sends one: H.264 in one
    /// layer, at the server's terms. On Windows and Linux it comes already encoded on the GPU
    /// (`zuna-screenshare`), in H.264 or AV1, and on macOS VideoToolbox encodes it in H.264, as
    /// Chromium did there. AV1 goes out under encryption in an envelope of OBUs that only the
    /// native app opens (patches/webrtc-sys.patch).
    pub async fn start_share_video(&self, width: u32, height: u32, fps: u32, kbps: u32, codec: VideoCodec) -> Result<NativeVideoSource, String> {
        #[cfg(target_os = "macos")]
        let (source, encoder) = (NativeVideoSource::new(VideoResolution { width, height }, true), livekit::options::VideoEncoderBackend::VideoToolbox);
        #[cfg(not(target_os = "macos"))]
        let (source, encoder) = (NativeVideoSource::new_encoded(VideoResolution { width, height }), livekit::options::VideoEncoderBackend::PreEncoded);
        // Named `screen`, which tells those watching it came from the desktop app: a browser's and
        // the iPhone's are `screen_share`.
        let track = LocalVideoTrack::create_video_track("screen", RtcVideoSource::Native(source.clone()));
        let options = TrackPublishOptions {
            source: TrackSource::Screenshare,
            video_codec: codec,
            simulcast: false,
            video_encoding: Some(VideoEncoding { max_bitrate: kbps as u64 * 1000, max_framerate: fps as f64 }),
            video_encoder: encoder,
            ..Default::default()
        };
        let publication = self.room.local_participant().publish_track(LocalTrack::Video(track), options).await.map_err(|error| error.to_string())?;
        // The frame cryptor comes with publishing, and starts at the first key otherwise.
        self.shared.apply_sending_index(&self.room);
        *self.share_video.lock() = Some((source.clone(), publication));
        Ok(source)
    }

    pub async fn stop_share_video(&self) {
        let taken = self.share_video.lock().take();
        if let Some((_, publication)) = taken {
            self.room.local_participant().unpublish_track(&publication.sid()).await.ok();
        }
    }

    // --- Stats ---

    /// How many are here, counting this device.
    pub fn people(&self) -> usize {
        self.room.remote_participants().len() + 1
    }

    pub fn key_state(&self) -> Option<(i32, u64)> {
        self.shared.keys.lock().first().map(|(index, _, epoch)| (*index, *epoch))
    }

    pub fn encrypted(&self) -> bool {
        self.room.e2ee_manager().enabled()
    }

    pub fn close(&self) {
        if self.shared.closed.swap(true, Ordering::Relaxed) {
            return;
        }
        self.shared.retiring.stop();
        self.camera.lock().take();
        for (_, audio) in self.shared.audio.lock().drain() {
            self.shared.mixer.remove(audio.mixer_id);
        }
        self.shared.videos.lock().clear();
        let room = self.room.clone();
        let relays = self.relays.clone();
        tokio_spawn(async move {
            room.close().await.ok();
            if let Some(relays) = relays {
                crate::voice::proxy::finish(&relays);
            }
        });
    }
}

impl Drop for VoiceRoom {
    fn drop(&mut self) {
        self.close();
    }
}

fn tokio_spawn<F: std::future::Future<Output = ()> + Send + 'static>(future: F) {
    crate::host::tokio().spawn(future);
}

/// Sends 10 ms of the microphone to the room.
pub fn send_frame(source: &NativeAudioSource, samples: Vec<i16>, channels: u32) {
    let per_channel = samples.len() as u32 / channels.max(1);
    let frame = AudioFrame { data: samples.into(), sample_rate: RATE, num_channels: channels, samples_per_channel: per_channel };
    let source = source.clone();
    let _ = crate::host::tokio().block_on(async move { source.capture_frame(&frame).await });
}

#[allow(dead_code)]
const _FRAME_IS_10_MS: () = assert!(FRAME == RATE as usize / 100);
