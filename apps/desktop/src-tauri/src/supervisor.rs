//! Owns the runtime process: starts it, relays JSON-RPC, checks its heartbeat, restarts it and makes
//! sure that nothing it started survives. Knows nothing about Tauri or about the meaning of the calls.

use crate::log::LogFile;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    io::{BufRead, BufReader, Write},
    os::unix::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
        mpsc::{Receiver, RecvTimeoutError, Sender, channel},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

pub struct Config {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// The complete environment; nothing is inherited from the host.
    pub env: Vec<(String, String)>,
    pub heartbeat: Duration,
    /// How long a ping may stay unanswered before the runtime counts as hung.
    pub heartbeat_timeout: Duration,
    pub startup_timeout: Duration,
    pub max_restarts: usize,
    pub restart_window: Duration,
    /// Delay before the first restart; doubles with every further one.
    pub backoff: Duration,
    pub shutdown_grace: Duration,
    pub term_grace: Duration,
}

impl Config {
    pub fn new(program: PathBuf, args: Vec<String>, env: Vec<(String, String)>) -> Self {
        Self {
            program,
            args,
            env,
            heartbeat: Duration::from_secs(5),
            heartbeat_timeout: Duration::from_secs(15),
            startup_timeout: Duration::from_secs(60),
            max_restarts: 3,
            restart_window: Duration::from_secs(300),
            backoff: Duration::from_millis(250),
            shutdown_grace: Duration::from_secs(5),
            term_grace: Duration::from_secs(1),
        }
    }
}

/// Mirrors `hostStateSchema` in packages/contracts.
#[derive(Clone, Debug, Serialize)]
pub struct HostState {
    pub state: &'static str,
    pub pid: Option<u32>,
    pub restarts: usize,
    pub code: Option<String>,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CallError {
    pub code: String,
    pub message: String,
    pub details: Option<Value>,
}

impl CallError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.into(), message: message.into(), details: None }
    }
    pub fn unavailable() -> Self {
        Self::new("RUNTIME_UNAVAILABLE", "The runtime is not running")
    }
    fn from_rpc(error: &Value) -> Self {
        Self {
            code: error["data"]["code"].as_str().unwrap_or("INTERNAL").into(),
            message: error["message"].as_str().unwrap_or_default().into(),
            details: error["data"].get("details").cloned(),
        }
    }
}

pub type CallResult = Result<Value, CallError>;

pub trait Listener: Send + Sync + 'static {
    fn state_changed(&self, state: &HostState);
    fn notification(&self, message: &Value);
}

enum Event {
    Message(Value),
    StdoutClosed,
    Exited(String),
    Stop,
    Restart,
}

enum Outcome {
    Stopped,
    Exited(String),
    /// The runtime said that a restart would not help.
    Fatal {
        code: String,
        message: String,
    },
}

struct Shared {
    config: Config,
    log: Arc<LogFile>,
    runtime_log: LogFile,
    listener: Box<dyn Listener>,
    state: Mutex<HostState>,
    /// Lines for the writer thread. Callers never write to the pipe themselves, because a hung
    /// runtime stops reading and would block them, including the supervisor that has to kill it.
    outgoing: Mutex<Option<Sender<String>>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<CallResult>>>,
    next_id: AtomicU64,
}

pub struct Supervisor {
    shared: Arc<Shared>,
    events: Sender<(u64, Event)>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

/// Generation of events that do not come from a particular runtime process.
const CONTROL: u64 = 0;

impl Supervisor {
    pub fn start(config: Config, log: Arc<LogFile>, runtime_log: LogFile, listener: Box<dyn Listener>) -> Self {
        let shared = Arc::new(Shared {
            config,
            log,
            runtime_log,
            listener,
            state: Mutex::new(HostState { state: "starting", pid: None, restarts: 0, code: None, message: None }),
            outgoing: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        });
        let (events, receiver) = channel();
        let thread = thread::spawn({
            let (shared, events) = (shared.clone(), events.clone());
            move || shared.supervise(&events, &receiver)
        });
        Self { shared, events, thread: Mutex::new(Some(thread)) }
    }

    pub fn state(&self) -> HostState {
        lock(&self.shared.state).clone()
    }

    /// The receiver fails when the runtime dies before it answers.
    pub fn call(&self, method: &str, params: Value) -> Result<oneshot::Receiver<CallResult>, CallError> {
        let (sender, receiver) = oneshot::channel();
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        lock(&self.shared.pending).insert(id, sender);
        if self.shared.send(id, method, params) {
            Ok(receiver)
        } else {
            lock(&self.shared.pending).remove(&id);
            Err(CallError::unavailable())
        }
    }

    /// Leaves the failure state on the owner's request, with a fresh restart budget.
    pub fn restart(&self) {
        let _ = self.events.send((CONTROL, Event::Restart));
    }

    /// Blocks until the runtime and everything it started are gone.
    pub fn stop(&self) {
        let _ = self.events.send((CONTROL, Event::Stop));
        if let Some(thread) = lock(&self.thread).take() {
            let _ = thread.join();
        }
    }
}

impl Shared {
    fn supervise(self: &Arc<Self>, sender: &Sender<(u64, Event)>, events: &Receiver<(u64, Event)>) {
        let mut policy = RestartPolicy::new(&self.config);
        for generation in 1.. {
            self.set_state("starting", None, policy.recent(), None, None);
            match self.run_once(generation, sender, events) {
                Outcome::Stopped => break,
                Outcome::Fatal { code, message } => {
                    self.set_state("failed", None, policy.recent(), Some(code), Some(message));
                    if !wait_for_owner(events) {
                        break;
                    }
                    policy.reset();
                }
                Outcome::Exited(reason) => match policy.next_delay(Instant::now()) {
                    Some(delay) => {
                        self.set_state("restarting", None, policy.recent(), None, Some(reason));
                        if stop_requested_within(events, delay) {
                            break;
                        }
                    }
                    None => {
                        self.set_state("failed", None, policy.recent(), Some("RESTART_LIMIT".into()), Some(reason));
                        if !wait_for_owner(events) {
                            break;
                        }
                        policy.reset();
                    }
                },
            }
        }
        self.set_state("stopped", None, 0, None, None);
    }

    fn run_once(
        self: &Arc<Self>,
        generation: u64,
        sender: &Sender<(u64, Event)>,
        events: &Receiver<(u64, Event)>,
    ) -> Outcome {
        let spawned = Command::new(&self.config.program)
            .args(&self.config.args)
            .env_clear()
            .envs(self.config.env.iter().map(|(k, v)| (k, v)))
            .env("COMMAND_CENTER_HOST_PID", std::process::id().to_string())
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        let mut child = match spawned {
            Ok(child) => child,
            Err(error) => return Outcome::Exited(format!("cannot start the runtime: {error}")),
        };
        let pid = child.id();
        self.log.event("info", "runtime started", json!({ "runtimePid": pid }));

        let (Some(mut stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            unreachable!("all three streams are piped");
        };
        let (outgoing, lines) = channel::<String>();
        *lock(&self.outgoing) = Some(outgoing);

        // The threads are detached: a stray process holding a pipe open must not block the supervisor.
        // The writer ends when `outgoing` is dropped below or when the pipe breaks with the runtime's death.
        thread::spawn(move || {
            for line in lines {
                if stdin.write_all(line.as_bytes()).is_err() {
                    break;
                }
            }
        });
        let shared = self.clone();
        thread::spawn(move || {
            for line in BufReader::new(stderr).split(b'\n').map_while(Result::ok) {
                shared.runtime_log.line(&String::from_utf8_lossy(&line));
            }
        });
        let messages = sender.clone();
        thread::spawn(move || {
            for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
                if let Ok(message) = serde_json::from_slice(&line) {
                    let _ = messages.send((generation, Event::Message(message)));
                }
            }
            let _ = messages.send((generation, Event::StdoutClosed));
        });
        let exits = sender.clone();
        thread::spawn(move || {
            let status = child.wait().map_or_else(|e| e.to_string(), |s| s.to_string());
            let _ = exits.send((generation, Event::Exited(status)));
        });

        let outcome = Run::new(self, generation, pid).drive(events);
        *lock(&self.outgoing) = None;
        lock(&self.pending).clear(); // callers get RUNTIME_UNAVAILABLE instead of waiting
        outcome
    }

    fn send(&self, id: u64, method: &str, params: Value) -> bool {
        let line = format!("{}\n", json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        lock(&self.outgoing).as_ref().is_some_and(|outgoing| outgoing.send(line).is_ok())
    }

    fn set_state(
        &self,
        state: &'static str,
        pid: Option<u32>,
        restarts: usize,
        code: Option<String>,
        message: Option<String>,
    ) {
        let next = HostState { state, pid, restarts, code, message };
        self.log.event(if state == "failed" { "error" } else { "info" }, "host state", json!({ "state": next }));
        *lock(&self.state) = next.clone();
        self.listener.state_changed(&next);
    }
}

/// One runtime process from start to exit.
struct Run<'a> {
    shared: &'a Shared,
    generation: u64,
    pid: u32,
    /// Process groups of the runtime's children, as announced by the runtime.
    child_groups: HashSet<i32>,
    ready: bool,
    started: Instant,
    fatal: Option<(String, String)>,
    last_ping: Instant,
    unanswered_ping: Option<(u64, Instant)>,
    /// Set once the process must end: when to escalate, and whether SIGTERM was already sent.
    stopping: Option<(Instant, bool)>,
    stop_requested: bool,
    stdout_closed: bool,
}

impl<'a> Run<'a> {
    fn new(shared: &'a Shared, generation: u64, pid: u32) -> Self {
        let now = Instant::now();
        Self {
            shared,
            generation,
            pid,
            child_groups: HashSet::new(),
            ready: false,
            started: now,
            fatal: None,
            last_ping: now,
            unanswered_ping: None,
            stopping: None,
            stop_requested: false,
            stdout_closed: false,
        }
    }

    fn drive(mut self, events: &Receiver<(u64, Event)>) -> Outcome {
        let reason = loop {
            // Queued events go first: after a pause of the whole app the pong may already be waiting.
            let event = match events.try_recv() {
                Ok(event) => event,
                Err(_) => {
                    self.check_deadlines();
                    match events.recv_timeout(self.until_next_deadline()) {
                        Ok(event) => event,
                        Err(RecvTimeoutError::Timeout) => continue,
                        Err(RecvTimeoutError::Disconnected) => unreachable!("the supervisor holds a sender"),
                    }
                }
            };
            match event {
                (CONTROL, Event::Stop) => self.begin_stop(),
                (CONTROL, _) => {}
                (generation, _) if generation != self.generation => {}
                (_, Event::Message(message)) => self.receive(message),
                (_, Event::Exited(status)) => break status,
                (_, Event::StdoutClosed) => self.stdout_closed = true,
                _ => {}
            }
        };
        self.drain(events);
        self.kill_everything();
        self.shared.log.event(
            if self.stop_requested { "info" } else { "warn" },
            "runtime exited",
            json!({ "runtimePid": self.pid, "status": reason, "requested": self.stop_requested }),
        );
        match (self.stop_requested, self.fatal) {
            (true, _) => Outcome::Stopped,
            (false, Some((code, message))) => Outcome::Fatal { code, message },
            (false, None) => Outcome::Exited(reason),
        }
    }

    /// The exit may overtake the last lines of stdout, and they can carry a fatal error or a child group.
    fn drain(&mut self, events: &Receiver<(u64, Event)>) {
        let deadline = Instant::now() + Duration::from_secs(1);
        while !self.stdout_closed {
            let Ok((generation, event)) = events.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            else {
                return;
            };
            match event {
                Event::Stop => self.stop_requested = true,
                Event::Message(message) if generation == self.generation => self.receive(message),
                Event::StdoutClosed if generation == self.generation => self.stdout_closed = true,
                _ => {}
            }
        }
    }

    fn receive(&mut self, message: Value) {
        if let Some(id) = message["id"].as_u64() {
            if self.unanswered_ping.is_some_and(|(ping, _)| ping == id) {
                self.unanswered_ping = None;
            } else if let Some(caller) = lock(&self.shared.pending).remove(&id) {
                let error = message.get("error").filter(|e| !e.is_null());
                let _ =
                    caller.send(error.map_or_else(|| Ok(message["result"].clone()), |e| Err(CallError::from_rpc(e))));
            }
            return;
        }
        let params = &message["params"];
        let group = params["pgid"].as_i64().and_then(|g| i32::try_from(g).ok()).filter(|g| *g > 1);
        match message["method"].as_str() {
            Some("runtime.childGroupStarted") => self.child_groups.extend(group),
            Some("runtime.childGroupEnded") => {
                group.map(|g| self.child_groups.remove(&g));
            }
            Some("runtime.fatal") => {
                let text = |key: &str| params[key].as_str().unwrap_or_default().to_owned();
                self.fatal = Some((text("code"), text("message")));
            }
            Some(method) => {
                if method == "runtime.ready" && !self.ready {
                    self.ready = true;
                    self.last_ping = Instant::now();
                    let restarts = lock(&self.shared.state).restarts;
                    self.shared.set_state("running", Some(self.pid), restarts, None, None);
                }
                self.shared.listener.notification(&message);
            }
            None => {}
        }
    }

    fn begin_stop(&mut self) {
        self.stop_requested = true;
        if self.stopping.is_none() {
            let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
            self.shared.send(id, "runtime.shutdown", json!({}));
            self.stopping = Some((Instant::now() + self.shared.config.shutdown_grace, false));
        }
    }

    fn check_deadlines(&mut self) {
        let now = Instant::now();
        let config = &self.shared.config;
        if let Some((deadline, terminated)) = self.stopping {
            if now < deadline {
                return;
            }
            if terminated {
                self.kill_everything();
                self.stopping = Some((now + config.term_grace, true));
            } else {
                self.shared.log.event(
                    "warn",
                    "runtime ignored the shutdown request",
                    json!({ "runtimePid": self.pid }),
                );
                self.signal_everything(libc::SIGTERM);
                self.stopping = Some((now + config.term_grace, true));
            }
        } else if !self.ready {
            if now >= self.started + config.startup_timeout {
                self.kill_hung("runtime did not become ready");
            }
        } else if let Some((_, sent)) = self.unanswered_ping {
            if now >= sent + config.heartbeat_timeout {
                self.kill_hung("runtime missed its heartbeat");
            }
        } else if now >= self.last_ping + config.heartbeat {
            let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
            self.shared.send(id, "runtime.ping", json!({}));
            self.last_ping = now;
            self.unanswered_ping = Some((id, now));
        }
    }

    fn until_next_deadline(&self) -> Duration {
        let config = &self.shared.config;
        let deadline = match (self.stopping, self.ready, self.unanswered_ping) {
            (Some((deadline, _)), _, _) => deadline,
            (None, false, _) => self.started + config.startup_timeout,
            (None, true, Some((_, sent))) => sent + config.heartbeat_timeout,
            (None, true, None) => self.last_ping + config.heartbeat,
        };
        deadline.saturating_duration_since(Instant::now())
    }

    fn kill_hung(&mut self, why: &str) {
        self.shared.log.event("error", why, json!({ "runtimePid": self.pid }));
        self.kill_everything();
        self.stopping = Some((Instant::now() + self.shared.config.term_grace, true)); // now only the exit is awaited
    }

    fn kill_everything(&self) {
        self.signal_everything(libc::SIGKILL);
    }

    fn signal_everything(&self, signal: i32) {
        let runtime = i32::try_from(self.pid).ok();
        for group in self.child_groups.iter().copied().chain(runtime).filter(|g| *g > 1) {
            // SAFETY: killpg has no memory effects; groups 0 and 1 (our own group, launchd) are excluded.
            unsafe { libc::killpg(group, signal) };
        }
    }
}

struct RestartPolicy {
    max: usize,
    window: Duration,
    backoff: Duration,
    restarts: VecDeque<Instant>,
}

impl RestartPolicy {
    fn new(config: &Config) -> Self {
        Self {
            max: config.max_restarts,
            window: config.restart_window,
            backoff: config.backoff,
            restarts: VecDeque::new(),
        }
    }

    /// `None` when the budget for the window is used up.
    fn next_delay(&mut self, now: Instant) -> Option<Duration> {
        while self.restarts.front().is_some_and(|t| now.duration_since(*t) >= self.window) {
            self.restarts.pop_front();
        }
        if self.restarts.len() >= self.max {
            return None;
        }
        let delay = self.backoff * 2u32.pow(self.restarts.len() as u32);
        self.restarts.push_back(now);
        Some(delay)
    }

    fn recent(&self) -> usize {
        self.restarts.len()
    }

    fn reset(&mut self) {
        self.restarts.clear();
    }
}

/// Returns false when the app is closing instead.
fn wait_for_owner(events: &Receiver<(u64, Event)>) -> bool {
    loop {
        match events.recv() {
            Ok((_, Event::Restart)) => return true,
            Ok((_, Event::Stop)) | Err(_) => return false,
            Ok(_) => {}
        }
    }
}

fn stop_requested_within(events: &Receiver<(u64, Event)>, delay: Duration) -> bool {
    let deadline = Instant::now() + delay;
    loop {
        match events.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok((_, Event::Stop)) | Err(RecvTimeoutError::Disconnected) => return true,
            Ok(_) => {}
            Err(RecvTimeoutError::Timeout) => return false,
        }
    }
}

/// A panic in another thread must not take the supervision down with it.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Default)]
    struct Recorder(Arc<Mutex<Vec<HostState>>>);
    impl Listener for Recorder {
        fn state_changed(&self, state: &HostState) {
            lock(&self.0).push(state.clone());
        }
        fn notification(&self, _: &Value) {}
    }
    impl Recorder {
        fn wait(&self, what: &str, probe: impl Fn(&[HostState]) -> bool) -> Vec<HostState> {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                let states = lock(&self.0).clone();
                if probe(&states) {
                    return states;
                }
                assert!(Instant::now() < deadline, "timed out waiting for {what}: {states:?}");
                thread::sleep(Duration::from_millis(5));
            }
        }
        fn wait_for(&self, state: &str) -> Vec<HostState> {
            self.wait(state, |s| s.last().is_some_and(|s| s.state == state))
        }
    }

    const READY: &str = r#"echo '{"jsonrpc":"2.0","method":"runtime.ready","params":{}}';"#;

    fn start(script: &str) -> (Supervisor, Recorder) {
        let mut config = Config::new("/bin/sh".into(), vec!["-c".into(), script.into()], vec![]);
        config.heartbeat = Duration::from_millis(50);
        config.heartbeat_timeout = Duration::from_millis(200);
        config.startup_timeout = Duration::from_millis(500);
        config.backoff = Duration::from_millis(5);
        config.shutdown_grace = Duration::from_millis(200);
        config.term_grace = Duration::from_millis(200);
        let recorder = Recorder::default();
        let log = || LogFile::new("/dev/null".into());
        (Supervisor::start(config, Arc::new(log()), log(), Box::new(recorder.clone())), recorder)
    }

    fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only checks for existence.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    fn count(states: &[HostState], state: &str) -> usize {
        states.iter().filter(|s| s.state == state).count()
    }

    #[test]
    fn restart_budget_refills_after_the_window() {
        let mut policy = RestartPolicy::new(&Config::new("x".into(), vec![], vec![]));
        let start = Instant::now();
        let delays: Vec<_> = (0..4).map(|i| policy.next_delay(start + Duration::from_secs(i))).collect();
        assert_eq!(delays, [Some(250), Some(500), Some(1000), None].map(|d| d.map(Duration::from_millis)));
        assert!(policy.next_delay(start + Duration::from_secs(299)).is_none());
        assert!(policy.next_delay(start + Duration::from_secs(300)).is_some());
    }

    #[test]
    fn gives_up_after_three_restarts_until_the_owner_asks() {
        let (supervisor, recorder) = start("exit 3");
        let states = recorder.wait_for("failed");
        assert_eq!((count(&states, "starting"), count(&states, "restarting")), (4, 3));
        assert_eq!(states.last().and_then(|s| s.code.as_deref()), Some("RESTART_LIMIT"));
        supervisor.restart();
        recorder.wait("second failure", |s| count(s, "failed") == 2 && count(s, "starting") == 8);
        supervisor.stop();
        assert_eq!(supervisor.state().state, "stopped");
    }

    #[test]
    fn does_not_restart_after_a_fatal_error() {
        let (supervisor, recorder) =
            start(r#"echo '{"method":"runtime.fatal","params":{"code":"SCHEMA_TOO_NEW","message":"m"}}'; exit 78"#);
        let states = recorder.wait_for("failed");
        assert_eq!(count(&states, "starting"), 1);
        assert_eq!(states.last().and_then(|s| s.code.as_deref()), Some("SCHEMA_TOO_NEW"));
        supervisor.stop();
    }

    #[test]
    fn kills_and_restarts_a_runtime_that_stops_answering() {
        let (supervisor, recorder) = start(&format!("{READY} exec sleep 600"));
        let first = recorder.wait_for("running").last().and_then(|s| s.pid).unwrap();
        recorder.wait("second run", |s| count(s, "running") >= 2);
        assert!(!alive(first as i32));
        supervisor.stop();
    }

    #[test]
    fn restarts_a_runtime_that_never_becomes_ready() {
        let (supervisor, recorder) = start("exec sleep 600");
        recorder.wait("restart", |s| count(s, "restarting") >= 1);
        supervisor.stop();
    }

    #[test]
    fn kills_child_groups_of_a_dead_runtime() {
        // `set -m` puts the background job into its own process group, like the runtime does.
        let file = std::env::temp_dir().join(format!("cc-supervisor-{}", std::process::id()));
        let script = format!(
            r#"set -m; sleep 600 </dev/null >/dev/null 2>&1 & echo $! >> '{}'
               echo "{{\"method\":\"runtime.childGroupStarted\",\"params\":{{\"pgid\":$!}}}}"; exit 1"#,
            file.display()
        );
        let (supervisor, recorder) = start(&script);
        recorder.wait_for("failed");
        let pids: Vec<i32> = std::fs::read_to_string(&file).unwrap().lines().map(|l| l.parse().unwrap()).collect();
        std::fs::remove_file(&file).unwrap();
        assert_eq!(pids.len(), 4);
        thread::sleep(Duration::from_millis(100));
        assert!(pids.into_iter().all(|p| !alive(p)));
        supervisor.stop();
    }

    #[test]
    fn stop_kills_a_runtime_that_ignores_everything() {
        let (supervisor, recorder) = start(&format!("trap '' TERM; {READY} while :; do sleep 0.01; done"));
        let pid = recorder.wait_for("running").last().and_then(|s| s.pid).unwrap();
        let started = Instant::now();
        supervisor.stop();
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(!alive(pid as i32));
    }

    #[test]
    fn calls_are_matched_by_id_and_fail_when_the_runtime_dies() {
        // Answers the first call with an application error and dies on the second one.
        let script = format!(
            r#"{READY} read -r line; id=${{line#*\"id\":}}; id=${{id%%,*}}
               echo "{{\"id\":$id,\"error\":{{\"code\":-32000,\"message\":\"m\",\"data\":{{\"code\":\"CONFLICT\"}}}}}}"; read -r line; exit 1"#
        );
        let (supervisor, recorder) = start(&script);
        recorder.wait_for("running");
        let answer = supervisor.call("a", json!({})).unwrap().blocking_recv().unwrap();
        assert_eq!(answer.unwrap_err().code, "CONFLICT");
        if let Ok(lost) = supervisor.call("b", json!({})) {
            assert!(lost.blocking_recv().is_err());
        }
        supervisor.stop();
        assert!(supervisor.call("c", json!({})).is_err());
    }
}
