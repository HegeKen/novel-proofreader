// ============================================================
// Tauri 构建脚本：Android arm64 链接 APK 内置的 CrispASR 动态库
// ============================================================

fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    if target_os == "android" && target_arch == "aarch64" {
        let manifest_dir = std::path::PathBuf::from(
            std::env::var_os("CARGO_MANIFEST_DIR").expect("缺少 CARGO_MANIFEST_DIR"),
        );
        let default_dir = manifest_dir.join("gen/android/app/src/main/jniLibs/arm64-v8a");
        let lib_dir = std::env::var_os("CRISPASR_ANDROID_LIB_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or(default_dir);
        println!("cargo:rustc-link-search=native={}", lib_dir.display());
        println!("cargo:rustc-link-lib=dylib=crispasr");
        println!("cargo:rerun-if-env-changed=CRISPASR_ANDROID_LIB_DIR");
        println!("cargo:rerun-if-changed={}", lib_dir.join("libcrispasr.so").display());
    }
    tauri_build::build()
}
