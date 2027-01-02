//! The workbench can position the terminal, but only its dedicated child webview
//! can launch a process or exchange bytes with a PTY.
use crate::service::{configured_service_port, service_origin_for_port};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Deserialize;
use std::{
    collections::HashMap,
    env,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::Response, utils::config::BackgroundThrottlingPolicy, webview::NewWindowResponse, Emitter,
    LogicalPosition, LogicalSize, Manager, Rect, Runtime, State, Webview, WebviewBuilder,
    WebviewUrl,
};

const LABEL: &str = "terminal";
const CLOSED: &str = "终端已关闭，请新建会话。";

fn authorize<R: Runtime>(view: &Webview<R>, label: &str) -> Result<(), String> {
    if view.window().label() != "main" || view.label() != label {
        return Err("此页面无权访问终端。".into());
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct Bounds {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

#[tauri::command]
pub async fn terminal_panel<R: Runtime>(
    webview: Webview<R>,
    bounds: Option<Bounds>,
    focus: bool,
) -> Result<(), String> {
    authorize(&webview, "main")?;
    let existing = webview.get_webview(LABEL);
    let Some(bounds) = bounds else {
        if let Some(panel) = existing {
            panel.hide().map_err(|e| e.to_string())?;
            webview.set_focus().map_err(|e| e.to_string())?;
        }
        return Ok(());
    };
    let position = LogicalPosition::new(bounds.x, bounds.y);
    let size = LogicalSize::new(bounds.width, bounds.height);
    let panel = if let Some(panel) = existing {
        panel
            .set_bounds(Rect {
                position: position.into(),
                size: size.into(),
            })
            .map_err(|e| e.to_string())?;
        panel.show().map_err(|e| e.to_string())?;
        panel
    } else {
        let builder = WebviewBuilder::new(LABEL, WebviewUrl::App("terminal.html".into()))
            .incognito(true)
            .background_throttling(BackgroundThrottlingPolicy::Disabled)
            .on_navigation(|url| {
                url.path() == "/terminal.html"
                    && ((url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                        || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
                        || (cfg!(debug_assertions)
                            && url.origin().ascii_serialization() == "http://127.0.0.1:1420"))
            })
            .on_new_window(|_, _| NewWindowResponse::Deny);
        webview
            .window()
            .add_child(builder, position, size)
            .map_err(|e| e.to_string())?
    };
    if focus {
        panel.set_focus().map_err(|e| e.to_string())?;
        panel
            .emit_to(LABEL, "terminal-focus", ())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn terminal_directory<R: Runtime>(webview: Webview<R>) -> Result<String, String> {
    authorize(&webview, LABEL)?;
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    Ok(if root.join("scripts/workbench-mcp.mjs").is_file() {
        root.to_string_lossy().into_owned()
    } else {
        "~".into()
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Codex,
    Agy,
    Shell,
}

fn workbench_context_env() -> (u16, String, Option<String>) {
    let port = configured_service_port();
    let origin = env::var("WORKBENCH_ORIGIN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| service_origin_for_port(port));
    // Honor explicit opt-in/opt-out (`WORKBENCH_AGENT_VAULT=0|1`); preserve ADR-0004 boundary
    // while letting desktop terminal opt in cleanly via `WORKBENCH_AGENT_VAULT` or
    // `WORKBENCH_TERMINAL_AGENT_VAULT`.
    let agent_vault = env::var("WORKBENCH_AGENT_VAULT")
        .ok()
        .or_else(|| env::var("WORKBENCH_TERMINAL_AGENT_VAULT").ok())
        .map(|v| v.trim().to_string())
        .filter(|v| v == "0" || v == "1");
    (port, origin, agent_vault)
}

fn apply_workbench_bridge_env(
    command: &mut CommandBuilder,
    port: u16,
    origin: &str,
    agent_vault: Option<&str>,
) {
    command.env("WORKBENCH_PORT", port.to_string());
    command.env("WORKBENCH_ORIGIN", origin);
    if let Some(vault_flag) = agent_vault {
        command.env("WORKBENCH_AGENT_VAULT", vault_flag);
    }
}

fn launch_command(tool: Tool, directory: String) -> Result<CommandBuilder, String> {
    let home = env::home_dir().ok_or("无法确定用户主目录。")?;
    let path = PathBuf::from(directory);
    let path = match path.strip_prefix("~") {
        Ok(relative) => home.join(relative),
        Err(_) => path,
    };
    if !path.is_absolute() || !path.is_dir() {
        return Err("工作目录不存在，请填写有效的绝对路径。".into());
    }
    let mut command = match tool {
        Tool::Shell => CommandBuilder::new_default_prog(),
        Tool::Codex => CommandBuilder::new("codex"),
        Tool::Agy => CommandBuilder::new("agy"),
    };
    // Apps opened from Finder do not inherit the login shell's PATH.
    let mut paths = vec![
        home.join(".local/bin"),
        "/opt/homebrew/bin".into(),
        "/usr/local/bin".into(),
    ];
    paths.extend(
        env::split_paths(&env::var_os("PATH").unwrap_or_default()).filter(|p| p.is_absolute()),
    );
    command.env("PATH", env::join_paths(paths).map_err(|e| e.to_string())?);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    if env::var_os("LANG").is_none() {
        command.env("LANG", "en_US.UTF-8");
    }
    let (port, origin, agent_vault) = workbench_context_env();
    apply_workbench_bridge_env(&mut command, port, &origin, agent_vault.as_deref());
    command.cwd(path);
    Ok(command)
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(1, 1000),
        cols: cols.clamp(2, 1000),
        ..PtySize::default()
    }
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    reader: Arc<Mutex<Box<dyn Read + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
}

impl Session {
    fn spawn(command: CommandBuilder, size: PtySize) -> Result<Self, String> {
        let pair = native_pty_system()
            .openpty(size)
            .map_err(|e| e.to_string())?;
        let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| format!("无法启动，请检查命令是否已安装。{e}"))?;
        Ok(Self {
            master: pair.master,
            child,
            reader: Arc::new(Mutex::new(reader)),
            writer: Arc::new(Mutex::new(writer)),
        })
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // A foreground job in an interactive shell can have its own process group.
        #[cfg(unix)]
        if let Some(pid) = self.master.process_group_leader().filter(|&pid| pid > 1) {
            use nix::{
                sys::signal::{killpg, Signal},
                unistd::Pid,
            };
            let _ = killpg(Pid::from_raw(pid), Signal::SIGHUP);
        }
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct Terminals(Mutex<HashMap<u32, Session>>);

impl Terminals {
    pub fn clear(&self) {
        let sessions = std::mem::take(&mut *self.0.lock().unwrap());
        drop(sessions);
    }

    fn with_session<T>(&self, id: u32, f: impl FnOnce(&Session) -> T) -> Result<T, String> {
        self.0
            .lock()
            .unwrap()
            .get(&id)
            .map(f)
            .ok_or_else(|| CLOSED.into())
    }
}

#[tauri::command]
pub async fn terminal_start<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Terminals>,
    id: u32,
    tool: Tool,
    directory: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    authorize(&webview, LABEL)?;
    let command = launch_command(tool, directory)?;
    let mut sessions = state.0.lock().unwrap();
    if sessions.contains_key(&id) {
        return Err("会话已打开。".into());
    }
    if sessions.len() >= 8 {
        return Err("请先关闭一个终端会话。".into());
    }
    sessions.insert(id, Session::spawn(command, size(cols, rows))?);
    Ok(())
}

// Each view requests the next block after xterm has consumed the previous one.
// This bounds pending output even when a process floods a background tab.
#[tauri::command]
pub async fn terminal_read<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Terminals>,
    id: u32,
) -> Result<Response, String> {
    authorize(&webview, LABEL)?;
    let reader = state.with_session(id, |s| s.reader.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut buffer = vec![0; 32 * 1024];
        let len = reader
            .lock()
            .unwrap()
            .read(&mut buffer)
            .map_err(|e| e.to_string())?;
        buffer.truncate(len);
        Ok(Response::new(buffer))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn terminal_write<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Terminals>,
    id: u32,
    data: String,
) -> Result<(), String> {
    authorize(&webview, LABEL)?;
    let writer = state.with_session(id, |s| s.writer.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        writer
            .lock()
            .unwrap()
            .write_all(data.as_bytes())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn terminal_resize<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Terminals>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    authorize(&webview, LABEL)?;
    state
        .with_session(id, |s| s.master.resize(size(cols, rows)))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn terminal_close<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, Terminals>,
    id: u32,
) -> Result<(), String> {
    authorize(&webview, LABEL)?;
    let session = state.0.lock().unwrap().remove(&id);
    drop(session);
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn tools_use_fixed_programs_and_a_separate_working_directory() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("中文 $(ignored)");
        std::fs::create_dir(&dir).unwrap();
        for (tool, name) in [(Tool::Codex, "codex"), (Tool::Agy, "agy")] {
            let cmd = launch_command(tool, dir.to_string_lossy().into_owned()).unwrap();
            assert_eq!(cmd.get_argv(), &[std::ffi::OsString::from(name)]);
            assert_eq!(cmd.get_cwd().unwrap(), dir.as_os_str());
            assert!(cmd.get_env("WORKBENCH_PORT").is_some());
            assert!(cmd.get_env("WORKBENCH_ORIGIN").is_some());
        }
        let shell_cmd = launch_command(Tool::Shell, "~".into()).unwrap();
        assert!(shell_cmd.is_default_prog());
        assert!(shell_cmd.get_env("WORKBENCH_PORT").is_some());
        assert!(shell_cmd.get_env("WORKBENCH_ORIGIN").is_some());
        assert!(launch_command(Tool::Shell, "relative".into()).is_err());
    }

    #[test]
    fn terminal_context_bridge_injects_workbench_env_and_opt_in_vault_flag() {
        let mut cmd = CommandBuilder::new("codex");
        apply_workbench_bridge_env(&mut cmd, 5188, "http://127.0.0.1:5188", None);
        assert_eq!(
            cmd.get_env("WORKBENCH_PORT"),
            Some(std::ffi::OsStr::new("5188"))
        );
        assert_eq!(
            cmd.get_env("WORKBENCH_ORIGIN"),
            Some(std::ffi::OsStr::new("http://127.0.0.1:5188"))
        );
        assert_eq!(cmd.get_env("WORKBENCH_AGENT_VAULT"), None);

        let mut opt_in = CommandBuilder::new("agy");
        apply_workbench_bridge_env(&mut opt_in, 5199, "http://127.0.0.1:5199", Some("1"));
        assert_eq!(
            opt_in.get_env("WORKBENCH_PORT"),
            Some(std::ffi::OsStr::new("5199"))
        );
        assert_eq!(
            opt_in.get_env("WORKBENCH_ORIGIN"),
            Some(std::ffi::OsStr::new("http://127.0.0.1:5199"))
        );
        assert_eq!(
            opt_in.get_env("WORKBENCH_AGENT_VAULT"),
            Some(std::ffi::OsStr::new("1"))
        );
    }

    #[test]
    fn real_pty_handles_unicode_resize_exit_and_cleanup() {
        // Exercise a PTY without sourcing the user's login profile or launching any Agent.
        let mut command = CommandBuilder::new("/bin/sh");
        command.args(["-c", "read -r word; stty size; printf 'end-%s' \"$word\""]);
        let session = Session::spawn(command, size(80, 24)).unwrap();
        let reader = session.reader.clone();
        let state = Terminals::default();
        state.0.lock().unwrap().insert(1, session);
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut output = String::new();
            reader.lock().unwrap().read_to_string(&mut output).unwrap();
            tx.send(output).unwrap();
        });
        state
            .with_session(1, |s| {
                s.master.resize(size(99, 32)).unwrap();
                s.writer
                    .lock()
                    .unwrap()
                    .write_all("你好\r".as_bytes())
                    .unwrap();
            })
            .unwrap();
        let output = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(output.contains("32 99"), "{output}");
        assert!(output.contains("end-你好"), "{output}");
        state.clear();
        assert!(state.with_session(1, |_| ()).is_err());
    }
}
