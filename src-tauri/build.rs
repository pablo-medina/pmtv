fn main() {
    cc::Build::new()
        .file("src/player/log_bridge.c")
        .compile("pmtv_vlc_log");
    println!("cargo:rerun-if-changed=src/player/log_bridge.c");
    tauri_build::build();
}
