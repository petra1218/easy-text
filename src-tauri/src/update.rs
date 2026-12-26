// In-app update: check GitCode/GitHub releases, download the Windows NSIS
// setup.exe, run it silently, then quit so the installer can replace files.
//
// The installer URL is always re-resolved from our release APIs in Rust — the
// view never supplies a download URL to execute. Redirect targets may use
// GitHub/GitCode CDNs; the initial asset URL must point at this repo.

use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::panel::LABEL;

const GITHUB_LATEST: &str = "https://api.github.com/repos/petra1218/easy-text/releases/latest";
const GITCODE_LATEST: &str = "https://api.gitcode.com/api/v5/repos/petra1218/easy-text/releases/latest";
const GITCODE_LATEST_ALT: &str = "https://gitcode.com/api/v5/repos/petra1218/easy-text/releases/latest";
const RELEASES_PAGE: &str = "https://gitcode.com/petra1218/easy-text/releases";
const USER_AGENT: &str = "EText-Updater";
const PROGRESS_EVENT: &str = "oxide://update-progress";
const MAX_INSTALLER_BYTES: u64 = 200 * 1024 * 1024;
const REPO_PATH: &str = "petra1218/easy-text";

static APPLY_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    /// "upToDate" | "available" | "error"
    pub status: &'static str,
    pub current: String,
    pub latest: Option<String>,
    /// True when Windows can silent-install the latest setup.exe from our release.
    pub can_install: bool,
    /// Page to open when in-app install is unavailable.
    pub release_url: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub received: u64,
    pub total: u64,
}

#[derive(Deserialize)]
struct ReleaseJson {
    tag_name: Option<String>,
    html_url: Option<String>,
    assets: Option<Vec<AssetJson>>,
}

#[derive(Deserialize)]
struct AssetJson {
    name: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    browser_download_url: Option<String>,
}

fn http_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.error(std::io::Error::other("too many redirects"));
            }
            // CDN hosts are only OK as redirect targets after we started from a repo asset.
            if redirect_host_allowed(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error(std::io::Error::other("redirect host not allowed"))
            }
        }))
        .build()
        .map_err(|e| e.to_string())
}

fn fetch_release(client: &reqwest::blocking::Client, url: &str) -> Result<ReleaseJson, String> {
    let mut req = client.get(url);
    if url.contains("api.github.com") {
        req = req.header("Accept", "application/vnd.github+json");
    }
    let res = req.send().map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status()));
    }
    res.json().map_err(|e| e.to_string())
}

/// Prefer GitCode (domestic), fall back to GitHub.
fn fetch_latest_release(client: &reqwest::blocking::Client) -> Result<ReleaseJson, String> {
    let mut last_err = String::new();
    for url in [GITCODE_LATEST, GITCODE_LATEST_ALT, GITHUB_LATEST] {
        match fetch_release(client, url) {
            Ok(r) => return Ok(r),
            Err(e) => {
                eprintln!("[oxide] update check {url}: {e}");
                last_err = e;
            }
        }
    }
    Err(last_err)
}

/// "v1.10.2" → [1, 10, 2]
pub fn parse_version(text: &str) -> Option<[u32; 3]> {
    let t = text.trim().trim_start_matches('v').trim_start_matches('V');
    let mut parts = t.split('.');
    let a = parts.next()?.parse().ok()?;
    let b = parts.next()?.parse().ok()?;
    let c = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some([a, b, c])
}

/// Ok(true) when latest > current; Ok(false) when equal/older; Err when either side is junk.
pub fn compare_versions(latest: &str, current: &str) -> Result<bool, ()> {
    let a = parse_version(latest).ok_or(())?;
    let b = parse_version(current).ok_or(())?;
    Ok(a > b)
}

/// Pick the Windows NSIS installer from release assets.
fn setup_from_release(release: &ReleaseJson) -> Option<String> {
    let mut fallback: Option<String> = None;
    for asset in release.assets.as_deref().unwrap_or(&[]) {
        let name = asset.name.as_deref().unwrap_or("");
        let Some(url) = asset.browser_download_url.as_deref() else {
            continue;
        };
        if let Some(kind) = asset.kind.as_deref() {
            if kind != "attach" {
                continue;
            }
        }
        let lower = name.to_ascii_lowercase();
        if !lower.ends_with("setup.exe") {
            continue;
        }
        if !asset_url_allowed(url) {
            continue;
        }
        if lower.starts_with("etext_") {
            return Some(url.to_string());
        }
        if fallback.is_none() {
            fallback = Some(url.to_string());
        }
    }
    fallback
}

/// Initial asset URL: must be https and clearly under our repo paths.
pub fn asset_url_allowed(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();
    let repo = REPO_PATH;
    if host == "github.com" || host == "www.github.com" {
        // /petra1218/easy-text/releases/download/...
        return path.contains(&format!("/{repo}/releases/download/"));
    }
    if host == "gitcode.com" || host.ends_with(".gitcode.com") {
        // /petra1218/easy-text/... downloads ...
        return path.contains(&format!("/{repo}/")) && path.contains("download");
    }
    false
}

/// After the first hop, GitHub/GitCode CDNs are allowed.
fn redirect_host_allowed(url: &reqwest::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    host == "github.com"
        || host == "www.github.com"
        || host == "objects.githubusercontent.com"
        || host == "release-assets.githubusercontent.com"
        || host.ends_with(".githubusercontent.com")
        || host == "gitcode.com"
        || host.ends_with(".gitcode.com")
        || host == "api.gitcode.com"
}

pub fn check_for_update(current: &str) -> UpdateCheck {
    let current = current.trim().trim_start_matches('v').to_string();
    if parse_version(&current).is_none() {
        return UpdateCheck {
            status: "error",
            current,
            latest: None,
            can_install: false,
            release_url: Some(RELEASES_PAGE.into()),
            message: Some("当前版本号无效".into()),
        };
    }
    let client = match http_client() {
        Ok(c) => c,
        Err(e) => {
            return UpdateCheck {
                status: "error",
                current,
                latest: None,
                can_install: false,
                release_url: Some(RELEASES_PAGE.into()),
                message: Some(e),
            };
        }
    };
    let release = match fetch_latest_release(&client) {
        Ok(r) => r,
        Err(e) => {
            return UpdateCheck {
                status: "error",
                current,
                latest: None,
                can_install: false,
                release_url: Some(RELEASES_PAGE.into()),
                message: Some(e),
            };
        }
    };
    let tag = release.tag_name.clone().unwrap_or_default();
    let release_url = release
        .html_url
        .clone()
        .unwrap_or_else(|| RELEASES_PAGE.to_string());
    let newer = match compare_versions(&tag, &current) {
        Ok(v) => v,
        Err(()) => {
            return UpdateCheck {
                status: "error",
                current,
                latest: Some(tag),
                can_install: false,
                release_url: Some(release_url),
                message: Some("远端版本号无效".into()),
            };
        }
    };
    if !newer {
        return UpdateCheck {
            status: "upToDate",
            current,
            latest: Some(tag.trim_start_matches('v').to_string()),
            can_install: false,
            release_url: Some(release_url),
            message: None,
        };
    }
    let download_url = setup_from_release(&release);
    let can_install = cfg!(windows) && download_url.is_some();
    UpdateCheck {
        status: "available",
        current,
        latest: Some(tag.trim_start_matches('v').to_string()),
        can_install,
        release_url: Some(release_url),
        message: None,
    }
}

fn emit_progress(app: &AppHandle, received: u64, total: u64) {
    let _ = app.emit_to(LABEL, PROGRESS_EVENT, UpdateProgress { received, total });
}

fn download_to(app: &AppHandle, client: &reqwest::blocking::Client, url: &str, dest: &Path) -> Result<(), String> {
    if !asset_url_allowed(url) {
        return Err("下载地址不受信任".into());
    }
    let mut res = client.get(url).send().map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("下载失败 HTTP {}", res.status()));
    }
    let total = res.content_length().unwrap_or(0);
    if total > MAX_INSTALLER_BYTES {
        return Err("安装包过大".into());
    }
    let mut file = File::create(dest).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 64 * 1024];
    let mut received: u64 = 0;
    let mut last_emit = 0u64;
    loop {
        let n = res.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        received = received.saturating_add(n as u64);
        if received > MAX_INSTALLER_BYTES {
            let _ = std::fs::remove_file(dest);
            return Err("安装包过大".into());
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        if received.saturating_sub(last_emit) >= 256 * 1024 || (total > 0 && received >= total) {
            emit_progress(app, received, total);
            last_emit = received;
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    emit_progress(app, received, if total > 0 { total } else { received });
    if received == 0 {
        let _ = std::fs::remove_file(dest);
        return Err("下载内容为空".into());
    }
    Ok(())
}

fn unique_installer_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().temp_dir().map_err(|e| e.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Ok(dir.join(format!("EText-update-{stamp}.exe")))
}

#[cfg(windows)]
fn spawn_silent_installer(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
    const DETACHED_PROCESS: u32 = 0x00000008;
    // Tauri's NSIS script: /S silent, /R relaunch after install, /UPDATE update
    // mode (skips some first-run UI). Without /R the app stays quit.
    Command::new(path)
        .args(["/S", "/R", "/UPDATE"])
        .creation_flags(CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS)
        .spawn()
        .map_err(|e| format!("无法启动安装程序: {e}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn spawn_silent_installer(_path: &Path) -> Result<(), String> {
    Err("当前系统不支持应用内安装".into())
}

/// Re-resolve the latest setup.exe from our releases, download, silent-install, quit.
pub fn download_and_install(app: &AppHandle) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("当前系统不支持应用内安装".into());
    }
    if APPLY_IN_FLIGHT
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("正在更新中".into());
    }
    let result = (|| {
        let client = http_client()?;
        let release = fetch_latest_release(&client)?;
        let url = setup_from_release(&release).ok_or_else(|| "未找到安装包".to_string())?;
        let path = unique_installer_path(app)?;
        emit_progress(app, 0, 0);
        download_to(app, &client, &url, &path)?;
        spawn_silent_installer(&path)?;
        crate::request_quit(app);
        Ok(())
    })();
    if result.is_err() {
        APPLY_IN_FLIGHT.store(false, Ordering::SeqCst);
    }
    // On success we are quitting — leave the flag set.
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_compare() {
        assert_eq!(compare_versions("1.0.3", "1.0.2"), Ok(true));
        assert_eq!(compare_versions("v1.1.0", "1.0.9"), Ok(true));
        assert_eq!(compare_versions("1.0.2", "1.0.2"), Ok(false));
        assert_eq!(compare_versions("1.0.1", "1.0.2"), Ok(false));
        assert!(compare_versions("nope", "1.0.2").is_err());
        assert!(compare_versions("1.0.2", "nope").is_err());
    }

    #[test]
    fn asset_url_pinned_to_repo() {
        assert!(asset_url_allowed(
            "https://github.com/petra1218/easy-text/releases/download/v1.0.3/EText_1.0.3_x64-setup.exe"
        ));
        assert!(asset_url_allowed(
            "https://gitcode.com/petra1218/easy-text/-/releases/v1.0.3/downloads/EText_1.0.3_x64-setup.exe"
        ));
        assert!(!asset_url_allowed(
            "https://github.com/other/repo/releases/download/v1/setup.exe"
        ));
        assert!(!asset_url_allowed(
            "https://raw.githubusercontent.com/petra1218/easy-text/main/setup.exe"
        ));
        assert!(!asset_url_allowed("http://github.com/petra1218/easy-text/releases/download/v1/x.exe"));
    }
}
