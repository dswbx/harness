//! App log files: `<data dir>/logs/harness-YYYY-MM-DD.log`, one file per day (UTC date), the
//! newest 7 kept. The app writes the same lines to stderr and to the file of today.
//!
//! Example: an error at 10:15 UTC on 10 Dec 2026 goes to `logs/harness-2026-12-10.log`. At the
//! start, and when the day changes, files older than the newest 7 are deleted.
//!
//! The logs hold ids, counts, times and errors. They never hold transcript text or audio.

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use parking_lot::Mutex;

/// How many daily files stay.
pub const KEEP: usize = 7;
const PREFIX: &str = "harness-";
const SUFFIX: &str = ".log";

/// The log folder of a data dir.
pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("logs")
}

/// The file name for a day (`YYYY-MM-DD`).
pub fn file_name(day: &str) -> String {
    format!("{PREFIX}{day}{SUFFIX}")
}

/// `YYYY-MM-DD` (UTC) of a Unix time in ms.
pub fn utc_day(unix_ms: i64) -> String {
    let (y, m, d) = civil(unix_ms.div_euclid(86_400_000));
    format!("{y:04}-{m:02}-{d:02}")
}

/// `YYYY-MM-DD HH:MM:SS` (UTC) of a Unix time in ms.
pub fn utc_time(unix_ms: i64) -> String {
    let secs = unix_ms.div_euclid(1000).rem_euclid(86_400);
    format!("{} {:02}:{:02}:{:02}", utc_day(unix_ms), secs / 3600, secs / 60 % 60, secs % 60)
}

/// Year, month, day of a day count since 1970-01-01 (Howard Hinnant's `civil_from_days`).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// Deletes all but the newest `keep` log files in `dir`. Other files stay.
pub fn prune(dir: &Path, keep: usize) {
    let mut days: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let day = name.strip_prefix(PREFIX)?.strip_suffix(SUFFIX)?;
            (day.len() == 10 && day.bytes().all(|b| b.is_ascii_digit() || b == b'-')).then(|| day.to_owned())
        })
        .collect();
    // `YYYY-MM-DD` sorts by date.
    days.sort_unstable_by(|a, b| b.cmp(a));
    for day in days.iter().skip(keep) {
        let _ = std::fs::remove_file(dir.join(file_name(day)));
    }
}

/// The writer of the file layer: appends to the file of today and opens the next one when the
/// day changes. `&DailyLog` is the writer, so an `Arc<DailyLog>` works as tracing's `MakeWriter`.
pub struct DailyLog {
    dir: PathBuf,
    keep: usize,
    /// The day of the open file, and the file.
    current: Mutex<Option<(String, File)>>,
}

impl DailyLog {
    /// Makes the folder and prunes old files.
    pub fn open(dir: PathBuf, keep: usize) -> io::Result<Self> {
        std::fs::create_dir_all(&dir)?;
        prune(&dir, keep);
        Ok(Self { dir, keep, current: Mutex::new(None) })
    }

    fn write_at(&self, unix_ms: i64, buf: &[u8]) -> io::Result<usize> {
        let day = utc_day(unix_ms);
        let mut current = self.current.lock();
        if current.as_ref().is_none_or(|(d, _)| *d != day) {
            let file = OpenOptions::new().create(true).append(true).open(self.dir.join(file_name(&day)))?;
            *current = Some((day, file));
            prune(&self.dir, self.keep);
        }
        let Some((_, file)) = current.as_mut() else { return Ok(buf.len()) };
        file.write_all(buf)?;
        Ok(buf.len())
    }
}

impl Write for &DailyLog {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.write_at(now_ms(), buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        match self.current.lock().as_mut() {
            Some((_, f)) => f.flush(),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 86_400_000;

    #[test]
    fn dates() {
        assert_eq!(utc_day(0), "1970-01-01");
        // 2026-12-10T10:15:30Z
        let t = 1_796_897_730_000;
        assert_eq!(utc_day(t), "2026-12-10");
        assert_eq!(utc_time(t), "2026-12-10 10:15:30");
        assert_eq!(utc_day(951_782_400_000), "2000-02-29");
        assert_eq!(utc_day(-1), "1969-12-31");
    }

    #[test]
    fn writes_daily_files_and_keeps_the_newest() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path().join("logs");
        std::fs::create_dir_all(&dir).expect("dir");
        // Nine old days and a file that is not a log.
        for d in 1..=9 {
            std::fs::write(dir.join(file_name(&format!("2026-11-{d:02}"))), "old\n").expect("write");
        }
        std::fs::write(dir.join("notes.txt"), "keep").expect("write");
        let log = DailyLog::open(dir.clone(), KEEP).expect("open");
        let mut names: Vec<String> = std::fs::read_dir(&dir).expect("read").flatten().map(|e| e.file_name().into_string().expect("utf-8")).collect();
        names.sort();
        assert_eq!(names.len(), KEEP + 1, "{names:?}");
        assert_eq!(names[0], "harness-2026-11-03.log");
        assert!(names.contains(&"notes.txt".to_owned()));

        let t = 1_796_897_730_000;
        log.write_at(t, b"one\n").expect("write");
        log.write_at(t + 1, b"two\n").expect("write");
        log.write_at(t + DAY, b"three\n").expect("write");
        assert_eq!(std::fs::read_to_string(dir.join("harness-2026-12-10.log")).expect("read"), "one\ntwo\n");
        assert_eq!(std::fs::read_to_string(dir.join("harness-2026-12-11.log")).expect("read"), "three\n");
        // Still 7 log files: the two oldest went.
        let logs = std::fs::read_dir(&dir).expect("read").flatten().filter(|e| e.file_name().to_string_lossy().ends_with(SUFFIX)).count();
        assert_eq!(logs, KEEP);
        assert!(!dir.join("harness-2026-11-04.log").exists());
    }
}
