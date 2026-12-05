//! System tray: keeps the global hotkey alive when the window is hidden and
//! offers Show / Quick capture / Quit.

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Runtime,
};

use crate::show_main;

pub fn exists<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.tray_by_id("main").is_some()
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Open QuickTree", true, None::<&str>)?;
    let capture = MenuItem::with_id(app, "capture", "Quick capture", true, Some("Alt+Q"))?;
    let quit = MenuItem::with_id(app, "quit", "Quit QuickTree", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &capture, &sep, &quit])?;

    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| tauri::Error::AssetNotFound("default window icon".into()))?;

    TrayIconBuilder::with_id("main")
        .icon(icon)
        .tooltip("QuickTree")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "capture" => {
                show_main(app);
                let _ = app.emit("quick-capture", ());
            }
            "quit" => crate::quit(app, "tray Quit"),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
