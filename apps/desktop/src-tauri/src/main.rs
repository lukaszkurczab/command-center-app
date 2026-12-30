//! Desktop host: window, runtime supervision and the relay between the UI and the runtime (ADR-013).
//! It never opens the database (ADR-014).

mod log;
mod notify;
mod secrets;
mod supervisor;

use log::LogFile;
use serde_json::{Value, json};
use std::{error::Error, path::PathBuf, sync::Arc, thread, time::Duration};
use supervisor::{CallError, CallResult, Config, HostState, Listener, Supervisor};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};

const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// Variables the runtime may see. Everything else, such as NODE_OPTIONS or API keys, stays here.
const RUNTIME_ENV: [&str; 8] = ["HOME", "USER", "LOGNAME", "PATH", "SHELL", "TMPDIR", "LANG", "LC_ALL"];

struct UiListener(AppHandle);

impl Listener for UiListener {
    fn state_changed(&self, state: &HostState) {
        let _ = self.0.emit("host-state", state);
    }
    fn notification(&self, message: &Value) {
        if message["method"] == "owner.notify" {
            let text = |key: &str| message["params"][key].as_str().unwrap_or_default();
            return notify::send(text("title"), text("body"));
        }
        if message["method"] == "host.secret" {
            let (app, params) = (self.0.clone(), message["params"].clone());
            // The Keychain may stop to ask the owner, and this thread is the one that reads the runtime.
            thread::spawn(move || {
                let value = params["name"].as_str().filter(|name| secrets::valid(name)).and_then(secrets::get);
                if let Some(supervisor) = app.try_state::<Supervisor>() {
                    let _ = supervisor.call("runtime.secret", json!({ "id": params["id"], "value": value }));
                }
            });
            return;
        }
        let _ = self.0.emit("runtime-notification", message);
    }
}

#[tauri::command]
async fn rpc(supervisor: State<'_, Supervisor>, method: String, params: Value) -> CallResult {
    // Process control belongs to the host, and test hooks never to the UI.
    if (method.starts_with("runtime.") && method != "runtime.status") || method.starts_with("test.") {
        return Err(CallError::new("VALIDATION", "Method is not available to the UI"));
    }
    let answer = supervisor.call(&method, params)?;
    match tokio::time::timeout(CALL_TIMEOUT, answer).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(CallError::unavailable()),
        Err(_) => Err(CallError::new("TIMEOUT", "The runtime did not answer in time")),
    }
}

/// The password goes from the window straight into the Keychain: it never passes through `rpc`, the runtime's input or a log.
#[tauri::command]
fn secret_set(name: String, value: String) -> Result<(), CallError> {
    if !secrets::valid(&name) || value.is_empty() || value.len() > 8000 {
        return Err(CallError::new("VALIDATION", "Not a secret this app keeps"));
    }
    secrets::set(&name, &value).map_err(|_| CallError { code: "VALIDATION".into(), message: "The Keychain refused the secret".into(), details: Some(json!({ "reason": "mail_keychain" })) })
}

#[tauri::command]
fn secret_clear(name: String) {
    if secrets::valid(&name) {
        secrets::clear(&name);
    }
}

#[tauri::command]
fn host_state(supervisor: State<'_, Supervisor>) -> HostState {
    supervisor.state()
}

#[tauri::command]
fn restart_runtime(supervisor: State<'_, Supervisor>) {
    supervisor.restart();
}

fn start_supervisor(app: &AppHandle) -> Result<Supervisor, Box<dyn Error>> {
    let (data, logs) = match std::env::var_os("COMMAND_CENTER_DATA_DIR") {
        Some(directory) => (PathBuf::from(&directory), PathBuf::from(directory).join("logs")),
        None => (app.path().app_data_dir()?, app.path().app_log_dir()?),
    };
    let program = std::env::current_exe()?.with_file_name("cc-runtime");
    let env = std::env::vars()
        .filter(|(name, _)| RUNTIME_ENV.contains(&name.as_str()) || name.starts_with("COMMAND_CENTER_"))
        .collect();
    let args = vec!["--data-dir".into(), data.to_str().ok_or("data directory is not valid UTF-8")?.into()];
    let log = Arc::new(LogFile::new(logs.join("host.log")));
    log.event("info", "host started", json!({ "version": env!("CARGO_PKG_VERSION") }));
    let runtime_log = LogFile::new(logs.join("runtime.log"));
    Ok(Supervisor::start(Config::new(program, args, env), log, runtime_log, Box::new(UiListener(app.clone()))))
}

/// `kill` and logout scripts send SIGTERM, whose default action would skip the orderly shutdown.
fn exit_on_signals(app: AppHandle) -> Result<(), Box<dyn Error>> {
    let mut signals = signal_hook::iterator::Signals::new([signal_hook::consts::SIGTERM, signal_hook::consts::SIGINT])?;
    thread::spawn(move || {
        if signals.forever().next().is_some() {
            app.exit(0);
        }
    });
    Ok(())
}

/// One shortcut for the whole system: bring the window up with the inbox field. Nothing else is listened for.
fn quick_add() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    let shortcut = Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyJ);
    tauri_plugin_global_shortcut::Builder::new()
        .with_shortcuts([shortcut])
        .expect("a fixed shortcut parses")
        .with_handler(|app, _, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            let _ = app.emit("quick-add", ());
        })
        .build()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(quick_add())
        .invoke_handler(tauri::generate_handler![rpc, host_state, restart_runtime, secret_set, secret_clear])
        .setup(|app| {
            let supervisor = start_supervisor(app.handle())?;
            app.manage(supervisor);
            notify::ask_permission();
            exit_on_signals(app.handle().clone())
        })
        .build(tauri::generate_context!())
        .expect("cannot start the Tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<Supervisor>().stop();
            }
        });
}
