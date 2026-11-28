//! The work behind the buttons. Everything here runs on a background thread and
//! reports back to the window through `Reporter`.

use crate::discord::{self, Install, InjectOutcome};
use eframe::egui;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[allow(dead_code)]
const DOWNLOAD_PAGE: &str = "https://gofile.io/d/8z6IsHTF";
pub const DEFAULT_REPO_URL: &str = "https://git.testcord.dev/testcord-devs/testcord.git";
pub const DEFAULT_BRANCH: &str = "dev2";
pub const BRANCHES: [&str; 4] = ["dev2", "main", "dev", "x2b"];
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const WINGET_NO_UPGRADE_EXIT: i32 = -1978335189; // 0x8A15002B
const WINGET_ALREADY_INSTALLED_EXIT: i32 = -1978335135; // 0x8A150061
/// Discord's disposable caches. Logins live elsewhere, so clearing these is safe.
const DISCORD_CACHES: [&str; 3] = ["Cache", "Code Cache", "GPUCache"];

static EXTRA_PATH_DIRS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

pub enum Msg {
    Log(String),
    Status(String),
    Progress(f32),
    /// True while waiting on the browser download, the one step that can be cancelled.
    #[allow(dead_code)]
    Waiting(bool),
    Done,
}

#[derive(Clone)]
pub struct Reporter {
    tx: Sender<Msg>,
    ctx: egui::Context,
}

impl Reporter {
    pub fn new(tx: Sender<Msg>, ctx: egui::Context) -> Self {
        Self { tx, ctx }
    }
    fn send(&self, msg: Msg) {
        let _ = self.tx.send(msg);
        self.ctx.request_repaint();
    }
    pub fn log(&self, text: impl Into<String>) {
        self.send(Msg::Log(text.into()));
    }
    pub fn status(&self, text: &str) {
        self.send(Msg::Status(text.to_string()));
    }
    pub fn progress(&self, value: f32) {
        self.send(Msg::Progress(value));
    }
    #[allow(dead_code)]
    fn waiting(&self, value: bool) {
        self.send(Msg::Waiting(value));
    }
    pub fn done(&self) {
        self.send(Msg::Done);
    }
}

pub struct Paths {
    /// Holds the unpacked bundle, the managed source copy and manager state.
    pub base: PathBuf,
    pub local_app_data: PathBuf,
    pub app_data: PathBuf,
    #[allow(dead_code)]
    pub downloads: PathBuf,
}

impl Paths {
    pub fn from_env() -> Result<Self, String> {
        let var = |name: &str| {
            std::env::var_os(name)
                .map(PathBuf::from)
                .ok_or_else(|| format!("{name} is not set"))
        };
        let local_app_data = var("LOCALAPPDATA")?;
        Ok(Self {
            base: local_app_data.join("TestCordManager"),
            local_app_data,
            app_data: var("APPDATA")?,
            downloads: var("USERPROFILE")?.join("Downloads"),
        })
    }
}

pub fn normalize_branch(branch: &str) -> &str {
    let trimmed = branch.trim();
    if trimmed.is_empty() { DEFAULT_BRANCH } else { trimmed }
}

pub fn saved_branch(base: &Path) -> Option<String> {
    let saved = fs::read_to_string(base.join("branch.txt")).ok()?;
    let saved = saved.trim();
    if BRANCHES.contains(&saved) {
        Some(saved.to_string())
    } else {
        None
    }
}

/// Download / resolve source, build, inject.
pub fn install(r: &Reporter, paths: &Paths, target: &str, source_arg: &str, branch: &str, cancel: &AtomicBool) -> Result<(), String> {
    let branch = normalize_branch(branch);
    check_tools(r)?;
    let source = resolve_source(r, paths, source_arg, branch, cancel)?;
    let patcher = build_with_retry(r, &paths.base, &source, branch)?;
    let install = ensure_discord(r, paths, target, false)?;
    stop_discord(r, &install);
    inject_and_launch(r, paths, &install, &patcher, &source, branch, true)
}

/// A failed build is often a damaged copy or half-installed dependencies, so try
/// once more from a clean copy before giving up.
fn build_with_retry(r: &Reporter, base: &Path, source: &str, branch: &str) -> Result<PathBuf, String> {
    sync_and_build(r, base, source, branch).or_else(|e| {
        r.log(format!("{e}. Retrying from a clean copy..."));
        let _ = fs::remove_file(base.join("built-commit"));
        let _ = fs::remove_dir_all(base.join("TestCord"));
        sync_and_build(r, base, source, branch)
    })
}

/// Returns a usable Discord, reinstalling it if it's missing or its original app
/// file is gone. Login data lives in AppData\Roaming, which this doesn't touch.
fn ensure_discord(r: &Reporter, paths: &Paths, target: &str, force: bool) -> Result<Install, String> {
    if !force {
        if let Ok(install) = find_install(paths, target) {
            if discord::has_original(&install.resources) {
                return Ok(install);
            }
        }
    }
    let channel = match target {
        "Discord" => "stable",
        "Discord Canary" => "canary",
        "Discord PTB" => "ptb",
        _ => return Err(format!("{target} can't be reinstalled automatically.")),
    };

    r.status("Reinstalling Discord...");
    r.log(format!("{target} needs a clean reinstall. Your login and settings are kept."));
    // Download and verify first, so a network problem leaves the current install alone.
    let setup = paths.base.join("DiscordSetup.exe");
    fs::create_dir_all(&paths.base).map_err(|e| format!("Creating {}: {e}", paths.base.display()))?;
    download_installer(r, channel, &setup)?;
    verify_discord_signature(&setup)?;
    r.log("Installer signature verified.");

    let root = paths.local_app_data.join(target.replace(' ', ""));
    let mut last_log = String::new();
    for attempt in 1..=2 {
        clear_old_install(r, paths, &root);
        r.log(format!("Running Discord's installer (attempt {attempt} of 2). If a failure window appears, close it."));
        if run_installer(paths, target, &setup)? {
            // Let the installer finish writing and settle before patching it.
            std::thread::sleep(Duration::from_secs(10));
            let _ = fs::remove_file(&setup);
            r.log(format!("{target} reinstalled."));
            return find_install(paths, target);
        }
        last_log = installer_log_tail(paths, &root);
    }
    r.log("Discord's installer log:");
    for line in last_log.lines() {
        r.log(line.to_string());
    }
    Err("Discord's installer failed twice. Its log is above.".into())
}

/// Stops everything running from the old install and removes its program files, so
/// the installer starts clean. Logins and settings live in Roaming, not here.
fn clear_old_install(r: &Reporter, paths: &Paths, root: &Path) {
    r.log("Clearing the old install...");
    stop_processes_under(root);
    let update = root.join("Update.exe");
    if update.is_file() {
        let _ = command(&update.to_string_lossy(), &["--uninstall", "-s"], Path::new(".")).status();
    }
    let mut removed = !root.exists();
    for _ in 0..15 {
        if removed {
            break;
        }
        stop_processes_under(root);
        removed = fs::remove_dir_all(root).is_ok() || !root.exists();
        if !removed {
            std::thread::sleep(Duration::from_secs(1));
        }
    }
    if !removed {
        r.log(format!("Couldn't fully remove {}, something still has it open.", root.display()));
    }
    let _ = fs::remove_dir_all(paths.local_app_data.join("SquirrelTemp"));
}

/// Only processes inside this folder, so other apps' Update.exe are left alone.
fn stop_processes_under(root: &Path) {
    let script = format!(
        "$r='{}\\*'; Get-Process | Where-Object {{ $_.Path -like $r }} | Stop-Process -Force -ErrorAction SilentlyContinue",
        root.to_string_lossy().replace('\'', "''")
    );
    let _ = command("powershell", &["-NoProfile", "-Command", &script], Path::new("."))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Runs the installer and reports whether a usable Discord appeared. A failed install
/// holds its error window open, so a run that goes on too long counts as failed.
fn run_installer(paths: &Paths, target: &str, setup: &Path) -> Result<bool, String> {
    let folder = target.replace(' ', "");
    let root = paths.local_app_data.join(&folder);
    let exe = find_exe(target);
    let mut child = command(&setup.to_string_lossy(), &["-s"], Path::new("."))
        .spawn()
        .map_err(|e| format!("Starting the Discord installer: {e}"))?;
    let installed = || find_install(paths, target).ok().filter(|i| discord::has_original(&i.resources));

    let started = Instant::now();
    let mut exited_at: Option<Instant> = None;
    while installed().is_none() {
        std::thread::sleep(Duration::from_secs(2));
        if exited_at.is_none() && child.try_wait().ok().flatten().is_some() {
            exited_at = Some(Instant::now());
        }
        let grace_over = exited_at.is_some_and(|at| at.elapsed() > Duration::from_secs(20));
        if grace_over || started.elapsed() > Duration::from_secs(180) {
            let _ = child.kill();
            return Ok(false);
        }
    }
    let settle = Instant::now();
    while child.try_wait().ok().flatten().is_none() && settle.elapsed() < Duration::from_secs(30) {
        std::thread::sleep(Duration::from_secs(1));
    }
    let _ = child.kill();
    stop_processes_under(&root);
    std::thread::sleep(Duration::from_secs(2));

    // A fresh install has an empty updater database, so Discord tries to install the
    // version it's already running from and stops with InconsistentInstallerState.
    // Running from a lower-numbered folder turns that into a normal upgrade.
    let Some(install) = installed() else { return Ok(false) };
    let Some(current) = install.resources.parent().map(Path::to_path_buf) else { return Ok(false) };
    let Some(older) = current.file_name().and_then(|n| older_folder_name(&n.to_string_lossy())) else { return Ok(false) };
    let older = root.join(older);
    if older.exists() {
        fs::remove_dir_all(&older).map_err(|e| format!("Clearing {}: {e}", older.display()))?;
    }
    fs::rename(&current, &older).map_err(|e| format!("Preparing Discord's first update: {e}"))?;
    let _ = fs::remove_file(root.join("installer.db"));

    let logs = updater_logs(paths, target);
    let before = latest_sessions(&logs);
    let launch = || command(&older.join(&exe).to_string_lossy(), &[], Path::new(".")).spawn();
    launch().map_err(|e| format!("Starting Discord: {e}"))?;

    let started = Instant::now();
    let mut last_launch = Instant::now();
    while started.elapsed() < Duration::from_secs(300) {
        std::thread::sleep(Duration::from_secs(2));
        let upgraded = installed().is_some_and(|i| !i.resources.starts_with(&older));
        if upgraded && new_session_finished(&logs, &before) {
            return Ok(true);
        }
        // If it closed partway, the upgrade only continues on the next launch.
        if last_launch.elapsed() > Duration::from_secs(30) && !is_running(&exe) {
            let _ = command(&root.join("Update.exe").to_string_lossy(), &["--processStart", &exe], Path::new(".")).spawn();
            last_launch = Instant::now();
        }
    }
    Ok(false)
}

/// `app-1.0.9267` becomes `app-1.0.9266`.
fn older_folder_name(name: &str) -> Option<String> {
    let (prefix, last) = name.rsplit_once('.')?;
    let last: u32 = last.parse().ok()?;
    Some(format!("{prefix}.{}", last.checked_sub(1)?))
}

fn find_exe(target: &str) -> String {
    discord::BRANCHES
        .iter()
        .find(|(label, _)| *label == target)
        .map_or("Discord.exe", |(_, exe)| *exe)
        .to_string()
}

fn is_running(exe: &str) -> bool {
    capture("tasklist", &["/FI", &format!("IMAGENAME eq {exe}"), "/NH"], Path::new("."))
        .is_ok_and(|output| output.to_lowercase().contains(&exe.to_lowercase()))
}

/// Discord logs here on its very first run, then under Roaming.
fn updater_logs(paths: &Paths, target: &str) -> [PathBuf; 2] {
    let folder = target.replace(' ', "");
    [
        paths.local_app_data.join(&folder).join("Discord_updater_rCURRENT.log"),
        paths.app_data.join(folder.to_lowercase()).join(r"logs\Discord_updater_rCURRENT.log"),
    ]
}

/// The most recent launch recorded in a log, as its start line (which includes a
/// timestamp), and whether it reached the updater's final cleanup step.
fn latest_session(log: &Path) -> Option<(String, bool)> {
    let bytes = fs::read(log).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut session = None;
    for line in text.lines() {
        if line.contains("Starting updater main thread") {
            session = Some((line.to_string(), false));
        } else if line.contains("received command") && line.contains("CollectGarbage") {
            if let Some((_, finished)) = session.as_mut() {
                *finished = true;
            }
        }
    }
    session
}

fn latest_sessions(logs: &[PathBuf; 2]) -> [Option<String>; 2] {
    [0, 1].map(|i| latest_session(&logs[i]).map(|(start, _)| start))
}

/// Whether a launch newer than `before` has finished its update check.
fn new_session_finished(logs: &[PathBuf; 2], before: &[Option<String>; 2]) -> bool {
    (0..2).any(|i| {
        latest_session(&logs[i]).is_some_and(|(start, finished)| finished && before[i].as_ref() != Some(&start))
    })
}

/// A healthy Discord gets through its update check in seconds. The window allows for
/// slow networks, and a broken updater never gets there.
fn wait_for_healthy_start(logs: &[PathBuf; 2], before: &[Option<String>; 2]) -> bool {
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(90) {
        if new_session_finished(logs, before) {
            return true;
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    false
}

fn installer_log_tail(paths: &Paths, root: &Path) -> String {
    for log in [paths.local_app_data.join(r"SquirrelTemp\SquirrelSetup.log"), root.join("SquirrelSetup.log")] {
        if let Ok(bytes) = fs::read(&log) {
            let text = String::from_utf8_lossy(&bytes);
            let lines: Vec<&str> = text.lines().collect();
            return lines[lines.len().saturating_sub(15)..].join("\n");
        }
    }
    "(no installer log found)".into()
}

fn download_installer(r: &Reporter, channel: &str, setup: &Path) -> Result<(), String> {
    let url = format!("https://discord.com/api/downloads/distributions/app/installers/latest?channel={channel}&platform=win&arch=x64");
    let out = setup.to_string_lossy();
    if run(r, "curl.exe", &["-fsSL", "-o", &out, &url], Path::new(".")).is_ok() {
        return Ok(());
    }
    // This Windows may lack curl, so fall back to PowerShell.
    let script = format!("Invoke-WebRequest -UseBasicParsing -Uri '{url}' -OutFile '{}'", out.replace('\'', "''"));
    run(r, "powershell", &["-NoProfile", "-Command", &script], Path::new("."))
}

fn verify_discord_signature(file: &Path) -> Result<(), String> {
    let script = format!(
        "$s=Get-AuthenticodeSignature -LiteralPath '{}'; \"$($s.Status)|$($s.SignerCertificate.Subject)\"",
        file.to_string_lossy().replace('\'', "''")
    );
    let result = capture("powershell", &["-NoProfile", "-Command", &script], Path::new("."))?;
    if result.starts_with("Valid|") && result.contains("Discord") {
        Ok(())
    } else {
        Err(format!("The downloaded Discord installer failed its signature check ({result}), so it wasn't run."))
    }
}

/// Puts Discord back to stock, then rebuilds and re-injects from scratch using the
/// bundle already on disk. It only asks for a new download if there isn't one.
pub fn fix_install(r: &Reporter, paths: &Paths, target: &str, source_arg: &str, branch: &str, cancel: &AtomicBool) -> Result<(), String> {
    let branch = normalize_branch(branch);
    check_tools(r)?;
    // Always a clean reinstall: Discord's updater can be broken even when its files look fine.
    let install = ensure_discord(r, paths, target, true)?;
    stop_discord(r, &install);

    r.status("Repairing Discord...");
    discord::restore_stock(&install.resources)?;
    r.log("Discord restored to its original app file.");
    let cache_root = paths.app_data.join(install.label.replace(' ', "").to_lowercase());
    for name in DISCORD_CACHES {
        let _ = fs::remove_dir_all(cache_root.join(name));
    }
    r.log("Cleared Discord's caches.");

    let _ = fs::remove_file(paths.base.join("built-commit"));
    let repo = paths.base.join("TestCord");
    if repo.exists() {
        fs::remove_dir_all(&repo).map_err(|e| format!("Removing old build: {e}"))?;
    }
    r.log("Removed the old build.");
    r.progress(0.1);

    // Discord is stock from here on, so reopen it if the rebuild can't finish.
    let rebuilt = (|| {
        let source = match saved_source(&paths.base) {
            Some(source) => source,
            None => resolve_source(r, paths, source_arg, branch, cancel)?,
        };
        build_with_retry(r, &paths.base, &source, branch).map(|patcher| (patcher, source))
    })();
    match rebuilt {
        Ok((patcher, source)) => inject_and_launch(r, paths, &install, &patcher, &source, branch, false),
        Err(e) => {
            r.log("The rebuild failed, so Discord stays stock for now.");
            launch_discord(r, &install);
            Err(e)
        }
    }
}

pub fn uninject(r: &Reporter, paths: &Paths, target: &str) -> Result<(), String> {
    r.status("Uninjecting...");
    let install = find_install(paths, target)?;
    stop_discord(r, &install);
    let result = discord::uninject(&install.resources);
    launch_discord(r, &install);
    result?;
    r.log("Original app.asar restored.");
    r.progress(1.0);
    r.status("Uninjected");
    r.log("SUCCESS: TestCord has been removed from Discord.");
    Ok(())
}

pub fn transfer(r: &Reporter, paths: &Paths, target: &str) -> Result<(), String> {
    r.status("Transferring...");
    if let Ok(install) = find_install(paths, target) {
        stop_discord(r, &install);
    }
    let name = migrate_settings(r, &paths.app_data)?;
    r.progress(1.0);
    r.status("Transfer Complete");
    r.log(format!("SUCCESS: Migrated from {name}. You may now launch Discord."));
    Ok(())
}

fn inject_and_launch(r: &Reporter, paths: &Paths, install: &Install, patcher: &Path, source: &str, branch: &str, can_repair: bool) -> Result<(), String> {
    r.status("Injecting...");
    r.progress(0.9);
    r.log(format!("Target: {} ({})", install.label, install.resources.display()));
    match discord::inject(&install.resources, patcher) {
        Ok(InjectOutcome::Injected) => r.log("Hook installed. Original saved as _app.asar."),
        Ok(InjectOutcome::Repointed) => r.log("Already hooked. Updated it to the new build."),
        Err(e) => {
            launch_discord(r, install);
            return Err(e);
        }
    }
    let _ = fs::write(paths.base.join("source.txt"), source);
    let _ = fs::write(paths.base.join("branch.txt"), branch);

    let logs = updater_logs(paths, &install.label);
    let before = latest_sessions(&logs);
    launch_discord(r, install);
    r.status("Checking Discord...");
    if !wait_for_healthy_start(&logs, &before) {
        if !can_repair {
            return Err("Discord still won't start properly after a clean reinstall.".into());
        }
        r.log("Discord's updater didn't start properly. Repairing it with a clean reinstall...");
        let fresh = ensure_discord(r, paths, &install.label, true)?;
        stop_discord(r, &fresh);
        return inject_and_launch(r, paths, &fresh, patcher, source, branch, false);
    }
    r.log("Discord started properly.");
    r.progress(1.0);
    r.status("Installed");
    r.log("SUCCESS: TestCord is built and injected.");
    r.log("If Discord sticks on \"Starting...\", press UNINJECT to go back to stock.");
    Ok(())
}

pub fn is_remote_git(source: &str) -> bool {
    let s = source.trim();
    let lower = s.to_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("git://")
        || lower.starts_with("ssh://")
        || lower.starts_with("git@")
}

pub fn is_remote_zip(source: &str) -> bool {
    let s = source.trim();
    let lower = s.to_lowercase();
    let is_url = lower.starts_with("http://") || lower.starts_with("https://");
    is_url && (lower.ends_with(".zip") || lower.contains(".zip?") || lower.contains(".zip#"))
}

pub fn saved_source(base: &Path) -> Option<String> {
    let saved = fs::read_to_string(base.join("source.txt")).ok()?;
    let saved = saved.trim().to_string();
    if saved.is_empty() {
        return None;
    }
    if Path::new(&saved).join(".git").exists() || is_remote_git(&saved) {
        Some(saved)
    } else {
        None
    }
}

/// Resolves user input into a usable local directory or Git source.
/// - If a local .zip path: unpacks it and returns the project root.
/// - If a remote .zip link: downloads it, unpacks it, and returns the project root.
/// - If a local directory: verifies it contains .git or package.json, snapshots if needed, and returns it.
/// - If a remote Git URL: returns the URL so git can fetch/clone from it.
pub fn resolve_source(r: &Reporter, paths: &Paths, source_arg: &str, branch: &str, cancel: &AtomicBool) -> Result<String, String> {
    let branch = normalize_branch(branch);
    let input = source_arg.trim();
    if input.is_empty() {
        return Err("No source provided. Please enter a .git repository URL or a .zip link / path.".into());
    }

    // 1. Local file or directory
    let local = Path::new(input);
    if local.is_file() {
        if input.to_lowercase().ends_with(".zip") {
            r.status("Unpacking local ZIP...");
            r.log(format!("Using local ZIP archive: {}", local.display()));
            let root = unpack_bundle(r, &paths.base, local, branch)?;
            r.progress(0.2);
            return Ok(root);
        } else {
            return Err(format!("File '{}' is not a .zip archive.", input));
        }
    }
    if local.is_dir() {
        r.status("Using local folder...");
        r.log(format!("Using local folder: {}", local.display()));
        let root = find_project_root(local).unwrap_or_else(|| local.to_path_buf());
        if !root.join(".git").exists() {
            r.log("Local directory has no Git data, taking a snapshot...");
            let _ = run(r, "git", &["init", "-b", branch], &root);
            let _ = run(r, "git", &["add", "-A"], &root);
            let _ = run(
                r,
                "git",
                &["-c", "user.name=TestCord Manager", "-c", "user.email=manager@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "Local snapshot"],
                &root,
            );
        }
        return Ok(root.to_string_lossy().into_owned());
    }

    // 2. Remote ZIP URL
    if is_remote_zip(input) {
        r.status("Downloading ZIP...");
        r.log(format!("Downloading .zip from {input}..."));
        fs::create_dir_all(&paths.base).map_err(|e| format!("Creating {}: {e}", paths.base.display()))?;
        let target_zip = paths.base.join("download.zip");
        download_file(r, input, &target_zip, cancel)?;
        r.progress(0.15);
        r.status("Unpacking ZIP...");
        let root = unpack_bundle(r, &paths.base, &target_zip, branch)?;
        r.progress(0.2);
        return Ok(root);
    }

    // 3. Remote Git repository URL
    if is_remote_git(input) || input.ends_with(".git") {
        r.status("Targeting Git repository...");
        r.log(format!("Using Git repository: {input}"));
        return Ok(input.to_string());
    }

    // 4. Local path that does not exist
    if input.contains('\\') || input.contains('/') {
        return Err(format!("Path does not exist: {input}"));
    }

    // Default fallback: assume Git repository identifier or URL
    r.log(format!("Assuming Git repository: {input}"));
    Ok(input.to_string())
}

fn download_file(r: &Reporter, url: &str, dest: &Path, cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("Cancelled.".into());
    }
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    let out = dest.to_string_lossy();
    let curl_res = run(r, "curl.exe", &["-fsSL", "-o", &out, url], Path::new("."));
    if curl_res.is_err() {
        r.log("curl failed or missing, trying PowerShell Invoke-WebRequest...");
        let script = format!(
            "Invoke-WebRequest -UseBasicParsing -Uri '{}' -OutFile '{}'",
            url.replace('\'', "''"),
            out.replace('\'', "''")
        );
        run(r, "powershell", &["-NoProfile", "-Command", &script], Path::new("."))?;
    }

    let meta = fs::metadata(dest).map_err(|e| format!("Verifying download: {e}"))?;
    if meta.len() == 0 {
        return Err("Downloaded file is empty (0 bytes). Check that the link is valid and publicly downloadable.".into());
    }
    r.log(format!("Downloaded successfully ({:.2} MB).", meta.len() as f64 / 1_048_576.0));
    Ok(())
}

/// Opens the download page, waits for the zip the user downloads, and unpacks it.
#[allow(dead_code)]
fn download_source(r: &Reporter, paths: &Paths, branch: &str, cancel: &AtomicBool) -> Result<String, String> {
    let zip = wait_for_browser_download(r, &paths.downloads, cancel)?;
    r.progress(0.15);
    r.status("Unpacking...");
    r.log(format!("Using {}", zip.display()));
    let source = unpack_bundle(r, &paths.base, &zip, branch)?;
    r.progress(0.2);
    Ok(source)
}

#[allow(dead_code)]
fn wait_for_browser_download(r: &Reporter, downloads: &Path, cancel: &AtomicBool) -> Result<PathBuf, String> {
    let since = SystemTime::now();
    r.status("Waiting for download...");
    r.log(format!("Opening {DOWNLOAD_PAGE}"));
    r.log(format!("Click Download on the page. Watching {} for the zip...", downloads.display()));
    let opened = command("rundll32", &["url.dll,FileProtocolHandler", DOWNLOAD_PAGE], Path::new(".")).spawn();
    if let Err(e) = opened {
        r.log(format!("Couldn't open the browser ({e}). Go to the link above yourself."));
    }

    r.waiting(true);
    let result = wait_for_zip(downloads, since, cancel);
    r.waiting(false);
    result
}

fn wait_for_zip(downloads: &Path, since: SystemTime, cancel: &AtomicBool) -> Result<PathBuf, String> {
    let started = Instant::now();
    let mut last_seen: Option<(PathBuf, u64)> = None;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("Cancelled.".to_string());
        }
        if started.elapsed() > DOWNLOAD_TIMEOUT {
            return Err("Timed out waiting for the download.".to_string());
        }
        std::thread::sleep(Duration::from_secs(1));
        let current = find_new_zip(downloads, since);
        // The size must hold still across two checks, so a file still being written is skipped.
        if let (Some(now), Some(before)) = (&current, &last_seen) {
            if now == before {
                return Ok(now.0.clone());
            }
        }
        last_seen = current;
    }
}

/// The newest finished TestCord zip created or changed since `since`, with its size.
fn find_new_zip(dir: &Path, since: SystemTime) -> Option<(PathBuf, u64)> {
    let names: Vec<String> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    let mut best: Option<(SystemTime, PathBuf, u64)> = None;
    for name in &names {
        let lower = name.to_lowercase();
        if !lower.ends_with(".zip") || !lower.contains("testcord") {
            continue;
        }
        // Firefox-based browsers leave an empty placeholder beside a .part file.
        if names.iter().any(|other| *other == format!("{name}.part") || *other == format!("{name}.crdownload")) {
            continue;
        }
        let path = dir.join(name);
        let Ok(meta) = fs::metadata(&path) else { continue };
        let changed = [meta.modified().ok(), meta.created().ok()].into_iter().flatten().max();
        let Some(changed) = changed else { continue };
        if meta.len() == 0 || changed < since {
            continue;
        }
        if best.as_ref().is_none_or(|(time, ..)| changed > *time) {
            best = Some((changed, path, meta.len()));
        }
    }
    best.map(|(_, path, size)| (path, size))
}

/// Unpacks a zip into a clean folder and returns the Git repo inside it. Prebuilt
/// output is skipped, and a bundle with no Git data gets a snapshot commit.
fn unpack_bundle(r: &Reporter, base: &Path, zip: &Path, branch: &str) -> Result<String, String> {
    let branch = normalize_branch(branch);
    let dest = base.join("bundle");
    if dest.exists() {
        fs::remove_dir_all(&dest).map_err(|e| format!("Clearing the old bundle: {e}"))?;
    }
    fs::create_dir_all(&dest).map_err(|e| format!("Creating {}: {e}", dest.display()))?;

    extract_zip(zip, &dest)?;

    let root = find_project_root(&dest).ok_or("The zip doesn't look like TestCord: no matching package.json inside.")?;
    if !root.join(".git").exists() {
        r.log("The zip has no Git data, so making a snapshot of it.");
        run(r, "git", &["init", "-b", branch], &root)?;
        run(r, "git", &["add", "-A"], &root)?;
        run(
            r,
            "git",
            &["-c", "user.name=TestCord Manager", "-c", "user.email=manager@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "Bundle snapshot"],
            &root,
        )?;
    }
    Ok(root.to_string_lossy().into_owned())
}

/// Extracts everything except prebuilt output. Entries whose paths would escape
/// `dest`, and symlinks, are skipped.
fn extract_zip(zip: &Path, dest: &Path) -> Result<(), String> {
    let fail = |e: &dyn std::fmt::Display| format!("Unpacking {}: {e}", zip.display());
    let file = fs::File::open(zip).map_err(|e| fail(&e))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| fail(&e))?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|e| fail(&e))?;
        let Some(relative) = entry.enclosed_name() else { continue };
        if entry.is_symlink() || is_prebuilt(&relative) {
            continue;
        }
        let out = dest.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|e| fail(&e))?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|e| fail(&e))?;
        }
        let mut target = fs::File::create(&out).map_err(|e| fail(&e))?;
        std::io::copy(&mut entry, &mut target).map_err(|e| fail(&e))?;
    }
    Ok(())
}

fn is_prebuilt(path: &Path) -> bool {
    let in_output_folder = path.components().any(|part| {
        let part = part.as_os_str();
        part == "node_modules" || part == "dist"
    });
    let is_binary = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe") || ext.eq_ignore_ascii_case("dll"));
    in_output_folder || is_binary
}

/// Searches the top three levels, shallowest first, for TestCord's package.json.
fn find_project_root(dest: &Path) -> Option<PathBuf> {
    let mut level = vec![dest.to_path_buf()];
    for _ in 0..3 {
        let mut next = Vec::new();
        for dir in &level {
            let is_testcord = fs::read_to_string(dir.join("package.json"))
                .is_ok_and(|text| text.to_lowercase().contains("testcord"));
            if is_testcord {
                return Some(dir.clone());
            }
            if let Ok(entries) = fs::read_dir(dir) {
                next.extend(entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()));
            }
        }
        level = next;
    }
    None
}

/// Copies Equicord or Vencord data into TestCord's folder, backing up what's there
/// first. Returns the name of the mod it migrated from.
fn migrate_settings(r: &Reporter, app_data: &Path) -> Result<&'static str, String> {
    let (name, source) = ["Equicord", "Vencord"]
        .iter()
        .map(|name| (*name, app_data.join(name)))
        .find(|(_, path)| path.is_dir())
        .ok_or("Neither Vencord nor Equicord was found in AppData.")?;
    r.log(format!("Detected {name}."));

    let target = app_data.join("TestCord");
    if target.is_dir() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let backup = app_data.join(format!("TestCord.bak_{stamp}"));
        copy_dir(&target, &backup)?;
        r.log(format!("Backed up current data to {}", backup.display()));
    } else {
        fs::create_dir_all(&target).map_err(|e| format!("Creating {}: {e}", target.display()))?;
    }

    // Vencord-family mods keep settings in settings\settings.json; older ones at the top level.
    let old_settings = source.join("settings.json");
    if old_settings.is_file() {
        fs::copy(&old_settings, target.join("settings.json")).map_err(|e| format!("Copying settings.json: {e}"))?;
        r.log("Migrated settings.json");
    }
    for folder in ["settings", "themes", "plugins", "userplugins"] {
        let from = source.join(folder);
        if !from.is_dir() {
            continue;
        }
        let to = target.join(folder);
        if to.exists() {
            fs::remove_dir_all(&to).map_err(|e| format!("Replacing {folder}: {e}"))?;
        }
        copy_dir(&from, &to)?;
        r.log(format!("Migrated {folder}"));
    }
    Ok(name)
}

fn copy_dir(from: &Path, to: &Path) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("Copying {}: {e}", from.display());
    fs::create_dir_all(to).map_err(fail)?;
    for entry in fs::read_dir(from).map_err(fail)? {
        let entry = entry.map_err(fail)?;
        let dest = to.join(entry.file_name());
        if entry.file_type().map_err(fail)?.is_dir() {
            copy_dir(&entry.path(), &dest)?;
        } else {
            fs::copy(entry.path(), &dest).map_err(fail)?;
        }
    }
    Ok(())
}

/// Makes the managed copy match `source`'s current commit and builds it if needed.
/// That copy belongs to the Manager, so it simply follows whatever the bundle holds.
/// Returns the path of the built patcher.
pub fn sync_and_build(r: &Reporter, base: &Path, source: &str, branch: &str) -> Result<PathBuf, String> {
    let branch = normalize_branch(branch);
    let remote_git = is_remote_git(source);
    let local_git = Path::new(source).join(".git").exists();

    if !remote_git && !local_git {
        return Err(format!("Source isn't a Git folder or valid Git URL: {source}"));
    }

    r.status("Preparing Source Code...");
    let repo = base.join("TestCord");
    fs::create_dir_all(&repo).map_err(|e| format!("Creating {}: {e}", repo.display()))?;
    if !repo.join(".git").exists() {
        run(r, "git", &["init", "-b", branch], &repo)?;
        let remote_origin = if remote_git { source } else { DEFAULT_REPO_URL };
        run(r, "git", &["remote", "add", "origin", remote_origin], &repo)?;
    } else if remote_git {
        let _ = run(r, "git", &["remote", "set-url", "origin", source], &repo);
    }
    // A fetch copies tracked files only, so a bundle's prebuilt dist, node_modules
    // and .exe files never come along.
    let refspec = format!("refs/heads/{branch}");
    r.log(format!("Fetching branch {branch} from {source}..."));
    if remote_git {
        let fetch_res = run(r, "git", &["fetch", "--depth=1", "--no-tags", source, &refspec], &repo);
        if fetch_res.is_err() {
            run(r, "git", &["fetch", "--no-tags", source, &refspec], &repo)?;
        }
    } else if run(r, "git", &["fetch", "--no-tags", source, &refspec], &repo).is_err() {
        run(r, "git", &["fetch", "--no-tags", source, "HEAD"], &repo)?;
    }
    run(r, "git", &["checkout", "-f", "-B", branch, "FETCH_HEAD"], &repo)?;
    r.progress(0.35);

    let patcher = repo.join(r"dist\desktop\patcher.js");
    let commit = capture("git", &["rev-parse", "HEAD"], &repo)?;
    let short = &commit[..9.min(commit.len())];
    let marker = base.join("built-commit");
    if patcher.is_file() && fs::read_to_string(&marker).is_ok_and(|built| built.trim() == commit) {
        r.log(format!("Commit {short} is already built, skipping the build."));
        return Ok(patcher);
    }
    r.log(format!("Building commit {short}."));

    r.status("Installing Dependencies...");
    let _ = fs::remove_file(&marker);
    if run(r, "cmd", &["/C", "pnpm", "install", "--frozen-lockfile"], &repo).is_err() {
        r.log("Frozen lockfile install failed. Retrying with pnpm install...");
        run(r, "cmd", &["/C", "pnpm", "install"], &repo)?;
        let _ = run(r, "git", &["checkout", "--", "pnpm-lock.yaml"], &repo);
    }
    r.progress(0.6);

    r.status("Compiling TestCord...");
    run(r, "cmd", &["/C", "pnpm", "build"], &repo)?;
    if !patcher.is_file() {
        return Err(format!("The build finished, but {} is missing.", patcher.display()));
    }
    let _ = run(r, "git", &["checkout", "--", "."], &repo);
    fs::write(&marker, &commit).map_err(|e| format!("Saving build state: {e}"))?;
    Ok(patcher)
}

fn find_install(paths: &Paths, target: &str) -> Result<Install, String> {
    discord::find_installs(&paths.local_app_data)
        .into_iter()
        .find(|install| install.label == target)
        .ok_or_else(|| format!("{target} isn't installed."))
}

fn is_winget_already_installed(code: Option<i32>, output: &str) -> bool {
    if matches!(code, Some(WINGET_NO_UPGRADE_EXIT | WINGET_ALREADY_INSTALLED_EXIT)) {
        return true;
    }
    let lower = output.to_lowercase();
    lower.contains("already installed") || lower.contains("no available upgrade")
}

fn check_tools(r: &Reporter) -> Result<(), String> {
    r.status("Checking System Dependencies...");
    let mut installed = Vec::new();
    for (tool, package) in [("git", "Git.Git"), ("node", "OpenJS.NodeJS.LTS")] {
        if !tool_exists(tool) {
            r.log(format!("{tool} is missing. Installing with winget..."));
            let args = ["/C", "winget", "install", "-e", "--id", package, "--accept-package-agreements", "--accept-source-agreements"];
            let (status, output) = run_capturing(r, "cmd", &args, Path::new("."))?;
            if status.success() {
                if !tool_exists(tool) {
                    installed.push(tool);
                }
            } else if is_winget_already_installed(status.code(), &output) {
                r.log(format!("{package} is already installed. Checking standard install locations..."));
                if !tool_exists(tool) {
                    return Err(format!(
                        "{package} is already installed, but {tool} was not found on PATH or in standard install locations. Add {tool} to PATH and reopen the Manager."
                    ));
                }
            } else {
                return Err(format!("Command failed: {}", args[1..].join(" ")));
            }
        }
    }
    if !installed.is_empty() {
        return Err(format!("Installed {}. Close and reopen the Manager, then click again.", installed.join(" and ")));
    }
    if !tool_exists("pnpm") {
        r.log("pnpm is missing. Installing with npm...");
        run(r, "cmd", &["/C", "npm", "i", "-g", "pnpm"], Path::new("."))?;
        let _ = tool_exists("pnpm");
    }
    Ok(())
}

fn standard_tool_paths(tool: &str) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let app_data = std::env::var_os("APPDATA").map(PathBuf::from);
    match tool {
        "git" => {
            paths.push(PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"));
            paths.push(PathBuf::from(r"C:\Program Files (x86)\Git\cmd\git.exe"));
            if let Some(dir) = local_app_data {
                paths.push(dir.join(r"Programs\Git\cmd\git.exe"));
            }
        }
        "node" => {
            paths.push(PathBuf::from(r"C:\Program Files\nodejs\node.exe"));
            paths.push(PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"));
            if let Some(dir) = local_app_data {
                paths.push(dir.join(r"Programs\nodejs\node.exe"));
            }
        }
        "pnpm" => {
            if let Some(dir) = app_data {
                paths.push(dir.join(r"npm\pnpm.cmd"));
            }
            if let Some(dir) = local_app_data {
                paths.push(dir.join(r"pnpm\pnpm.exe"));
                paths.push(dir.join(r"pnpm\pnpm.cmd"));
            }
        }
        _ => {}
    }
    paths
}

fn find_standard_tool_dir(tool: &str) -> Option<PathBuf> {
    standard_tool_paths(tool)
        .into_iter()
        .find(|p| p.is_file())
        .and_then(|p| p.parent().map(Path::to_path_buf))
}

fn prepend_path_dir(dir: PathBuf) {
    if let Ok(mut dirs) = EXTRA_PATH_DIRS.lock() {
        if !dirs.iter().any(|existing| existing == &dir) {
            dirs.insert(0, dir);
        }
    }
}

fn extra_path_dirs() -> Vec<PathBuf> {
    EXTRA_PATH_DIRS.lock().map(|d| d.clone()).unwrap_or_default()
}

fn resolve_program(program: &str, extra_dirs: &[PathBuf]) -> std::ffi::OsString {
    if !program.contains('\\') && !program.contains('/') {
        let exe = if program.ends_with(".exe") {
            program.to_string()
        } else {
            format!("{program}.exe")
        };
        for dir in extra_dirs {
            let candidate = dir.join(&exe);
            if candidate.is_file() {
                return candidate.into_os_string();
            }
        }
    }
    std::ffi::OsString::from(program)
}

fn run_version_check(tool: &str) -> bool {
    command("cmd", &["/C", tool, "--version"], Path::new("."))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn tool_exists(tool: &str) -> bool {
    if run_version_check(tool) {
        return true;
    }
    if let Some(dir) = find_standard_tool_dir(tool) {
        prepend_path_dir(dir);
        return run_version_check(tool);
    }
    false
}

/// Stops only the targeted Discord. Other Node and Discord processes are left alone.
fn stop_discord(r: &Reporter, install: &Install) {
    r.log(format!("Closing {}...", install.label));
    let _ = command("taskkill", &["/F", "/IM", &install.exe, "/T"], Path::new("."))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    std::thread::sleep(Duration::from_secs(2)); // lets Windows release its file locks
}

fn launch_discord(r: &Reporter, install: &Install) {
    let updater = install.root.join("Update.exe");
    r.log(format!("Starting {}...", install.label));
    if let Err(e) = Command::new(&updater).args(["--processStart", &install.exe]).spawn() {
        r.log(format!("Couldn't start {}: {e}. Open it yourself.", install.label));
    }
}

fn command(program: &str, args: &[&str], cwd: &Path) -> Command {
    let extra_dirs = extra_path_dirs();
    let resolved = resolve_program(program, &extra_dirs);
    let mut command = Command::new(resolved);
    command
        .args(args)
        .current_dir(cwd)
        .env("CI", "true")
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .env("pnpm_config_verify_deps_before_run", "false")
        .creation_flags(CREATE_NO_WINDOW);
    if !extra_dirs.is_empty() {
        let mut combined = extra_dirs;
        if let Some(current) = std::env::var_os("PATH") {
            combined.extend(std::env::split_paths(&current));
        }
        if let Ok(joined) = std::env::join_paths(combined) {
            command.env("PATH", joined);
        }
    }
    command
}

fn capture(program: &str, args: &[&str], cwd: &Path) -> Result<String, String> {
    let output = command(program, args, cwd)
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("Running {program}: {e}"))?;
    if !output.status.success() {
        return Err(format!("Command failed: {program} {}", args.join(" ")));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn run_capturing(r: &Reporter, program: &str, args: &[&str], cwd: &Path) -> Result<(std::process::ExitStatus, String), String> {
    let name = Path::new(program).file_stem().map_or(program.into(), |s| s.to_string_lossy());
    let shown = if program == "cmd" { args[1..].join(" ") } else { format!("{name} {}", args.join(" ")) };
    r.log(format!("> {shown}"));
    let mut child = command(program, args, cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Running {shown}: {e}"))?;

    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    let captured = Arc::new(Mutex::new(String::new()));
    let err_captured = captured.clone();
    let err_reporter = r.clone();
    let err_thread = std::thread::spawn(move || forward_lines(stderr, &err_reporter, &err_captured));
    forward_lines(stdout, r, &captured);
    let _ = err_thread.join();

    let status = child.wait().map_err(|e| format!("Waiting for {shown}: {e}"))?;
    let output = captured.lock().map(|s| s.clone()).unwrap_or_default();
    Ok((status, output))
}

/// Runs a command, streaming its output to the log. Errors on a non-zero exit.
fn run(r: &Reporter, program: &str, args: &[&str], cwd: &Path) -> Result<(), String> {
    let (status, _) = run_capturing(r, program, args, cwd)?;
    if status.success() {
        Ok(())
    } else {
        let name = Path::new(program).file_stem().map_or(program.into(), |s| s.to_string_lossy());
        let shown = if program == "cmd" { args[1..].join(" ") } else { format!("{name} {}", args.join(" ")) };
        Err(format!("Command failed: {shown}"))
    }
}

fn forward_lines(stream: impl Read, r: &Reporter, captured: &Mutex<String>) {
    for line in BufReader::new(stream).split(b'\n').map_while(Result::ok) {
        let line = clean_line(&String::from_utf8_lossy(&line));
        if !line.is_empty() && !line.starts_with("Progress:") {
            if let Ok(mut buf) = captured.lock() {
                if !buf.is_empty() {
                    buf.push('\n');
                }
                buf.push_str(&line);
            }
            r.log(line);
        }
    }
}

/// Removes terminal colour codes and leftover progress-bar overwrites.
fn clean_line(raw: &str) -> String {
    let last = raw.trim_end_matches('\r').rsplit('\r').next().unwrap_or("");
    let mut out = String::with_capacity(last.len());
    let mut chars = last.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            for code in chars.by_ref() {
                if code.is_ascii_alphabetic() {
                    break;
                }
            }
        } else if !c.is_control() {
            out.push(c);
        }
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    fn reporter() -> Reporter {
        // Dropping the receiver is fine: Reporter ignores send failures.
        Reporter::new(channel().0, egui::Context::default())
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tcm-engine-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_zip(from: &Path, folder: &str, zip: &Path) {
        let status = Command::new(r"C:\Windows\System32\tar.exe")
            .args(["-a", "-cf"])
            .arg(zip)
            .arg("-C")
            .arg(from)
            .arg(folder)
            .status()
            .unwrap();
        assert!(status.success());
    }

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    #[test]
    fn older_folder_name_lowers_only_the_last_number() {
        assert_eq!(older_folder_name("app-1.0.9267").as_deref(), Some("app-1.0.9266"));
        assert_eq!(older_folder_name("app-1.0.0"), None);
        assert_eq!(older_folder_name("packages"), None);
    }

    #[test]
    fn only_a_new_launch_that_finishes_counts_as_healthy() {
        const OLD: &str = "[1] Starting updater main thread\n[2] Updater received command 3: CollectGarbage\n";
        let dir = temp_dir("sessions");
        let logs = [dir.join("missing.log"), dir.join("current.log")];
        fs::write(&logs[1], OLD).unwrap();
        let before = latest_sessions(&logs);
        assert!(!new_session_finished(&logs, &before), "the old launch doesn't count");

        // A broken launch: starts, never reaches the cleanup step.
        fs::write(&logs[1], format!("{OLD}[3] Starting updater main thread\n[4] caller: \"CollectGarbage\"\n")).unwrap();
        assert!(!new_session_finished(&logs, &before), "started but unfinished");

        fs::write(&logs[1], format!("{OLD}[3] Starting updater main thread\n[4] Updater received command 3: CollectGarbage\n")).unwrap();
        assert!(new_session_finished(&logs, &before));

        // Log rotation: the new file holds only the new launch.
        fs::write(&logs[1], "[5] Starting updater main thread\n[6] Updater received command 3: CollectGarbage\n").unwrap();
        assert!(new_session_finished(&logs, &before));
    }

    #[test]
    fn clean_line_strips_colours_and_overwrites() {
        assert_eq!(clean_line("\u{1b}[32mdone\u{1b}[0m\r"), "done");
        assert_eq!(clean_line("10%\r50%\rfinished\r"), "finished");
    }

    #[test]
    fn download_detection_ignores_old_unfinished_and_unrelated_files() {
        let dir = temp_dir("detect");
        fs::write(dir.join("testcord.zip"), "old").unwrap();
        std::thread::sleep(Duration::from_millis(1100));
        let since = SystemTime::now();
        std::thread::sleep(Duration::from_millis(1100));
        assert_eq!(find_new_zip(&dir, since), None, "an older zip doesn't count");

        fs::write(dir.join("other.zip"), "x").unwrap();
        assert_eq!(find_new_zip(&dir, since), None, "unrelated zips don't count");

        // Firefox-style: an empty placeholder, then content while .part still exists.
        fs::write(dir.join("TestCord(1).zip"), "").unwrap();
        fs::write(dir.join("TestCord(1).zip.part"), "partial").unwrap();
        assert_eq!(find_new_zip(&dir, since), None, "still downloading");
        fs::write(dir.join("TestCord(1).zip"), "12345").unwrap();
        assert_eq!(find_new_zip(&dir, since), None, "still has a .part beside it");

        fs::remove_file(dir.join("TestCord(1).zip.part")).unwrap();
        let (path, size) = find_new_zip(&dir, since).expect("finished download");
        assert!(path.ends_with("TestCord(1).zip"));
        assert_eq!(size, 5);
    }

    #[test]
    fn waiting_finishes_only_after_a_growing_file_settles() {
        let dir = temp_dir("wait");
        let since = SystemTime::now();
        let writer_dir = dir.clone();
        let writer = std::thread::spawn(move || {
            let zip = writer_dir.join("testcord.zip");
            for size in [10, 20, 30] {
                fs::write(&zip, vec![0u8; size]).unwrap();
                std::thread::sleep(Duration::from_millis(700));
            }
        });
        let found = wait_for_zip(&dir, since, &AtomicBool::new(false)).unwrap();
        writer.join().unwrap();
        assert!(found.ends_with("testcord.zip"));
        assert_eq!(fs::metadata(&found).unwrap().len(), 30, "must not return mid-write");
    }

    #[test]
    fn waiting_can_be_cancelled() {
        let dir = temp_dir("cancel");
        let cancel = AtomicBool::new(true);
        assert_eq!(wait_for_zip(&dir, SystemTime::now(), &cancel), Err("Cancelled.".to_string()));
    }

    #[test]
    fn bundle_with_git_keeps_its_commit_and_skips_prebuilt_files() {
        let work = temp_dir("bundle-git");
        let project = work.join("Testcord");
        fs::create_dir_all(project.join("dist")).unwrap();
        fs::create_dir_all(project.join("node_modules")).unwrap();
        fs::write(project.join("package.json"), r#"{"name":"testcord"}"#).unwrap();
        fs::write(project.join(".gitignore"), "dist\nnode_modules\n").unwrap();
        fs::write(project.join("dist/evil.js"), "x").unwrap();
        fs::write(project.join("node_modules/dep.js"), "x").unwrap();
        fs::write(project.join("tool.exe"), "x").unwrap();
        git(&project, &["init", "-b", "dev2"]);
        git(&project, &["add", "package.json", ".gitignore"]);
        git(&project, &["commit", "-m", "real commit"]);
        let zip = work.join("testcord.zip");
        make_zip(&work, "Testcord", &zip);

        let base = work.join("base");
        let root = unpack_bundle(&reporter(), &base, &zip, DEFAULT_BRANCH).unwrap();
        assert!(root.ends_with("Testcord"));
        assert_eq!(capture("git", &["log", "-1", "--format=%s"], Path::new(&root)).unwrap(), "real commit");
        assert!(!Path::new(&root).join("dist").exists());
        assert!(!Path::new(&root).join("node_modules").exists());
        assert!(!Path::new(&root).join("tool.exe").exists());
    }

    #[test]
    fn bundle_without_git_gets_a_snapshot_that_a_new_bundle_can_replace() {
        let work = temp_dir("bundle-nogit");
        let project = work.join("TestCord-main");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::write(project.join("package.json"), r#"{"name":"testcord"}"#).unwrap();
        fs::write(project.join("src/a.ts"), "one").unwrap();
        let zip = work.join("testcord.zip");
        make_zip(&work, "TestCord-main", &zip);
        let base = work.join("base");
        let root = unpack_bundle(&reporter(), &base, &zip, DEFAULT_BRANCH).unwrap();
        assert!(Path::new(&root).join(".git").exists());

        // A later bundle has unrelated history; the managed copy must still follow it.
        let repo = base.join("TestCord");
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-b", "dev2"]);
        git(&repo, &["fetch", "--no-tags", &root, "HEAD"]);
        git(&repo, &["checkout", "-f", "-B", "dev2", "FETCH_HEAD"]);
        assert_eq!(fs::read_to_string(repo.join("src/a.ts")).unwrap(), "one");

        fs::write(project.join("src/a.ts"), "two").unwrap();
        make_zip(&work, "TestCord-main", &zip);
        let root = unpack_bundle(&reporter(), &base, &zip, DEFAULT_BRANCH).unwrap();
        git(&repo, &["fetch", "--no-tags", &root, "HEAD"]);
        git(&repo, &["checkout", "-f", "-B", "dev2", "FETCH_HEAD"]);
        assert_eq!(fs::read_to_string(repo.join("src/a.ts")).unwrap(), "two");
    }

    #[test]
    fn a_zip_that_is_not_testcord_is_rejected() {
        let work = temp_dir("bundle-wrong");
        let project = work.join("Other");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("package.json"), r#"{"name":"something-else"}"#).unwrap();
        let zip = work.join("testcord.zip");
        make_zip(&work, "Other", &zip);
        assert!(unpack_bundle(&reporter(), &work.join("base"), &zip, DEFAULT_BRANCH).is_err());
    }

    #[test]
    fn saved_source_needs_a_real_repo() {
        let base = temp_dir("saved");
        assert_eq!(saved_source(&base), None);
        fs::write(base.join("source.txt"), base.join("gone").to_string_lossy().as_bytes()).unwrap();
        assert_eq!(saved_source(&base), None);
        let repo = base.join("repo");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(base.join("source.txt"), repo.to_string_lossy().as_bytes()).unwrap();
        assert_eq!(saved_source(&base).as_deref(), repo.to_str());
    }

    #[test]
    fn transfer_backs_up_and_prefers_equicord() {
        let app_data = temp_dir("transfer");
        for (path, text) in [
            ("Equicord/settings/settings.json", "equi"),
            ("Equicord/themes/a.css", "theme"),
            ("Vencord/settings/settings.json", "ven"),
            ("TestCord/settings/settings.json", "old"),
            ("TestCord/themes/mine.css", "mine"),
        ] {
            let file = app_data.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }

        assert_eq!(migrate_settings(&reporter(), &app_data).unwrap(), "Equicord");

        let read = |path: &str| fs::read_to_string(app_data.join(path)).unwrap();
        assert_eq!(read("TestCord/settings/settings.json"), "equi");
        assert_eq!(read("TestCord/themes/a.css"), "theme");
        let backup = fs::read_dir(&app_data)
            .unwrap()
            .flatten()
            .find(|e| e.file_name().to_string_lossy().starts_with("TestCord.bak_"))
            .expect("backup exists")
            .path();
        assert_eq!(fs::read_to_string(backup.join("themes/mine.css")).unwrap(), "mine");
    }

    #[test]
    fn a_source_that_is_not_a_repo_is_rejected_before_anything_runs() {
        let base = temp_dir("badsource");
        let missing = base.join("nope");
        assert!(sync_and_build(&reporter(), &base, missing.to_str().unwrap(), DEFAULT_BRANCH).is_err());
        assert!(!base.join("TestCord").exists());
    }

    #[test]
    fn resolve_source_handles_git_urls_and_rejects_empty_or_missing() {
        let cancel = AtomicBool::new(false);
        let paths = Paths {
            base: temp_dir("res-base"),
            local_app_data: temp_dir("res-local"),
            app_data: temp_dir("res-app"),
            downloads: temp_dir("res-dl"),
        };
        let r = reporter();

        // Empty
        assert!(resolve_source(&r, &paths, "   ", DEFAULT_BRANCH, &cancel).is_err());

        // Missing local path
        assert!(resolve_source(&r, &paths, r"C:\non_existent_folder_xyz\file.zip", DEFAULT_BRANCH, &cancel).is_err());

        // Git URL
        let git_url = DEFAULT_REPO_URL;
        assert_eq!(resolve_source(&r, &paths, git_url, DEFAULT_BRANCH, &cancel).unwrap(), git_url);

        // Classification helpers
        assert!(is_remote_git("https://git.testcord.dev/testcord-devs/testcord.git"));
        assert!(is_remote_git("git@github.com:Testcord/TestCord.git"));
        assert!(is_remote_zip("https://example.com/build.zip"));
        assert!(is_remote_zip("https://example.com/build.zip?token=123"));
        assert!(!is_remote_zip(DEFAULT_REPO_URL));
    }

    /// The real pipeline against a real zip: unpacks, builds, does not touch Discord.
    /// `TCM_ZIP=<zip> TCM_BASE=<folder> cargo test real_build -- --ignored --nocapture`
    #[test]
    #[ignore = "slow: downloads dependencies and compiles TestCord"]
    fn real_build_then_cached_rebuild() {
        let zip = PathBuf::from(std::env::var("TCM_ZIP").expect("set TCM_ZIP"));
        let base = PathBuf::from(std::env::var("TCM_BASE").expect("set TCM_BASE"));
        let (tx, rx) = channel();
        let r = Reporter::new(tx, egui::Context::default());
        let printer = std::thread::spawn(move || {
            for msg in rx {
                if let Msg::Log(line) = msg {
                    println!("{line}");
                }
            }
        });

        let source = unpack_bundle(&r, &base, &zip, DEFAULT_BRANCH).expect("unpack");
        let patcher = sync_and_build(&r, &base, &source, DEFAULT_BRANCH).expect("first build");
        assert!(patcher.is_file());
        assert!(base.join("built-commit").is_file());
        let built_at = fs::metadata(&patcher).unwrap().modified().unwrap();

        sync_and_build(&r, &base, &source, DEFAULT_BRANCH).expect("second run");
        assert_eq!(fs::metadata(&patcher).unwrap().modified().unwrap(), built_at, "should skip the build");

        drop(r);
        printer.join().unwrap();
    }
}
