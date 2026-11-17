//! Finding Discord installs and swapping the TestCord hook in and out of them.
//!
//! This does the same job as `pnpm inject`, without downloading and running the
//! project's unsigned installer binary: `resources\app.asar` becomes a small
//! folder that loads the patcher, and the original is kept as `_app.asar`.

use std::fs;
use std::path::{Path, PathBuf};

pub const BRANCHES: [(&str, &str); 4] = [
    ("Discord", "Discord.exe"),
    ("Discord Canary", "DiscordCanary.exe"),
    ("Discord PTB", "DiscordPTB.exe"),
    ("Discord Development", "DiscordDevelopment.exe"),
];

#[derive(Clone, Debug, PartialEq)]
pub struct Install {
    pub label: String,
    pub exe: String,
    /// e.g. `%LOCALAPPDATA%\Discord`, which holds Update.exe.
    pub root: PathBuf,
    /// e.g. `...\Discord\app-1.0.9267\resources`.
    pub resources: PathBuf,
}

/// Every Discord branch that has a usable app folder, stable first.
pub fn find_installs(local_app_data: &Path) -> Vec<Install> {
    BRANCHES
        .iter()
        .filter_map(|(label, exe)| {
            let root = local_app_data.join(label.replace(' ', ""));
            let resources = latest_resources(&root)?;
            Some(Install {
                label: (*label).to_string(),
                exe: (*exe).to_string(),
                root,
                resources,
            })
        })
        .collect()
}

/// The newest `app-x.y.z` folder that has a `resources` folder. Discord can leave
/// old, empty `app-*` folders behind, so those are skipped.
fn latest_resources(root: &Path) -> Option<PathBuf> {
    fs::read_dir(root)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let version = parse_version(name.strip_prefix("app-")?)?;
            let resources = entry.path().join("resources");
            resources.is_dir().then_some((version, resources))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, resources)| resources)
}

fn parse_version(text: &str) -> Option<Vec<u32>> {
    text.split('.').map(|part| part.parse().ok()).collect()
}

#[derive(Debug, PartialEq)]
pub enum InjectOutcome {
    Injected,
    /// Already hooked; the hook now points at the given patcher.
    Repointed,
}

pub fn inject(resources: &Path, patcher: &Path) -> Result<InjectOutcome, String> {
    if !patcher.is_file() {
        return Err(format!("Patcher not found: {}", patcher.display()));
    }
    let app = resources.join("app.asar");
    let backup = resources.join("_app.asar");
    let index = hook_index(patcher);

    if app.is_dir() {
        if !is_original(&backup) {
            return Err(ORIGINAL_MISSING.into());
        }
        write(&app.join("index.js"), &index)?;
        write(&app.join("package.json"), HOOK_PACKAGE)?;
        return Ok(InjectOutcome::Repointed);
    }
    if !app.is_file() {
        return Err(format!("No app.asar in {}", resources.display()));
    }

    // A small app.asar is another installer's hook, not Discord. Never back that up
    // over the real original.
    if !is_original(&app) {
        if !is_original(&backup) {
            return Err(ORIGINAL_MISSING.into());
        }
        fs::remove_file(&app).map_err(|e| format!("Removing old hook: {e}"))?;
        write_hook(&app, &index)?;
        return Ok(InjectOutcome::Repointed);
    }

    // Build the hook beside its destination first, so a failure leaves Discord as it was.
    let staged = resources.join("app.asar.testcord-new");
    if staged.exists() {
        fs::remove_dir_all(&staged).map_err(|e| format!("Removing old staged hook: {e}"))?;
    }
    fs::create_dir(&staged).map_err(|e| format!("Creating hook: {e}"))?;
    write(&staged.join("index.js"), &index)?;
    write(&staged.join("package.json"), HOOK_PACKAGE)?;

    // A full-size app.asar next to an old _app.asar means Discord refreshed the file, so
    // the current one is the true original and replacing the backup is correct.
    fs::rename(&app, &backup).map_err(|e| format!("Backing up app.asar: {e}"))?;
    if let Err(e) = fs::rename(&staged, &app) {
        let restored = fs::rename(&backup, &app);
        return Err(format!(
            "Installing hook: {e}{}",
            if restored.is_err() { " (and restoring app.asar failed)" } else { "" }
        ));
    }
    Ok(InjectOutcome::Injected)
}

pub fn uninject(resources: &Path) -> Result<(), String> {
    let app = resources.join("app.asar");
    let backup = resources.join("_app.asar");
    if !app.is_dir() {
        return Err("TestCord isn't injected into this Discord version.".into());
    }
    if !is_original(&backup) {
        return Err(ORIGINAL_MISSING.into());
    }
    // Only the two files the hook consists of are removed. Anything else makes
    // remove_dir fail and the folder stays, rather than deleting what isn't ours.
    for name in ["index.js", "package.json"] {
        let file = app.join(name);
        if file.exists() {
            fs::remove_file(&file).map_err(|e| format!("Removing {name}: {e}"))?;
        }
    }
    fs::remove_dir(&app).map_err(|e| format!("app.asar has unexpected files, left in place: {e}"))?;
    fs::rename(&backup, &app).map_err(|e| format!("Restoring app.asar: {e}"))
}

/// Gets Discord back to its original app file from any half-finished or broken hook.
pub fn restore_stock(resources: &Path) -> Result<(), String> {
    let app = resources.join("app.asar");
    let backup = resources.join("_app.asar");
    let staged = resources.join("app.asar.testcord-new");
    if staged.exists() {
        fs::remove_dir_all(&staged).map_err(|e| format!("Removing leftover hook: {e}"))?;
    }
    if is_original(&app) {
        return Ok(());
    }
    if !is_original(&backup) {
        return Err(ORIGINAL_MISSING.into());
    }
    // Anything else at app.asar is only ever a hook.
    if app.is_dir() {
        fs::remove_dir_all(&app).map_err(|e| format!("Removing old hook: {e}"))?;
    } else if app.is_file() {
        fs::remove_file(&app).map_err(|e| format!("Removing old hook: {e}"))?;
    }
    fs::rename(&backup, &app).map_err(|e| format!("Restoring app.asar: {e}"))
}

const ORIGINAL_MISSING: &str = "Discord's original app file is gone, so it can't be repaired here. Uninstall and reinstall Discord, then click Install again.";

/// Discord's real app.asar is several MB; installer hook files are tens of KB.
const MIN_ORIGINAL_SIZE: u64 = if cfg!(test) { 4 } else { 1_000_000 };

/// Whether this install still has Discord's real app file, hooked or not.
pub fn has_original(resources: &Path) -> bool {
    is_original(&resources.join("app.asar")) || is_original(&resources.join("_app.asar"))
}

fn is_original(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() >= MIN_ORIGINAL_SIZE)
}

fn write_hook(app: &Path, index: &str) -> Result<(), String> {
    fs::create_dir(app).map_err(|e| format!("Creating hook: {e}"))?;
    write(&app.join("index.js"), index)?;
    write(&app.join("package.json"), HOOK_PACKAGE)
}

const HOOK_PACKAGE: &str = r#"{"name":"discord","main":"index.js"}"#;

fn hook_index(patcher: &Path) -> String {
    let path = patcher.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
    format!("require(\"{path}\");\n")
}

fn write(path: &Path, content: &str) -> Result<(), String> {
    fs::write(path, content).map_err(|e| format!("Writing {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT: AtomicU32 = AtomicU32::new(0);

    fn temp_dir() -> PathBuf {
        let n = NEXT.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("tcm-test-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A stock resources folder plus a patcher in a folder with spaces in its name.
    fn stock() -> (PathBuf, PathBuf) {
        let dir = temp_dir();
        let resources = dir.join("resources");
        fs::create_dir(&resources).unwrap();
        fs::write(resources.join("app.asar"), "ORIGINAL").unwrap();
        let patcher = dir.join("with space").join("patcher.js");
        fs::create_dir(patcher.parent().unwrap()).unwrap();
        fs::write(&patcher, "").unwrap();
        (resources, patcher)
    }

    #[test]
    fn inject_then_uninject_restores_the_original() {
        let (res, patcher) = stock();
        assert_eq!(inject(&res, &patcher).unwrap(), InjectOutcome::Injected);
        assert!(res.join("app.asar").is_dir());
        assert_eq!(fs::read_to_string(res.join("_app.asar")).unwrap(), "ORIGINAL");
        assert!(!res.join("app.asar.testcord-new").exists());

        uninject(&res).unwrap();
        assert_eq!(fs::read_to_string(res.join("app.asar")).unwrap(), "ORIGINAL");
        assert!(!res.join("_app.asar").exists());
    }

    #[test]
    fn hook_escapes_the_path_for_javascript() {
        let index = hook_index(Path::new(r"C:\Users\a b\patcher.js"));
        assert_eq!(index, "require(\"C:\\\\Users\\\\a b\\\\patcher.js\");\n");
    }

    #[test]
    fn injecting_twice_repoints_and_keeps_the_backup() {
        let (res, patcher) = stock();
        inject(&res, &patcher).unwrap();
        let other = patcher.with_file_name("other.js");
        fs::write(&other, "").unwrap();
        assert_eq!(inject(&res, &other).unwrap(), InjectOutcome::Repointed);
        assert!(fs::read_to_string(res.join("app.asar/index.js")).unwrap().contains("other.js"));
        assert_eq!(fs::read_to_string(res.join("_app.asar")).unwrap(), "ORIGINAL");
    }

    #[test]
    fn a_missing_patcher_leaves_discord_untouched() {
        let (res, patcher) = stock();
        assert!(inject(&res, &patcher.with_file_name("nope.js")).is_err());
        assert_eq!(fs::read_to_string(res.join("app.asar")).unwrap(), "ORIGINAL");
        assert!(!res.join("_app.asar").exists());
    }

    #[test]
    fn uninject_refuses_without_a_backup_and_keeps_foreign_files() {
        let (res, patcher) = stock();
        assert!(uninject(&res).is_err());
        assert_eq!(fs::read_to_string(res.join("app.asar")).unwrap(), "ORIGINAL");

        inject(&res, &patcher).unwrap();
        fs::write(res.join("app.asar/keep.txt"), "x").unwrap();
        assert!(uninject(&res).is_err());
        assert!(res.join("app.asar/keep.txt").exists());
        assert!(res.join("_app.asar").is_file());
    }

    #[test]
    fn restore_stock_repairs_every_broken_state() {
        // A normal hook, even one holding extra files.
        let (res, patcher) = stock();
        inject(&res, &patcher).unwrap();
        fs::write(res.join("app.asar/extra.txt"), "x").unwrap();
        restore_stock(&res).unwrap();
        assert_eq!(fs::read_to_string(res.join("app.asar")).unwrap(), "ORIGINAL");
        assert!(!res.join("_app.asar").exists());

        // Interrupted between the two renames: only the backup is left.
        let (res, _) = stock();
        fs::rename(res.join("app.asar"), res.join("_app.asar")).unwrap();
        fs::create_dir(res.join("app.asar.testcord-new")).unwrap();
        restore_stock(&res).unwrap();
        assert_eq!(fs::read_to_string(res.join("app.asar")).unwrap(), "ORIGINAL");
        assert!(!res.join("app.asar.testcord-new").exists());

        // Already stock: nothing changes.
        let (res, _) = stock();
        restore_stock(&res).unwrap();
        assert_eq!(fs::read_to_string(res.join("app.asar")).unwrap(), "ORIGINAL");
    }

    #[test]
    fn another_installers_hook_file_never_overwrites_the_original() {
        let (res, patcher) = stock();
        fs::rename(res.join("app.asar"), res.join("_app.asar")).unwrap();
        fs::write(res.join("app.asar"), "x").unwrap();
        inject(&res, &patcher).unwrap();
        assert!(res.join("app.asar").is_dir());
        assert_eq!(fs::read_to_string(res.join("_app.asar")).unwrap(), "ORIGINAL");

        fs::remove_dir_all(res.join("app.asar")).unwrap();
        fs::write(res.join("app.asar"), "x").unwrap();
        restore_stock(&res).unwrap();
        assert_eq!(fs::read_to_string(res.join("app.asar")).unwrap(), "ORIGINAL");
    }

    #[test]
    fn a_hook_saved_as_the_backup_is_reported_not_loaded() {
        let (res, patcher) = stock();
        fs::write(res.join("app.asar"), "x").unwrap();
        assert!(inject(&res, &patcher).is_err());
        fs::write(res.join("_app.asar"), "x").unwrap();
        assert!(inject(&res, &patcher).is_err());
        assert!(restore_stock(&res).is_err());
        assert!(res.join("app.asar").is_file(), "nothing removed");
    }

    #[test]
    fn restore_stock_refuses_when_the_original_is_gone() {
        let (res, _) = stock();
        fs::remove_file(res.join("app.asar")).unwrap();
        fs::create_dir(res.join("app.asar")).unwrap();
        fs::write(res.join("app.asar/index.js"), "x").unwrap();
        assert!(restore_stock(&res).is_err());
        assert!(res.join("app.asar/index.js").exists(), "nothing is removed without a backup");
    }

    #[test]
    fn finds_the_newest_real_app_folder_numerically() {
        let dir = temp_dir();
        let root = dir.join("Discord");
        for (name, has_resources) in [
            ("app-1.0.9059", false),
            ("app-1.0.9267", true),
            ("app-1.0.10000", true),
            ("app-2.0.0-bad", true),
            ("packages", true),
        ] {
            let folder = if has_resources { root.join(name).join("resources") } else { root.join(name) };
            fs::create_dir_all(folder).unwrap();
        }
        let installs = find_installs(&dir);
        assert_eq!(installs.len(), 1);
        assert_eq!(installs[0].exe, "Discord.exe");
        assert!(installs[0].resources.ends_with("app-1.0.10000/resources"));
    }

    #[test]
    fn empty_install_folders_are_not_listed() {
        let dir = temp_dir();
        fs::create_dir_all(dir.join("DiscordCanary").join("app-1.0.1")).unwrap();
        assert!(find_installs(&dir).is_empty());
    }
}
