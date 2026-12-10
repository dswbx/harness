//! Audio retention (ADR 0044): `audio.wav` of a Voice Bundle is deleted `keep_audio_days` after
//! its recording started. This is a deliberate exception to "never delete stored data": audio is
//! large and personal. Only the audio goes; the JSON files and `timeline.md` stay, and
//! `recording.json` notes when (`audio.pruned_at_ms`). The host runs it at start and every 24 h.

use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use harness_voice::bundle as files;

use super::bundle::{DIR, now_ms};

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

/// Deletes the audio of every recording in `<data dir>/sessions/*/voice/*` that started more than
/// `keep_days` days before `now_ms`. Recordings in `skip` (running) are left alone. A bundle
/// without a start time uses the time `audio.wav` was last written. Returns how many it pruned.
pub fn prune(data_dir: &Path, keep_days: u32, now_ms: u64, skip: &HashSet<String>) -> usize {
    let cutoff = now_ms.saturating_sub(u64::from(keep_days) * DAY_MS);
    let mut pruned = 0;
    let sessions = std::fs::read_dir(data_dir.join("sessions")).into_iter().flatten().flatten();
    for session in sessions {
        let recordings = std::fs::read_dir(session.path().join(DIR)).into_iter().flatten().flatten();
        for rec in recordings {
            let dir = rec.path();
            let id = rec.file_name().to_string_lossy().into_owned();
            if skip.contains(&id) {
                continue;
            }
            let audio = files::audio_path(&dir);
            let Ok(audio_meta) = std::fs::metadata(&audio) else { continue };
            let Ok(mut meta) = files::read_meta(&dir) else { continue };
            let written = audio_meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64);
            let Some(started) = meta.started_at_ms.or(written) else { continue };
            if started >= cutoff {
                continue;
            }
            if let Err(e) = std::fs::remove_file(&audio) {
                tracing::warn!(recording = id, "pruning audio.wav: {e}");
                continue;
            }
            meta.audio.pruned_at_ms = Some(now_ms);
            if let Err(e) = files::write_meta(&dir, &meta) {
                tracing::warn!(recording = id, "noting the pruned audio in recording.json: {e}");
            }
            pruned += 1;
        }
    }
    pruned
}

/// `prune` with the current time.
pub fn prune_now(data_dir: &Path, keep_days: u32, skip: &HashSet<String>) -> usize {
    prune(data_dir, keep_days, now_ms(), skip)
}

/// How often the host prunes.
pub const EVERY: Duration = Duration::from_secs(24 * 60 * 60);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::bundle::now_ms;
    use harness_voice::bundle::{Bundle, RecordingMeta};

    fn bundle(data: &Path, session: &str, id: &str, started: Option<u64>) -> std::path::PathBuf {
        let dir = data.join("sessions").join(session).join(DIR).join(id);
        let b = Bundle {
            meta: RecordingMeta { id: id.into(), started_at_ms: started, ..Default::default() },
            audio: Some(vec![0.0; 160]),
            timeline: Some("[00:00.0] \"made up\"".into()),
            ..Default::default()
        };
        files::write(&dir, &b).unwrap();
        dir
    }

    #[test]
    fn prunes_only_old_audio_and_notes_it() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let now = 100 * DAY_MS;
        let old = bundle(data, "s1", "rec_old", Some(now - 31 * DAY_MS));
        let fresh = bundle(data, "s1", "rec_new", Some(now - 29 * DAY_MS));
        let running = bundle(data, "s2", "rec_run", Some(now - 40 * DAY_MS));
        // No start time: the file's time (now, real clock) decides; far in the past it stays.
        let untimed = bundle(data, "s2", "rec_untimed", None);
        std::fs::create_dir_all(data.join("sessions/s3")).unwrap();

        let skip = HashSet::from(["rec_run".to_owned()]);
        assert_eq!(prune(data, 30, now, &skip), 1);
        assert!(!files::audio_path(&old).exists());
        let m = files::read_meta(&old).unwrap();
        assert_eq!(m.audio.pruned_at_ms, Some(now));
        assert!(files::read_timeline(&old).unwrap().is_some(), "the rest stays");
        for keep in [&fresh, &running, &untimed] {
            assert!(files::audio_path(keep).exists(), "{}", keep.display());
        }
        // Already pruned: nothing more to do.
        assert_eq!(prune(data, 30, now, &skip), 0);
        // A read of the bundle still works without audio.
        assert_eq!(files::read(&old).unwrap().audio, None);
        // Zero days, a second later: everything, except the running one.
        assert_eq!(prune(data, 0, now_ms() + 1000, &skip), 2);
        assert!(files::audio_path(&running).exists());
    }
}
