//! Backups (docs/BACKUPS_PLAN.md): how far one being made or opened is, an opened one's picture,
//! and removing one. What a backup is and how it's sealed is the core's; the dialog that makes
//! and opens them is `ui/settings/backup.rs`.

use super::*;

/// What a `backup_progress` event says.
#[derive(Clone, Debug, Default, serde::Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct BackupProgress {
    pub job: String,
    /// "catching_up", "messages", "files" or "reading".
    pub stage: String,
    pub done: f64,
    pub total: f64,
}

impl BackupProgress {
    /// How far along, from 0 to 1.
    pub fn fraction(&self) -> f32 {
        if self.total > 0. { (self.done / self.total).clamp(0., 1.) as f32 } else { 0. }
    }
}

impl AppState {
    /// An opened backup's server picture, from the data URL its entry carries: nothing is fetched for an archive.
    pub fn archive_icon(&mut self, entry: &ServerEntry, cx: &mut Context<Self>) -> Option<Arc<Image>> {
        let url = entry.archive.as_ref()?.icon.as_ref()?;
        let key = format!("archive-icon:{}", entry.id);
        match self.pictures.get(&key) {
            Some(Picture::Ready(image)) => return Some(image.clone()),
            Some(_) => return None,
            None => {}
        }
        let (head, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|error| error.to_string());
        self.store_picture(key.clone(), bytes.map(|bytes| (bytes, head.to_string())), cx);
        match self.pictures.get(&key) {
            Some(Picture::Ready(image)) => Some(image.clone()),
            _ => None,
        }
    }
}
