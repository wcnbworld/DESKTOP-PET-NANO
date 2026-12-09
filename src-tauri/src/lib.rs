use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, WindowEvent};

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
struct HitZone {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    bubble_open: bool,
    bx: f64,
    by: f64,
    bw: f64,
    bh: f64,
    dragging: bool,
}

#[derive(Clone, Serialize)]
struct CursorPayload {
    x: i32,
    y: i32,
    win_x: i32,
    win_y: i32,
    scale: f64,
}

#[derive(Clone, Serialize)]
struct WorkArea {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    width: i32,
    height: i32,
    scale: f64,
}

#[derive(Deserialize)]
struct AiProxyRequest {
    url: String,
    headers: HashMap<String, String>,
    body: String,
}

#[derive(Serialize)]
struct AiProxyResponse {
    status: u16,
    body: String,
}

struct AppState {
    hit: Arc<Mutex<HitZone>>,
    store_path: PathBuf,
}

/// Keep settings in one user-specific location across executable updates.
/// Import the legacy portable store when the shared store does not exist yet.
fn resolve_portable_store_path(app: &tauri::App) -> PathBuf {
    let portable_store = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|dir| dir.join("pet_data").join("pet_desktop_store.json")));

    if let Ok(data_dir) = app.path().app_data_dir() {
        if fs::create_dir_all(&data_dir).is_ok() {
            let shared_store = data_dir.join("pet_desktop_store.json");
            if !shared_store.exists() {
                if let Some(legacy) = portable_store.as_ref() {
                    if let Ok(data) = fs::read(legacy) {
                        if serde_json::from_slice::<serde_json::Value>(&data)
                            .map(|value| value.is_object())
                            .unwrap_or(false)
                        {
                            // A hard link creates the destination only if it does not exist.
                            // Fall back to the portable store if migration cannot complete.
                            let temp = data_dir.join(format!(
                                ".pet-store-migration-{}-{}.tmp",
                                std::process::id(),
                                std::time::SystemTime::now()
                                    .duration_since(std::time::UNIX_EPOCH)
                                    .unwrap_or_default()
                                    .as_nanos()
                            ));
                            let migrated = fs::write(&temp, &data)
                                .and_then(|_| fs::hard_link(&temp, &shared_store))
                                .is_ok();
                            let _ = fs::remove_file(&temp);
                            if !migrated && !shared_store.exists() {
                                return legacy.clone();
                            }
                        }
                    }
                }
            }
            return shared_store;
        }
    }

    portable_store.unwrap_or_else(|| PathBuf::from("pet_data").join("pet_desktop_store.json"))
}

#[cfg(windows)]
fn win_cursor_pos() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut pt = POINT { x: 0, y: 0 };
    let ok = unsafe { GetCursorPos(&mut pt) };
    if ok != 0 {
        Some((pt.x, pt.y))
    } else {
        None
    }
}

#[cfg(not(windows))]
fn win_cursor_pos() -> Option<(i32, i32)> {
    None
}

#[cfg(windows)]
fn win_work_area() -> (i32, i32, i32, i32) {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETWORKAREA};
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1040,
    };
    unsafe {
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut rect as *mut RECT as *mut _, 0);
    }
    (rect.left, rect.top, rect.right, rect.bottom)
}

#[cfg(not(windows))]
fn win_work_area() -> (i32, i32, i32, i32) {
    (0, 0, 1920, 1040)
}

#[tauri::command]
fn get_work_area(app: tauri::AppHandle) -> WorkArea {
    let (left, top, right, bottom) = win_work_area();
    let scale = app
        .get_webview_window("pet")
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    WorkArea {
        left,
        top,
        right,
        bottom,
        width: (right - left).max(320),
        height: (bottom - top).max(240),
        scale,
    }
}

#[tauri::command]
fn set_pet_bounds(app: tauri::AppHandle, x: i32, y: i32, w: u32, h: u32) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("pet") {
        let _ = win.set_size(PhysicalSize::new(w.max(64), h.max(64)));
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
    Ok(())
}

#[tauri::command]
fn set_pet_position(app: tauri::AppHandle, x: i32, y: i32) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("pet") {
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
    Ok(())
}

#[tauri::command]
fn update_hit_zone(state: tauri::State<'_, AppState>, zone: HitZone) {
    if let Ok(mut guard) = state.hit.lock() {
        *guard = zone;
    }
}

#[tauri::command]
fn open_dashboard(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("dashboard") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn load_store(state: tauri::State<'_, AppState>) -> String {
    fs::read_to_string(&state.store_path).unwrap_or_else(|_| "{}".to_string())
}

#[tauri::command]
fn save_store(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    json: String,
) -> Result<(), String> {
    if let Some(parent) = state.store_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(&state.store_path, &json).map_err(|e| e.to_string())?;
    let _ = app.emit("store-updated", json);
    Ok(())
}

#[tauri::command]
fn emit_pet_event(app: tauri::AppHandle, event: String, payload: String) {
    let _ = app.emit(&event, payload);
}

fn format_err_chain(err: &dyn std::error::Error) -> String {
    let mut out = err.to_string();
    let mut cur = err.source();
    while let Some(src) = cur {
        out.push_str(" | cause: ");
        out.push_str(&src.to_string());
        cur = src.source();
    }
    out
}

#[tauri::command]
async fn ai_chat_request(req: AiProxyRequest) -> Result<AiProxyResponse, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format_err_chain(&e))?;
    let mut builder = client.post(&req.url);
    for (k, v) in req.headers {
        builder = builder.header(k, v);
    }
    let resp = builder
        .body(req.body)
        .send()
        .await
        .map_err(|e| format_err_chain(&e))?;
    let status = resp.status().as_u16();
    let body = resp.text().await.map_err(|e| format_err_chain(&e))?;
    Ok(AiProxyResponse { status, body })
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[tauri::command]
fn get_autostart() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        return Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "DesktopPetNano",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        if enabled {
            let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径: {}", e))?;
            let exe_val = format!("\"{}\"", exe.display());
            let out = Command::new("reg")
                .args([
                    "add",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "DesktopPetNano",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &exe_val,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("写入自启失败: {}", e))?;
            if !out.status.success() {
                return Err("写入注册表自启项失败".to_string());
            }
            Ok(true)
        } else {
            let _ = Command::new("reg")
                .args([
                    "delete",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "DesktopPetNano",
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            Ok(false)
        }
    }
    #[cfg(not(windows))]
    {
        Ok(enabled)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let store_path = resolve_portable_store_path(app);
            let hit = Arc::new(Mutex::new(HitZone {
                x: 60.0,
                y: 80.0,
                w: 200.0,
                h: 200.0,
                ..Default::default()
            }));

            app.manage(AppState {
                hit: hit.clone(),
                store_path,
            });

            // Position pet initially at bottom-right work area
            if let Some(pet_win) = app.get_webview_window("pet") {
                let (left, top, right, bottom) = win_work_area();
                let scale = pet_win.scale_factor().unwrap_or(1.0);
                let pw = (420.0 * scale) as i32;
                let ph = (440.0 * scale) as i32;
                let init_x = (right - pw - (48.0 * scale) as i32).max(left);
                let init_y = (bottom - ph - (36.0 * scale) as i32).max(top);
                let _ = pet_win.set_position(PhysicalPosition::new(init_x, init_y));
            }

            // Hide dashboard instead of exiting when clicking X
            if let Some(dash) = app.get_webview_window("dashboard") {
                let dash_clone = dash.clone();
                dash.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = dash_clone.hide();
                    }
                });
            }

            // Build System Tray
            let open_item = MenuItem::with_id(app, "open", "打开聊天与设置", true, None::<&str>)?;
            let toggle_pet_item = MenuItem::with_id(app, "toggle_pet", "显示 / 隐藏桌宠", true, None::<&str>)?;
            let pomodoro_item = MenuItem::with_id(app, "pomodoro", "番茄钟：开始 / 暂停", true, None::<&str>)?;
            let dock_item = MenuItem::with_id(app, "dock", "切换贴边 / 跳出", true, None::<&str>)?;
            let eat_item = MenuItem::with_id(app, "eat", "投喂小饼干", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出桌宠", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&open_item, &toggle_pet_item, &pomodoro_item, &dock_item, &eat_item, &quit_item],
            )?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("桌宠桌面版（绿色版）")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => open_dashboard(app.clone()),
                    "toggle_pet" => {
                        if let Some(pet_win) = app.get_webview_window("pet") {
                            if pet_win.is_visible().unwrap_or(true) {
                                let _ = pet_win.hide();
                            } else {
                                let _ = pet_win.show();
                            }
                        }
                    }
                    "pomodoro" => {
                        let _ = app.emit("pet-command", "pomodoroToggle");
                    }
                    "dock" => {
                        let _ = app.emit("pet-command", "toggleDock");
                    }
                    "eat" => {
                        let _ = app.emit("pet-command", "eat");
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        open_dashboard(tray.app_handle().clone());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            // Unified 40Hz Global Cursor Gaze + Pixel-Accurate Transparent Click-Through Loop
            let app_handle = app.handle().clone();
            let hit_for_thread = hit.clone();
            thread::spawn(move || {
                let mut last_ignore = false;
                let mut last_pt = (i32::MIN, i32::MIN);
                loop {
                    thread::sleep(Duration::from_millis(25));
                    let Some((mx, my)) = win_cursor_pos() else {
                        continue;
                    };
                    let Some(pet_win) = app_handle.get_webview_window("pet") else {
                        continue;
                    };
                    let Ok(pos) = pet_win.outer_position() else {
                        continue;
                    };
                    let scale = pet_win.scale_factor().unwrap_or(1.0);

                    if (mx - last_pt.0).abs() > 1 || (my - last_pt.1).abs() > 1 {
                        last_pt = (mx, my);
                        let _ = app_handle.emit(
                            "global-cursor",
                            CursorPayload {
                                x: mx,
                                y: my,
                                win_x: pos.x,
                                win_y: pos.y,
                                scale,
                            },
                        );
                    }

                    let hz = hit_for_thread.lock().map(|g| *g).unwrap_or_default();
                    let lx = (mx - pos.x) as f64 / scale;
                    let ly = (my - pos.y) as f64 / scale;
                    let in_head = lx >= hz.x && lx <= hz.x + hz.w && ly >= hz.y && ly <= hz.y + hz.h;
                    let in_bubble = hz.bubble_open
                        && lx >= hz.bx
                        && lx <= hz.bx + hz.bw
                        && ly >= hz.by
                        && ly <= hz.by + hz.bh;
                    let should_ignore = !hz.dragging && !in_head && !in_bubble;
                    if should_ignore != last_ignore {
                        last_ignore = should_ignore;
                        let _ = pet_win.set_ignore_cursor_events(should_ignore);
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_work_area,
            set_pet_bounds,
            set_pet_position,
            update_hit_zone,
            open_dashboard,
            load_store,
            save_store,
            emit_pet_event,
            ai_chat_request,
            get_autostart,
            set_autostart
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
