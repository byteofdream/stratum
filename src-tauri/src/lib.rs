//! STRATUM backend entry point.

mod commands;
mod error;
mod filesystem;
mod git;
mod search;
mod storage;
mod terminal;
mod window_state;
mod workspace;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let storage = storage::Storage::init(app.handle())?;
            let config_dir = storage.config_dir().to_path_buf();
            app.manage(storage);
            app.manage(terminal::TerminalManager::default());

            if let Some(window) = app.get_webview_window("main") {
                window_state::restore_and_show(&window, &config_dir);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_directory,
            commands::list_workspace_files,
            commands::read_file,
            commands::write_file,
            commands::create_file,
            commands::create_dir,
            commands::rename_path,
            commands::delete_path,
            commands::copy_path,
            commands::move_path,
            commands::read_file_base64,
            commands::workspace_open,
            commands::workspace_save,
            commands::create_project,
            commands::load_app_config,
            commands::save_app_config,
            commands::recent_projects_list,
            commands::recent_projects_touch,
            commands::recent_projects_remove,
            commands::recent_projects_pin,
            commands::recent_files_add,
            commands::recent_files_list,
            commands::search_project,
            commands::replace_in_files,
            commands::git_status,
            commands::terminal_shells,
            commands::terminal_create,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_kill,
            commands::terminal_kill_all,
            commands::save_window_state,
            commands::app_info,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build the STRATUM application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            terminal::shutdown(app_handle);
        }
    });
}
