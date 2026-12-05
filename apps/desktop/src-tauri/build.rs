fn main() {
    // The release puts the updater's public key and the repository into the binary (src/updater.rs).
    println!("cargo:rerun-if-env-changed=GOLEM_UPDATER_PUBKEY");
    println!("cargo:rerun-if-env-changed=GOLEM_UPDATE_REPO");
    tauri_build::build()
}
