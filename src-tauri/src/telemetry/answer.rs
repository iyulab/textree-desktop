//! What the person said about diagnostics, kept for this device in `~/.textree/diagnostics.json`.
//!
//! Only a recorded yes lets anything be sent. No answer yet, a file that cannot be read and a
//! place that does not respond all read as "not answered": nothing is sent and the notice asks again.

use serde::{Deserialize, Serialize};
use std::io;
use std::path::{Path, PathBuf};
use tauri_kit_state::Settings;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Contents {
    /// Absent until the person has answered the notice or used the switch in Settings.
    #[serde(skip_serializing_if = "Option::is_none")]
    send: Option<bool>,
}

/// The file, under the place this device's settings are kept.
pub fn file_under(home: &Path) -> PathBuf {
    home.join(".textree").join("diagnostics.json")
}

pub fn read(file: &Path) -> Option<bool> {
    Settings::<Contents>::load(file)
        .ok()
        .and_then(|s| s.value().send)
}

pub fn write(file: &Path, send: bool) -> io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut settings = Settings::<Contents>::load(file)?;
    settings.value_mut().send = Some(send);
    settings.save()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_kept_and_only_a_yes_reads_as_one() {
        let home = tempfile::tempdir().unwrap();
        let file = file_under(home.path());
        assert_eq!(read(&file), None, "not answered yet");
        write(&file, false).unwrap();
        assert_eq!(read(&file), Some(false));
        write(&file, true).unwrap();
        assert_eq!(read(&file), Some(true));
    }

    #[test]
    fn a_file_that_cannot_be_read_is_no_answer() {
        let home = tempfile::tempdir().unwrap();
        let file = file_under(home.path());
        write(&file, false).unwrap();
        for damaged in ["{\"send\": fal", "{\"send\": \"no\"}", ""] {
            std::fs::write(&file, damaged).unwrap();
            assert_eq!(read(&file), None, "{damaged:?}");
        }
    }
}
