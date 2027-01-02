use super::{
    service::{ServiceSupervisor, SupervisorConfig},
    with_commands, AppState,
};
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::BTreeSet,
    fs,
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
    webview::InvokeRequest,
    Manager, WebviewWindowBuilder,
};

fn start_mock_service() -> (u16, Arc<AtomicBool>, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop);
    let handle = std::thread::spawn(move || {
        let body = r#"{"ok":true,"app":"learning-workbench"}"#;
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
fn desktop_commands_round_trip_through_the_registered_handler() {
    let tmp = tempfile::tempdir().unwrap();
    let vault = tmp.path().join("vault");
    fs::create_dir_all(vault.join("check")).unwrap();
    fs::create_dir_all(vault.join("knowledge")).unwrap();
    fs::write(vault.join("check/apple.svg"), "<svg/>").unwrap();
    // The fixture has an existing block ID, so its schedule file must already exist.
    let store = mw_vault::VaultStore::new(vault.clone()).unwrap();
    mw_learn::sr_md_store::SrMdStore::load(&store, None).unwrap();
    let state = AppState {
        cache_root: tmp.path().join("cache"),
        ..AppState::new()
    };
    let (mock_port, mock_stop, mock_handle) = start_mock_service();
    let supervisor = ServiceSupervisor::new(SupervisorConfig {
        port: mock_port,
        probe_timeout: Duration::from_millis(250),
        ready_timeout: Duration::from_secs(2),
        explicit_root: None,
        explicit_launch: None,
    });
    // Skip native menus and production setup (which opens the user's default vault).
    let app = with_commands(mock_builder(), supervisor)
        .manage(state)
        .build(mock_context(noop_assets()))
        .unwrap();
    let view = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let mut requests: Value =
        serde_json::from_str(include_str!("../../web/tests/desktop-commands.json")).unwrap();
    assert_eq!(requests["open_vault"]["vaultPath"], "$TEMP_VAULT");
    requests["open_vault"]["vaultPath"] = json!(vault);
    let exercised = RefCell::new(BTreeSet::new());
    let invoke = |target: &tauri::Webview<tauri::test::MockRuntime>, cmd: &str, args: Value| {
        exercised.borrow_mut().insert(cmd.to_string());
        get_ipc_response(
            &Box::new(target.clone()),
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
    };
    let send = |cmd: &str, args: Value| {
        invoke(view.as_ref(), cmd, args).map(|body| body.deserialize::<Value>().unwrap())
    };
    let call = |cmd: &str| {
        let args = requests
            .get(cmd)
            .unwrap_or_else(|| panic!("missing fixture: {cmd}"));
        send(cmd, args.clone()).unwrap_or_else(|err| panic!("{cmd}: {err}"))
    };

    // Desktop service supervisor commands return structured status over IPC.
    let svc_status = call("get_service_status");
    assert_eq!(svc_status["running"], json!(true));
    assert_eq!(svc_status["managed"], json!(false));
    assert_eq!(svc_status["port"], json!(mock_port));
    assert_eq!(
        svc_status["origin"],
        json!(format!("http://127.0.0.1:{mock_port}"))
    );
    assert!(svc_status["error"].is_null());

    let ensured_status = call("ensure_service_running");
    assert_eq!(ensured_status["running"], json!(true));
    assert_eq!(ensured_status["managed"], json!(false));
    assert_eq!(ensured_status["port"], json!(mock_port));
    assert!(ensured_status["error"].is_null());

    // The main workbench may arrange the panel but must never drive its shell.
    assert_eq!(call("terminal_panel"), Value::Null);
    let panel = app.get_webview("terminal").unwrap();
    let terminal = |cmd: &str| invoke(&panel, cmd, requests[cmd].clone());
    for cmd in [
        "terminal_directory",
        "terminal_start",
        "terminal_write",
        "terminal_read",
        "terminal_resize",
        "terminal_close",
    ] {
        assert_eq!(
            send(cmd, requests[cmd].clone()).unwrap_err(),
            "此页面无权访问终端。"
        );
    }
    assert_eq!(
        terminal("terminal_panel").unwrap_err(),
        "此页面无权访问终端。"
    );
    assert!(
        terminal("terminal_directory")
            .unwrap()
            .deserialize::<String>()
            .unwrap()
            .len()
            > 0
    );
    assert_eq!(
        terminal("terminal_start").unwrap_err(),
        "工作目录不存在，请填写有效的绝对路径。"
    );
    let mut invalid = requests["terminal_start"].clone();
    invalid["tool"] = json!("custom");
    assert!(invoke(&panel, "terminal_start", invalid).is_err());
    for cmd in ["terminal_write", "terminal_read", "terminal_resize"] {
        assert_eq!(terminal(cmd).unwrap_err(), "终端已关闭，请新建会话。");
    }
    terminal("terminal_close").unwrap();
    assert_eq!(
        send("terminal_panel", json!({"bounds":null,"focus":false})).unwrap(),
        Value::Null
    );

    let default_path = call("get_default_vault_path");
    assert!(default_path.is_null() || default_path.is_string());
    assert_eq!(
        send("get_vault_stats", requests["get_vault_stats"].clone()).unwrap_err(),
        "not found: no vault is currently open"
    );
    let initial = call("open_vault")["markdownFiles"].as_u64().unwrap();
    assert_eq!(call("create_note")["content"], "初稿");
    let saved = call("write_note");
    let path = "check/draft.md";
    assert_eq!(saved["meta"]["path"], path);
    assert!(saved["mtimeMs"].is_number());
    assert_eq!(saved["content"], requests["write_note"]["content"]);
    assert_eq!(
        fs::read_to_string(vault.join(path)).unwrap(),
        saved["content"]
    );
    assert!(send("write_note", json!({"path":path}))
        .unwrap_err()
        .to_string()
        .contains("content"));
    assert_eq!(call("read_note")["content"], saved["content"]);
    assert_eq!(call("get_vault_stats")["markdownFiles"], initial + 1);
    assert!(call("list_all_notes")
        .as_array()
        .unwrap()
        .iter()
        .any(|note| note["path"] == path));
    assert!(call("list_folder")
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["path"] == path));
    assert_eq!(call("search_notes")[0]["path"], path);
    assert!(call("get_all_properties").is_array());
    assert_eq!(call("get_backlinks"), json!([]));
    assert_eq!(
        call("resolve_asset"),
        json!(vault.join("check/apple.svg").canonicalize().unwrap())
    );

    assert!(!call("list_review_decks").as_array().unwrap().is_empty());
    let queue = call("get_review_queue");
    let id = &requests["rate_flashcard"]["input"]["cardId"];
    assert_eq!(&queue["cards"][0]["id"], id);
    assert_eq!(queue["newCount"], 1);
    assert_eq!(call("parse_note_cards")[0]["front"], "pear");
    let rating = call("rate_flashcard");
    assert_eq!(&rating["cardId"], id);
    assert_eq!(rating["canUndo"], true);
    assert_eq!(rating["schedule"]["reps"], 1);
    assert_eq!(call("get_review_queue")["newCount"], 0);
    assert_eq!(call("undo_last_rating"), Value::Null);
    assert_eq!(call("get_review_queue")["newCount"], 1);
    assert_eq!(call("update_review_settings")["showIntervals"], true);
    assert_eq!(call("write_review_scratch"), Value::Null);
    assert_eq!(call("read_review_scratch"), "第一步");
    assert_eq!(call("create_learning_attempt")["originalAttempt"], "苹果");
    assert_eq!(call("rename_path"), "check/final.md");
    assert_eq!(call("move_path"), "knowledge/final.md");
    // Validate rejection without using the OS trash.
    assert_eq!(
        send("trash_path", requests["trash_path"].clone()).unwrap_err(),
        "path escapes vault root: ../外部笔记.md"
    );
    assert_eq!(
        fs::read_to_string(vault.join("knowledge/final.md")).unwrap(),
        saved["content"]
    );
    let expected_commands: BTreeSet<String> =
        requests.as_object().unwrap().keys().cloned().collect();
    assert_eq!(
        *exercised.borrow(),
        expected_commands,
        "every command in desktop-commands.json must be exercised by ipc_tests"
    );
    let active = app.state::<AppState>().inner.lock().unwrap().take();
    drop(active);
    mock_stop.store(true, Ordering::Relaxed);
    mock_handle.join().unwrap();
}
