//! macOS's part of updating (docs/RELEASES.md): unpacking an update's zip, checking the bundle
//! in it is signed as this app is, and putting it in this one's place. What an update is
//! trusted by, and when one is looked for, is in `platform/updates.rs`, the same for every system.
//!
//! The code signature is a second lock, behind the manifest's signature. A release is signed
//! with the Developer ID, and an update has to satisfy this app's own designated requirement:
//! the same bundle identifier, signed by the same team, through Apple's certificates. A copy
//! signed ad hoc, whose requirement is its own hash and which no other build could meet, doesn't
//! update itself.
//!
//! The new bundle takes the old one's place as the app quits, swapped with it in one step
//! (`renamex_np` with `RENAME_SWAP`), so there's never a moment with no app or half of one. The
//! running program carries on from the files it has open. With a relaunch, a shell waits for it
//! to be gone and opens the new one.

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use core_foundation::base::TCFType;
use core_foundation::url::CFURL;
use security_framework::os::macos::code_signing::{Flags, SecCode, SecRequirement, SecStaticCode};
/// An `OSStatus`, as Security answers.
type OSStatus = i32;
use security_framework_sys::code_signing::{SecRequirementRef, SecStaticCodeRef};

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    fn SecCodeCopyDesignatedRequirement(code: SecStaticCodeRef, flags: u32, requirement: *mut SecRequirementRef) -> OSStatus;
}

/// Whether this copy is a bundle in Applications, the person's or the computer's, rather
/// than a build started where it was made.
pub fn installed(exe: &Path) -> bool {
    let applications = [Some(PathBuf::from("/Applications")), dirs::home_dir().map(|home| home.join("Applications"))];
    bundle_of(exe).is_some() && applications.iter().flatten().any(|folder| exe.starts_with(folder))
}

/// The bundle a program is in, from `Zuna.app/Contents/MacOS/zuna`.
fn bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    if !macos.ends_with("Contents/MacOS") {
        return None;
    }
    let bundle = macos.parent()?.parent()?;
    (bundle.extension()? == "app").then(|| bundle.to_path_buf())
}

/// This app's bundle.
fn own_bundle() -> Option<PathBuf> {
    bundle_of(&std::env::current_exe().ok()?)
}

/// Whether this copy is signed through Apple's certificates, by a team, so that a release can
/// be held to its requirement. One signed ad hoc can't be.
pub fn can_update() -> bool {
    let Ok(team) = SecRequirement::from_str("anchor apple generic") else { return false };
    own_bundle().is_some() && SecCode::for_self(Flags::NONE).is_ok_and(|code| code.check_validity(Flags::NONE, &team).is_ok())
}

/// What an update has to be signed as: this app's designated requirement.
pub struct Signer {
    requirement: SecRequirement,
}

/// This app's designated requirement, read from its bundle's signature.
pub fn own_signer() -> Option<Signer> {
    let url = CFURL::from_path(own_bundle()?, true)?;
    let code = SecStaticCode::from_path(&url, Flags::NONE).ok()?;
    let mut requirement: SecRequirementRef = std::ptr::null_mut();
    let status = unsafe { SecCodeCopyDesignatedRequirement(code.as_concrete_TypeRef(), 0, &mut requirement) };
    (status == 0 && !requirement.is_null()).then(|| Signer { requirement: unsafe { SecRequirement::wrap_under_create_rule(requirement) } })
}

/// Whether a bundle's signature holds, all of it and what's nested in it, with no link that
/// leads out of it, and satisfies this app's requirement.
fn signed_as(bundle: &Path, signer: &Signer) -> bool {
    let Some(url) = CFURL::from_path(bundle, true) else { return false };
    let Ok(code) = SecStaticCode::from_path(&url, Flags::NONE) else { return false };
    let flags = Flags::STRICT_VALIDATE | Flags::CHECK_NESTED_CODE | Flags::CHECK_ALL_ARCHITECTURES | Flags::RESTRICT_SYMLINKS;
    match code.check_validity(flags, &signer.requirement) {
        Ok(()) => true,
        Err(error) => {
            log::warn!("{} isn't signed as this app is: {error}", bundle.display());
            false
        }
    }
}

/// The one bundle a zip of the release unpacks to.
fn bundle_in(folder: &Path) -> Option<PathBuf> {
    let entries: Vec<_> = std::fs::read_dir(folder).ok()?.flatten().filter(|entry| entry.file_name() != ".DS_Store").collect();
    match entries.as_slice() {
        [entry] if entry.file_type().is_ok_and(|kind| kind.is_dir()) && entry.path().extension().is_some_and(|extension| extension == "app") => Some(entry.path()),
        _ => None,
    }
}

/// The bundle unpacked from the zip downloaded, as what's installed, if it's signed as this
/// app is. It's unpacked beside the zip, by its name, and kept while it still checks out.
pub fn checked(zip: &Path, signer: Option<&Signer>) -> Result<PathBuf, String> {
    let file = zip.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let Some(signer) = signer else { return Err(tr!("update.problem.notSignedAsApp", file = file)) };
    let folder = zip.with_file_name(format!("{file}.unpacked"));
    if let Some(bundle) = bundle_in(&folder) {
        if signed_as(&bundle, signer) {
            return Ok(bundle);
        }
    }
    std::fs::remove_dir_all(&folder).ok();
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    // ditto keeps what a bundle's signature covers: links, modes and extended attributes.
    let unpacked = std::process::Command::new("/usr/bin/ditto").arg("-x").arg("-k").arg(zip).arg(&folder).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
    let bundle = unpacked.ok().filter(|status| status.success()).and_then(|_| bundle_in(&folder));
    let Some(bundle) = bundle else {
        std::fs::remove_dir_all(&folder).ok();
        return Err(tr!("update.problem.unpack", file = file));
    };
    if !signed_as(&bundle, signer) {
        std::fs::remove_dir_all(&folder).ok();
        return Err(tr!("update.problem.notSignedAsApp", file = file));
    }
    Ok(bundle)
}

/// Whether the bundle that's ready still checks out, right before it takes this one's place.
pub fn still_good(bundle: &Path, _update: &crate::platform::updates::Update) -> bool {
    own_signer().is_some_and(|signer| signed_as(bundle, &signer))
}

/// Swaps two paths on one volume in one step.
fn swap(a: &Path, b: &Path) -> std::io::Result<()> {
    let (a, b) = (CString::new(a.as_os_str().as_bytes())?, CString::new(b.as_os_str().as_bytes())?);
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}

/// Puts the new bundle in this one's place, the old one where the new one was, and with
/// `relaunch` has the new one started once this app has quit. The app quits next.
pub fn run_installer(bundle: &Path, relaunch: bool) -> bool {
    let Some(target) = own_bundle() else { return false };
    let swapped = match swap(bundle, &target) {
        Ok(()) => Ok(()),
        // The app's data is on another volume than the app: the new bundle is copied beside
        // the old one first, and swapped from there.
        Err(error) if error.raw_os_error() == Some(libc::EXDEV) => {
            let near = target.with_file_name(format!(".{}.update", target.file_name().unwrap_or_default().to_string_lossy()));
            std::fs::remove_dir_all(&near).ok();
            let copied = std::process::Command::new("/usr/bin/ditto").arg(bundle).arg(&near).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
            let swapped = match copied {
                Ok(status) if status.success() => swap(&near, &target),
                Ok(status) => Err(std::io::Error::other(format!("ditto: {status}"))),
                Err(error) => Err(error),
            };
            std::fs::remove_dir_all(&near).ok();
            swapped
        }
        Err(error) => Err(error),
    };
    if let Err(error) = swapped {
        log::warn!("the update couldn't take {}'s place: {error}", target.display());
        return false;
    }
    log::info!("the update is in {}'s place", target.display());
    if relaunch {
        start_when_gone(&target);
    }
    true
}

/// Starts the bundle once this process has quit, from a shell of its own that outlives it.
fn start_when_gone(bundle: &Path) {
    use std::os::unix::process::CommandExt;
    // Through Launch Services, as the person would open it. The update check's copy is started
    // as it was, with the environment it was given.
    let open = if cfg!(feature = "update-check") { r#"exec "$2/Contents/MacOS/zuna""# } else { r#"exec /usr/bin/open "$2""# };
    let script = format!(r#"while /bin/kill -0 "$1" 2>/dev/null; do /bin/sleep 0.2; done; {open}"#);
    let started = std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("zuna-relaunch")
        .arg(std::process::id().to_string())
        .arg(bundle)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .process_group(0)
        .spawn();
    if let Err(error) = started {
        log::warn!("couldn't arrange for the app to start again: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bundle_is_found_from_its_program() {
        assert_eq!(bundle_of(Path::new("/Applications/Zuna.app/Contents/MacOS/zuna")), Some(PathBuf::from("/Applications/Zuna.app")));
        assert_eq!(bundle_of(Path::new("/Users/someone/build/zuna")), None);
        assert_eq!(bundle_of(Path::new("/Applications/Zuna/Contents/MacOS/zuna")), None);
        assert!(installed(Path::new("/Applications/Zuna.app/Contents/MacOS/zuna")));
        assert!(!installed(Path::new("/tmp/Zuna.app/Contents/MacOS/zuna")));
    }

    #[test]
    fn two_folders_swap_in_one_step() {
        let work = std::env::temp_dir().join(format!("zuna-swap-test-{}", std::process::id()));
        let (a, b) = (work.join("a.app"), work.join("b.app"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("which"), "a").unwrap();
        std::fs::write(b.join("which"), "b").unwrap();
        swap(&a, &b).unwrap();
        assert_eq!(std::fs::read_to_string(a.join("which")).unwrap(), "b");
        assert_eq!(std::fs::read_to_string(b.join("which")).unwrap(), "a");
        std::fs::remove_dir_all(&work).unwrap();
    }

    /// A zip that holds anything but one bundle isn't taken.
    #[test]
    fn only_one_bundle_is_unpacked() {
        let work = std::env::temp_dir().join(format!("zuna-unpacked-test-{}", std::process::id()));
        std::fs::create_dir_all(work.join("Zuna.app")).unwrap();
        assert_eq!(bundle_in(&work), Some(work.join("Zuna.app")));
        std::fs::create_dir_all(work.join("Other.app")).unwrap();
        assert_eq!(bundle_in(&work), None);
        std::fs::remove_dir_all(work.join("Other.app")).unwrap();
        std::fs::write(work.join("note"), "").unwrap();
        assert_eq!(bundle_in(&work), None);
        std::fs::remove_dir_all(&work).unwrap();
    }
}
