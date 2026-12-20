// The shell only opens a window on the web build. All logic lives in the
// Effect UI client and the server; the shell adds nothing of its own.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("failed to start Farstep");
}
