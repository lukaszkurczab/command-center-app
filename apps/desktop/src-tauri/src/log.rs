//! Append-only JSON-lines log files with simple size-based rotation.

use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_BYTES: u64 = 5 * 1024 * 1024;
const OLD_FILES: u32 = 2;

pub struct LogFile {
    path: PathBuf,
    open: Mutex<Option<(File, u64)>>,
}

impl LogFile {
    pub fn new(path: PathBuf) -> Self {
        Self { path, open: Mutex::new(None) }
    }

    /// Logging must never break the app, so a full disk or missing permission is ignored.
    pub fn line(&self, text: &str) {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        let _ = self.write(&mut open, text);
    }

    pub fn event(&self, level: &str, msg: &str, mut fields: Value) {
        let ts = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        if let Some(map) = fields.as_object_mut() {
            map.insert("ts".into(), json!(ts));
            map.insert("level".into(), json!(level));
            map.insert("msg".into(), json!(msg));
            map.insert("component".into(), json!("host"));
            map.insert("pid".into(), json!(std::process::id()));
        }
        self.line(&fields.to_string());
    }

    fn write(&self, open: &mut Option<(File, u64)>, text: &str) -> io::Result<()> {
        if open.as_ref().is_some_and(|(_, size)| *size >= MAX_BYTES) {
            *open = None;
            self.rotate()?;
        }
        if open.is_none() {
            if let Some(directory) = self.path.parent() {
                fs::create_dir_all(directory)?;
            }
            let file = OpenOptions::new().create(true).append(true).mode(0o600).open(&self.path)?;
            let size = file.metadata()?.len();
            *open = Some((file, size));
        }
        if let Some((file, size)) = open {
            file.write_all(format!("{text}\n").as_bytes())?;
            *size += text.len() as u64 + 1;
        }
        Ok(())
    }

    fn rotate(&self) -> io::Result<()> {
        for n in (1..OLD_FILES).rev() {
            let _ = fs::rename(numbered(&self.path, n), numbered(&self.path, n + 1));
        }
        fs::rename(&self.path, numbered(&self.path, 1))
    }
}

fn numbered(path: &Path, n: u32) -> PathBuf {
    path.with_extension(format!("{n}.log"))
}
