/// Show the actual window-manager menu on Windows. Other platforms use a
/// portable native popup with the same window operations in the frontend.
#[tauri::command]
pub async fn window_system_menu(
    window: tauri::WebviewWindow,
    x: f64,
    y: f64,
) -> Result<bool, String> {
    if window.label() != "main" || !x.is_finite() || !y.is_finite() {
        return Err("Invalid window menu request".into());
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::*;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        let origin = window.inner_position().map_err(|e| e.to_string())?;
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let (send, receive) = tokio::sync::oneshot::channel();
        window
            .run_on_main_thread(move || {
                // Native popup placement observes the monitor work area and DPI.
                unsafe {
                    let hwnd = hwnd as windows_sys::Win32::Foundation::HWND;
                    let menu = GetSystemMenu(hwnd, 0);
                    if menu.is_null() {
                        let _ = send.send(false);
                        return;
                    }
                    let maximized = IsZoomed(hwnd) != 0;
                    for (command, enabled) in [
                        (SC_RESTORE, maximized),
                        (SC_MOVE, !maximized),
                        (SC_SIZE, !maximized),
                        (SC_MAXIMIZE, !maximized),
                    ] {
                        EnableMenuItem(
                            menu,
                            command,
                            MF_BYCOMMAND | if enabled { MF_ENABLED } else { MF_GRAYED },
                        );
                    }
                    let command = TrackPopupMenu(
                        menu,
                        TPM_RETURNCMD | TPM_RIGHTBUTTON,
                        origin.x.saturating_add((x * scale).round() as i32),
                        origin.y.saturating_add((y * scale).round() as i32),
                        0,
                        hwnd,
                        std::ptr::null(),
                    );
                    if command != 0 {
                        PostMessageW(hwnd, WM_SYSCOMMAND, command as usize, 0);
                    }
                    let _ = send.send(true);
                }
            })
            .map_err(|e| e.to_string())?;
        receive.await.map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    Ok(false)
}
