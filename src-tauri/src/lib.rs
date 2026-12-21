#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // WebDAV 请求走 Rust，绕开 webview 的 CORS 限制
        .plugin(tauri_plugin_http::init())
        // 本地持久化（数据 / 设置 / 折叠状态）
        .plugin(tauri_plugin_store::Builder::default().build())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
