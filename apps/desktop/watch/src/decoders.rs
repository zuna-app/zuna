//! Whether this system's GStreamer, which WebKitGTK plays video through, can decode what YouTube
//! sends: VP9 or AV1 with Opus in WebM, or H.264 or AV1 with AAC in MP4, and somewhere to play its
//! sound, which WebKit looks for as `autoaudiosink`, a plugin as good as any. WebKit only tells YouTube
//! it plays what it finds decoders for, so where it finds none the player says only that the video
//! can't be played, and the app says instead what to install. Asked of GStreamer's own registry,
//! loaded as WebKitGTK loads it, less what its sandbox keeps from working (`out_of_the_sandbox`),
//! by the caps each decoder or demuxer takes, as WebKit looks.

use std::ffi::{CStr, CString, c_char, c_int, c_uint, c_void};
use std::ptr::null_mut;

use libloading::{Library, Symbol};

/// GstElementFactoryListType's decoders and demuxers, GstRank's none and marginal, and GstPadDirection's sink.
const DECODER: u64 = 1 << 0;
const DEMUXER: u64 = 1 << 5;
const NONE: c_int = 0;
const MARGINAL: c_int = 64;
const SINK: c_int = 2;

/// A link of a GList, as GLib lays it out.
#[repr(C)]
struct Link {
    data: *mut c_void,
    next: *mut Link,
    _prev: *mut Link,
}

/// NVIDIA's decoders, GStreamer's `nvcodec`, which can't work in WebKit's sandbox: CUDA needs
/// /dev/nvidia-uvm, which bubblewrap isn't given and can't be, as WebKit takes no path under /dev.
/// GStreamer's registry, made outside the sandbox, lists them all the same, so WebKit tells YouTube
/// it plays AV1, which without dav1d or FFmpeg's AV1 only `nvav1dec` decodes, and YouTube sends
/// it: its sound plays, and the picture stays black. So they're ranked out of this process's
/// GStreamer, where `check` then doesn't count them, and given back as `GST_PLUGIN_FEATURE_RANK`
/// takes ranks, for the web processes, which then pick a decoder that works, or tell YouTube
/// they can't, and get VP9 instead. Asked before any thread starts, so that the environment can
/// still be set after it, as loading GStreamer starts none.
pub fn out_of_the_sandbox() -> Option<String> {
    // SAFETY: GStreamer's own functions, by their C signatures, on a list it made, freed once,
    // whose names are copied before they're freed. The library stays loaded, as in `check`.
    unsafe {
        let library = Library::new("libgstreamer-1.0.so.0").ok()?;
        let init: Symbol<unsafe extern "C" fn(*mut c_int, *mut *mut *mut c_char, *mut *mut c_void) -> c_int> = library.get(b"gst_init_check\0").ok()?;
        let elements: Symbol<unsafe extern "C" fn(u64, c_int) -> *mut c_void> = library.get(b"gst_element_factory_list_get_elements\0").ok()?;
        let plugin_of: Symbol<unsafe extern "C" fn(*mut c_void) -> *const c_char> = library.get(b"gst_plugin_feature_get_plugin_name\0").ok()?;
        let name_of: Symbol<unsafe extern "C" fn(*mut c_void) -> *mut c_char> = library.get(b"gst_object_get_name\0").ok()?;
        let set_rank: Symbol<unsafe extern "C" fn(*mut c_void, c_uint)> = library.get(b"gst_plugin_feature_set_rank\0").ok()?;
        let free: Symbol<unsafe extern "C" fn(*mut c_void)> = library.get(b"gst_plugin_feature_list_free\0").ok()?;
        // GLib's, which GStreamer links, and so is found through it.
        let free_text: Symbol<unsafe extern "C" fn(*mut c_void)> = library.get(b"g_free\0").ok()?;
        if init(null_mut(), null_mut(), null_mut()) == 0 {
            return None;
        }
        let decoders = elements(DECODER, NONE);
        let mut names = Vec::new();
        let mut link = decoders.cast::<Link>();
        while !link.is_null() {
            let feature = (*link).data;
            let plugin = plugin_of(feature);
            if !plugin.is_null() && CStr::from_ptr(plugin) == c"nvcodec" {
                let name = name_of(feature);
                if !name.is_null() {
                    names.push(format!("{}:NONE", CStr::from_ptr(name).to_string_lossy()));
                    free_text(name.cast());
                }
                set_rank(feature, NONE as c_uint);
            }
            link = (*link).next;
        }
        free(decoders);
        std::mem::forget(library);
        (!names.is_empty()).then(|| names.join(","))
    }
}

/// Whether there's a way to decode YouTube's video, and its sound, or nothing if GStreamer can't be asked.
pub fn check() -> Option<(bool, bool)> {
    // SAFETY: GStreamer's own functions, by their C signatures, on lists and caps they made, each
    // freed once. The library stays loaded, as GStreamer can't be unloaded once it's started.
    unsafe {
        let library = Library::new("libgstreamer-1.0.so.0").ok()?;
        let init: Symbol<unsafe extern "C" fn(*mut c_int, *mut *mut *mut c_char, *mut *mut c_void) -> c_int> = library.get(b"gst_init_check\0").ok()?;
        let elements: Symbol<unsafe extern "C" fn(u64, c_int) -> *mut c_void> = library.get(b"gst_element_factory_list_get_elements\0").ok()?;
        let filter: Symbol<unsafe extern "C" fn(*mut c_void, *const c_void, c_int, c_int) -> *mut c_void> = library.get(b"gst_element_factory_list_filter\0").ok()?;
        let caps_from: Symbol<unsafe extern "C" fn(*const c_char) -> *mut c_void> = library.get(b"gst_caps_from_string\0").ok()?;
        let unref: Symbol<unsafe extern "C" fn(*mut c_void)> = library.get(b"gst_mini_object_unref\0").ok()?;
        let free: Symbol<unsafe extern "C" fn(*mut c_void)> = library.get(b"gst_plugin_feature_list_free\0").ok()?;
        let find: Symbol<unsafe extern "C" fn(*const c_char) -> *mut c_void> = library.get(b"gst_element_factory_find\0").ok()?;
        let unref_object: Symbol<unsafe extern "C" fn(*mut c_void)> = library.get(b"gst_object_unref\0").ok()?;
        if init(null_mut(), null_mut(), null_mut()) == 0 {
            return None;
        }
        let decoders = elements(DECODER, MARGINAL);
        let demuxers = elements(DEMUXER, MARGINAL);
        let takes = |list: *mut c_void, caps: &str| {
            let Ok(caps) = CString::new(caps) else { return false };
            let caps = caps_from(caps.as_ptr());
            if caps.is_null() {
                return false;
            }
            let found = filter(list, caps, SINK, 0);
            let any = !found.is_null();
            free(found);
            unref(caps);
            any
        };
        let (webm, mp4) = (takes(demuxers, "video/webm"), takes(demuxers, "video/quicktime"));
        let (vp9, av1, h264) = (takes(decoders, "video/x-vp9"), takes(decoders, "video/x-av1"), takes(decoders, "video/x-h264"));
        let (opus, aac) = (takes(decoders, "audio/x-opus"), takes(decoders, "audio/mpeg, mpegversion=(int)4"));
        let sink = find(c"autoaudiosink".as_ptr());
        let speakers = !sink.is_null();
        if speakers {
            unref_object(sink);
        }
        free(decoders);
        free(demuxers);
        std::mem::forget(library);
        eprintln!("zuna-watch: GStreamer has WebM {webm}, MP4 {mp4}, VP9 {vp9}, AV1 {av1}, H.264 {h264}, Opus {opus}, AAC {aac}, a sound sink {speakers}");
        Some(((webm && (vp9 || av1)) || (mp4 && (h264 || av1)), speakers && ((webm && opus) || (mp4 && aac))))
    }
}
