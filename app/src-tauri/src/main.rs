// ExoClaw Tauri App — macOS native wrapper for OpenFang + ExoClaw skills
// Manages the OpenFang daemon lifecycle and provides a dashboard UI.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::{Manager, State};

struct OpenFangProcess(Mutex<Option<Child>>);

#[tauri::command]
fn start_daemon(state: State<OpenFangProcess>) -> Result<String, String> {
    let mut proc = state.0.lock().map_err(|e| e.to_string())?;
    if proc.is_some() {
        return Ok("Already running".to_string());
    }

    let home = std::env::var("HOME").unwrap_or_default();
    let openfang_bin = format!("{}/.openfang/bin/openfang", home);

    match Command::new(&openfang_bin)
        .args(["start", "--background"])
        .spawn()
    {
        Ok(child) => {
            *proc = Some(child);
            Ok("OpenFang daemon started".to_string())
        }
        Err(e) => Err(format!("Failed to start OpenFang: {}", e)),
    }
}

#[tauri::command]
fn stop_daemon(state: State<OpenFangProcess>) -> Result<String, String> {
    let mut proc = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut child) = *proc {
        let _ = child.kill();
        *proc = None;
        Ok("OpenFang daemon stopped".to_string())
    } else {
        Ok("Not running".to_string())
    }
}

#[tauri::command]
fn get_status() -> Result<serde_json::Value, String> {
    // Check if OpenFang is running by probing its API
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;

    match client.get("http://localhost:50051/health").send() {
        Ok(resp) => Ok(serde_json::json!({
            "daemon": "running",
            "status": resp.status().as_u16(),
        })),
        Err(_) => Ok(serde_json::json!({
            "daemon": "stopped",
        })),
    }
}

#[tauri::command]
fn get_cluster_status() -> Result<serde_json::Value, String> {
    let exo_api = std::env::var("EXO_API").unwrap_or_else(|_| "http://localhost:52415".to_string());

    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;

    match client.get(format!("{}/v1/models", exo_api)).send() {
        Ok(resp) => {
            let body: serde_json::Value = resp.json().map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "online": true,
                "models": body.get("data"),
            }))
        }
        Err(_) => Ok(serde_json::json!({
            "online": false,
        })),
    }
}

fn main() {
    tauri::Builder::default()
        .manage(OpenFangProcess(Mutex::new(None)))
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            start_daemon,
            stop_daemon,
            get_status,
            get_cluster_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ExoClaw");
}
