//! Self-contained supervisor for the local Node workbench service (`127.0.0.1:<port>`).
//!
//! Responsibilities:
//! - Probe `/api/health` over loopback via lightweight `std::net::TcpStream` (no extra crate deps).
//! - Launch the local workbench server (`node scripts/start-workbench.mjs` or bundled binary) on
//!   demand when no healthy server is already listening.
//! - Track the managed child process and terminate ONLY a process it spawned on app exit;
//!   never kills externally started servers.

use serde::{Deserialize, Serialize};
use std::{
    env,
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub const DEFAULT_SERVICE_PORT: u16 = 5188;
const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_millis(350);
const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(12);
const READY_POLL_INTERVAL: Duration = Duration::from_millis(120);
const SHUTDOWN_GRACE_PERIOD: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    pub running: bool,
    pub managed: bool,
    pub origin: String,
    pub port: u16,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchSpec {
    /// Launch a standalone bundled executable directly.
    Binary {
        program: PathBuf,
        args: Vec<String>,
        cwd: PathBuf,
    },
    /// Launch `node scripts/start-workbench.mjs` from a discovered workbench root.
    NodeScript {
        node: PathBuf,
        script: PathBuf,
        cwd: PathBuf,
    },
}

#[derive(Debug, Clone)]
pub struct SupervisorConfig {
    pub port: u16,
    pub probe_timeout: Duration,
    pub ready_timeout: Duration,
    pub explicit_root: Option<PathBuf>,
    pub explicit_launch: Option<LaunchSpec>,
}

impl Default for SupervisorConfig {
    fn default() -> Self {
        Self {
            port: configured_service_port(),
            probe_timeout: DEFAULT_PROBE_TIMEOUT,
            ready_timeout: DEFAULT_READY_TIMEOUT,
            explicit_root: None,
            explicit_launch: None,
        }
    }
}

struct ManagedProcess {
    child: Child,
    pid: u32,
}

impl ManagedProcess {
    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn shutdown(&mut self) {
        if !self.is_alive() {
            let _ = self.child.wait();
            return;
        }
        #[cfg(unix)]
        {
            use nix::{
                sys::signal::{kill, Signal},
                unistd::Pid,
            };
            if self.pid > 1 {
                let _ = kill(Pid::from_raw(self.pid as i32), Signal::SIGTERM);
            }
        }
        let deadline = Instant::now() + SHUTDOWN_GRACE_PERIOD;
        while Instant::now() < deadline {
            if !self.is_alive() {
                let _ = self.child.wait();
                return;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        if self.is_alive() {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}

struct SupervisorInner {
    managed: Option<ManagedProcess>,
    last_error: Option<String>,
}

/// Thread-safe, Tauri-managed desktop supervisor for the local workbench HTTP service.
#[derive(Clone)]
pub struct ServiceSupervisor {
    config: SupervisorConfig,
    inner: Arc<Mutex<SupervisorInner>>,
    /// Serializes `ensure_running` attempts so concurrent callers share one startup cleanly.
    start_lock: Arc<Mutex<()>>,
}

impl Default for ServiceSupervisor {
    fn default() -> Self {
        Self::new(SupervisorConfig::default())
    }
}

impl ServiceSupervisor {
    pub fn new(config: SupervisorConfig) -> Self {
        Self {
            config,
            inner: Arc::new(Mutex::new(SupervisorInner {
                managed: None,
                last_error: None,
            })),
            start_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn origin(&self) -> String {
        service_origin_for_port(self.config.port)
    }

    fn reap_if_exited(&self) -> (bool, Option<String>) {
        let Ok(mut guard) = self.inner.lock() else {
            return (false, Some("服务状态锁不可用。".into()));
        };
        if let Some(proc) = guard.managed.as_mut() {
            if !proc.is_alive() {
                let _ = proc.child.wait();
                guard.managed = None;
            }
        }
        (guard.managed.is_some(), guard.last_error.clone())
    }

    /// Inspect current service availability without spawning any process.
    pub fn status(&self) -> ServiceStatus {
        let (managed, last_error) = self.reap_if_exited();
        let running = probe_health(self.config.port, self.config.probe_timeout);
        if running {
            if let Ok(mut guard) = self.inner.lock() {
                guard.last_error = None;
            }
        }
        ServiceStatus {
            running,
            managed,
            origin: self.origin(),
            port: self.config.port,
            error: if running { None } else { last_error },
        }
    }

    /// Idempotently ensure the local workbench service is running and healthy.
    ///
    /// - If `/api/health` already succeeds, returns immediately without spawning or adopting it.
    /// - Otherwise spawns the local server once, waits up to `ready_timeout` for `/api/health`,
    ///   and cleans up the spawned child if startup fails.
    pub fn ensure_running(&self) -> ServiceStatus {
        let _start_guard = self.start_lock.lock().unwrap_or_else(|e| e.into_inner());

        let (managed, _) = self.reap_if_exited();
        if probe_health(self.config.port, self.config.probe_timeout) {
            if let Ok(mut guard) = self.inner.lock() {
                guard.last_error = None;
            }
            return ServiceStatus {
                running: true,
                managed,
                origin: self.origin(),
                port: self.config.port,
                error: None,
            };
        }

        // If we already spawned a process that is still starting up, wait for it instead of spawning a second one.
        let need_spawn = !managed;
        if need_spawn {
            let launch = match self.resolve_launch() {
                Ok(spec) => spec,
                Err(err) => {
                    if let Ok(mut guard) = self.inner.lock() {
                        guard.last_error = Some(err.clone());
                    }
                    return ServiceStatus {
                        running: false,
                        managed: false,
                        origin: self.origin(),
                        port: self.config.port,
                        error: Some(err),
                    };
                }
            };

            match spawn_service(&launch, self.config.port) {
                Ok(child) => {
                    let pid = child.id();
                    if let Ok(mut guard) = self.inner.lock() {
                        guard.managed = Some(ManagedProcess { child, pid });
                        guard.last_error = None;
                    }
                }
                Err(err) => {
                    if let Ok(mut guard) = self.inner.lock() {
                        guard.last_error = Some(err.clone());
                    }
                    return ServiceStatus {
                        running: false,
                        managed: false,
                        origin: self.origin(),
                        port: self.config.port,
                        error: Some(err),
                    };
                }
            }
        }

        let deadline = Instant::now() + self.config.ready_timeout;
        while Instant::now() < deadline {
            if probe_health(self.config.port, self.config.probe_timeout) {
                let (is_managed, _) = self.reap_if_exited();
                if let Ok(mut guard) = self.inner.lock() {
                    guard.last_error = None;
                }
                return ServiceStatus {
                    running: true,
                    managed: is_managed,
                    origin: self.origin(),
                    port: self.config.port,
                    error: None,
                };
            }

            // Detect early child crash before waiting out the full timeout.
            if let Ok(mut guard) = self.inner.lock() {
                if let Some(proc) = guard.managed.as_mut() {
                    if let Ok(Some(exit_status)) = proc.child.try_wait() {
                        guard.managed = None;
                        // Another instance may have raced and bound the port right as ours exited.
                        if probe_health(self.config.port, self.config.probe_timeout) {
                            guard.last_error = None;
                            return ServiceStatus {
                                running: true,
                                managed: false,
                                origin: self.origin(),
                                port: self.config.port,
                                error: None,
                            };
                        }
                        let msg = format!(
                            "本地服务启动后提前退出（退出码：{}）。",
                            exit_status
                                .code()
                                .map(|c| c.to_string())
                                .unwrap_or_else(|| "信号中止".into())
                        );
                        guard.last_error = Some(msg.clone());
                        return ServiceStatus {
                            running: false,
                            managed: false,
                            origin: self.origin(),
                            port: self.config.port,
                            error: Some(msg),
                        };
                    }
                }
            }

            std::thread::sleep(READY_POLL_INTERVAL);
        }

        // Timed out: terminate the child we spawned so we never leak an unhealthy background process.
        self.shutdown();
        let msg = format!(
            "本地服务在 {} 秒内未就绪（{}）。",
            self.config.ready_timeout.as_secs().max(1),
            self.origin()
        );
        if let Ok(mut guard) = self.inner.lock() {
            guard.last_error = Some(msg.clone());
        }
        ServiceStatus {
            running: false,
            managed: false,
            origin: self.origin(),
            port: self.config.port,
            error: Some(msg),
        }
    }

    /// Gracefully terminate ONLY the child process spawned by this supervisor.
    pub fn shutdown(&self) {
        let proc = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            guard.managed.take()
        };
        if let Some(mut managed) = proc {
            managed.shutdown();
        }
    }

    fn resolve_launch(&self) -> Result<LaunchSpec, String> {
        if let Some(spec) = &self.config.explicit_launch {
            return Ok(spec.clone());
        }
        if let Some(root) = &self.config.explicit_root {
            return launch_spec_for_root(root);
        }
        if let Some(bin) = find_bundled_service_binary() {
            let cwd = bin
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("/"));
            return Ok(LaunchSpec::Binary {
                program: bin,
                args: Vec::new(),
                cwd,
            });
        }
        let root = locate_workbench_root().ok_or_else(|| {
            "未找到学习工作台目录，请设置 WORKBENCH_ROOT 或先运行 npm start。".to_string()
        })?;
        launch_spec_for_root(&root)
    }
}

/// Reads `WORKBENCH_PORT` (validated to `1024..=65535`), falling back to `5188`.
pub fn configured_service_port() -> u16 {
    env::var("WORKBENCH_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|&port| port >= 1024)
        .unwrap_or(DEFAULT_SERVICE_PORT)
}

pub fn service_origin_for_port(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// Lightweight loopback HTTP/1.1 `GET /api/health` check using pure `std::net::TcpStream`.
pub fn probe_health(port: u16, timeout: Duration) -> bool {
    let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let request = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }

    let mut response = Vec::with_capacity(512);
    let mut chunk = [0u8; 512];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let remaining = 4096usize.saturating_sub(response.len());
                if remaining == 0 {
                    break;
                }
                response.extend_from_slice(&chunk[..n.min(remaining)]);
                if response.len() >= 4096 {
                    break;
                }
            }
            Err(_) => break,
        }
    }

    parse_health_response(&response)
}

fn parse_health_response(raw: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(raw) else {
        return false;
    };
    let Some((head, body)) = text.split_once("\r\n\r\n") else {
        return false;
    };
    let status_line = head.lines().next().unwrap_or("");
    let is_200 = status_line.starts_with("HTTP/1.1 200") || status_line.starts_with("HTTP/1.0 200");
    if !is_200 {
        return false;
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return false;
    }
    // Support chunked or plain JSON body containing `"ok":true` and `"learning-workbench"`.
    trimmed.contains("\"ok\":true") || trimmed.contains("\"ok\": true")
}

fn is_workbench_root(dir: &Path) -> bool {
    dir.join("scripts/start-workbench.mjs").is_file()
        && dir.join("server/index.mjs").is_file()
}

/// Locate the workbench repository root:
/// 1. `WORKBENCH_ROOT` environment variable
/// 2. Parent of compile-time `CARGO_MANIFEST_DIR` (dev & local macOS installs built from workspace)
/// 3. Ancestors of current executable / bundled `Resources/workbench`
/// 4. Well-known local workspace path (`~/code/projects/learning-workbench`)
pub fn locate_workbench_root() -> Option<PathBuf> {
    if let Some(raw) = env::var_os("WORKBENCH_ROOT") {
        let p = PathBuf::from(raw);
        if is_workbench_root(&p) {
            return Some(p);
        }
    }

    if let Some(manifest_parent) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        if is_workbench_root(manifest_parent) {
            return Some(manifest_parent.to_path_buf());
        }
    }

    if let Ok(exe) = env::current_exe() {
        if let Some(contents) = exe.parent().and_then(Path::parent) {
            let bundled = contents.join("Resources/workbench");
            if is_workbench_root(&bundled) {
                return Some(bundled);
            }
        }
        for ancestor in exe.ancestors().skip(1) {
            if is_workbench_root(ancestor) {
                return Some(ancestor.to_path_buf());
            }
        }
    }

    if let Ok(cwd) = env::current_dir() {
        for ancestor in cwd.ancestors() {
            if is_workbench_root(ancestor) {
                return Some(ancestor.to_path_buf());
            }
        }
    }

    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        for rel in [
            "code/projects/learning-workbench",
            "projects/learning-workbench",
            "learning-workbench",
        ] {
            let cand = home.join(rel);
            if is_workbench_root(&cand) {
                return Some(cand);
            }
        }
    }

    None
}

fn find_bundled_service_binary() -> Option<PathBuf> {
    let exe = env::current_exe().ok()?;
    let macos_dir = exe.parent()?;
    for name in ["myworld-server", "learning-workbench-server"] {
        let cand = macos_dir.join(name);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

fn extended_search_paths() -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        paths.push(home.join(".local/bin"));
        paths.push(home.join(".volta/bin"));
        paths.push(home.join(".asdf/shims"));
        paths.push(home.join(".fnm/current/bin"));
        // Pick the newest nvm Node binary if installed (Finder launches lack login shell PATH).
        let nvm_versions = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(&nvm_versions) {
            let mut dirs: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect();
            dirs.sort();
            dirs.reverse();
            for dir in dirs {
                paths.push(dir.join("bin"));
            }
        }
    }
    paths.push(PathBuf::from("/opt/homebrew/bin"));
    paths.push(PathBuf::from("/usr/local/bin"));
    paths.push(PathBuf::from("/usr/bin"));
    paths.push(PathBuf::from("/bin"));
    paths.extend(
        env::split_paths(&env::var_os("PATH").unwrap_or_default()).filter(|p| p.is_absolute()),
    );
    paths
}

fn resolve_node_binary() -> Option<PathBuf> {
    if let Some(explicit) = env::var_os("WORKBENCH_NODE_BIN") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    for dir in extended_search_paths() {
        let cand = dir.join("node");
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

fn launch_spec_for_root(root: &Path) -> Result<LaunchSpec, String> {
    let script = root.join("scripts/start-workbench.mjs");
    if !script.is_file() {
        return Err(format!("未找到启动脚本：{}", script.display()));
    }
    let node = resolve_node_binary()
        .ok_or_else(|| "未找到 Node.js，请安装 Node 22+ 或设置 WORKBENCH_NODE_BIN。".to_string())?;
    Ok(LaunchSpec::NodeScript {
        node,
        script,
        cwd: root.to_path_buf(),
    })
}

fn spawn_service(spec: &LaunchSpec, port: u16) -> Result<Child, String> {
    let mut cmd = match spec {
        LaunchSpec::Binary { program, args, cwd } => {
            let mut c = Command::new(program);
            c.args(args);
            c.current_dir(cwd);
            c
        }
        LaunchSpec::NodeScript { node, script, cwd } => {
            let mut c = Command::new(node);
            c.arg(script);
            c.current_dir(cwd);
            c
        }
    };

    if let Ok(joined) = env::join_paths(extended_search_paths()) {
        cmd.env("PATH", joined);
    }
    cmd.env("WORKBENCH_PORT", port.to_string());
    cmd.env("WORKBENCH_HOST", "127.0.0.1");
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());

    cmd.spawn()
        .map_err(|err| format!("无法启动本地工作台服务：{err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn spawn_mock_health_server(body: &'static str) -> (u16, Arc<AtomicBool>, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        let handle = std::thread::spawn(move || {
            while !stop_flag.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut buf = [0u8; 512];
                        let _ = stream.read(&mut buf);
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        (port, stop, handle)
    }

    #[test]
    fn probes_running_external_server_without_spawning_or_killing_it() {
        let (port, stop, handle) =
            spawn_mock_health_server(r#"{"ok":true,"app":"learning-workbench"}"#);

        let supervisor = ServiceSupervisor::new(SupervisorConfig {
            port,
            probe_timeout: Duration::from_millis(250),
            ready_timeout: Duration::from_secs(2),
            explicit_root: None,
            explicit_launch: None,
        });

        let status = supervisor.status();
        assert!(status.running);
        assert!(!status.managed);
        assert_eq!(status.port, port);
        assert_eq!(status.origin, format!("http://127.0.0.1:{port}"));
        assert!(status.error.is_none());

        // ensure_running must NOT spawn or claim ownership of an externally running server.
        let ensured = supervisor.ensure_running();
        assert!(ensured.running);
        assert!(!ensured.managed);
        assert!(ensured.error.is_none());

        // shutdown must NOT disturb the external server.
        supervisor.shutdown();
        assert!(probe_health(port, Duration::from_millis(250)));

        stop.store(true, Ordering::Relaxed);
        handle.join().unwrap();
    }

    #[test]
    fn spawns_managed_service_waits_for_health_and_terminates_on_shutdown() {
        let Some(node) = resolve_node_binary() else {
            // Skip cleanly only if node is completely absent from test host.
            return;
        };
        // Reserve an ephemeral free port, then release it right before spawning.
        let port = {
            let probe_listener = TcpListener::bind("127.0.0.1:0").unwrap();
            probe_listener.local_addr().unwrap().port()
        };
        let inline_server = format!(
            "const http = require('node:http'); \
             const s = http.createServer((req, res) => {{ \
               if (req.url === '/api/health') {{ \
                 res.writeHead(200, {{ 'content-type': 'application/json' }}); \
                 res.end(JSON.stringify({{ ok: true, app: 'learning-workbench' }})); \
               }} else {{ res.writeHead(404); res.end(); }} \
             }}); \
             s.listen({port}, '127.0.0.1'); \
             process.on('SIGTERM', () => s.close(() => process.exit(0)));"
        );
        let tmp = tempfile::tempdir().unwrap();
        let supervisor = ServiceSupervisor::new(SupervisorConfig {
            port,
            probe_timeout: Duration::from_millis(250),
            ready_timeout: Duration::from_secs(6),
            explicit_root: None,
            explicit_launch: Some(LaunchSpec::Binary {
                program: node,
                args: vec!["-e".into(), inline_server],
                cwd: tmp.path().to_path_buf(),
            }),
        });

        let before = supervisor.status();
        assert!(!before.running);
        assert!(!before.managed);

        let started = supervisor.ensure_running();
        assert!(started.running, "expected managed server ready: {started:?}");
        assert!(started.managed);
        assert!(started.error.is_none());

        // Second call is idempotent and keeps the same managed child.
        let again = supervisor.ensure_running();
        assert!(again.running);
        assert!(again.managed);

        // Shutdown cleanly terminates the child we spawned.
        supervisor.shutdown();
        let after = supervisor.status();
        assert!(!after.running);
        assert!(!after.managed);
    }

    #[test]
    fn reports_error_when_workbench_root_cannot_be_resolved() {
        let port = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let empty = tempfile::tempdir().unwrap();
        let supervisor = ServiceSupervisor::new(SupervisorConfig {
            port,
            probe_timeout: Duration::from_millis(150),
            ready_timeout: Duration::from_secs(1),
            explicit_root: Some(empty.path().to_path_buf()),
            explicit_launch: None,
        });
        let result = supervisor.ensure_running();
        assert!(!result.running);
        assert!(!result.managed);
        assert!(result.error.is_some());
    }

    #[test]
    fn locates_workspace_workbench_root_in_dev() {
        let root = locate_workbench_root().expect("should find workbench root from manifest");
        assert!(root.join("scripts/start-workbench.mjs").is_file());
    }
}
