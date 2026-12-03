#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[tauri::command]
fn report(line: String) {
    println!("[js] {line}");
}

#[tauri::command]
fn quit(app: tauri::AppHandle) {
    println!("[rs] quit");
    app.exit(0);
}

fn main() {
    println!("[rs] start");
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![report, quit])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
