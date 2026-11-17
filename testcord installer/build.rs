//! The self-contained windows-gnu toolchain has no import libraries for a few system
//! DLLs. GNU ld can link against a DLL directly, so give it copies of the system's
//! ones, on their own so no other library resolves there.

use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("gnu") {
        return;
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    let system = PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into())).join("System32");
    // shlwapi is for the webbrowser crate, dwmapi for the black title bar.
    for dll in ["shlwapi.dll", "dwmapi.dll"] {
        fs::copy(system.join(dll), out.join(dll)).expect("copying a system DLL");
    }
    println!("cargo:rustc-link-search=native={}", out.display());
}
