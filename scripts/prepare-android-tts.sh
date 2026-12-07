#!/usr/bin/env bash
# ============================================================
# 准备 Android arm64 本地 TTS 原生运行时
# - llama.cpp：静态依赖的 PIE llama-server，伪装为 libllama_server.so 随 APK 释放
# - CrispASR：进程内 FFI 动态库；官方预编译包为 4KB 对齐且遗漏 libomp，
#   因此从固定源码提交以 16KB 对齐重编，并关闭 OpenMP
# 用法：bash scripts/prepare-android-tts.sh
# ============================================================
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="$ROOT/src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a"
WORK="${TMPDIR:-/tmp}/novel-proofreader-android-tts"
LLAMA_COMMIT="8e821c7292c94a291e9b8e8ae4b4bf0debcb0e5b"
CRISPASR_COMMIT="bfc68cef2ecf1380ec96ded94bed3f4932a8b323" # v0.8.56
API_LEVEL=24

SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/Library/Android/sdk}}"
NDK="${ANDROID_NDK_ROOT:-${ANDROID_NDK_HOME:-${ANDROID_NDK:-}}}"
if [ -z "$NDK" ]; then
  NDK=$(ls -d "$SDK"/ndk/*/ 2>/dev/null | sort -V | tail -1 || true)
fi
NDK=${NDK%/}
TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake"
[ -f "$TOOLCHAIN_FILE" ] || { echo "::error::未找到 Android NDK，请设置 ANDROID_NDK_ROOT"; exit 1; }

case "$(uname -s)" in
  Darwin) HOST_TAG=darwin-x86_64 ;;
  Linux) HOST_TAG=linux-x86_64 ;;
  *) echo "::error::仅支持 macOS / Linux 交叉构建"; exit 1 ;;
esac
LLVM_BIN="$NDK/toolchains/llvm/prebuilt/$HOST_TAG/bin"
STRIP="$LLVM_BIN/llvm-strip"
READELF="$LLVM_BIN/llvm-readelf"
[ -x "$STRIP" ] && [ -x "$READELF" ] || { echo "::error::NDK 缺少 llvm-strip / llvm-readelf"; exit 1; }
command -v cmake >/dev/null || { echo "::error::缺少 cmake"; exit 1; }
command -v git >/dev/null || { echo "::error::缺少 git"; exit 1; }

mkdir -p "$WORK/src" "$OUT"

# CI 的 `tauri android init` 可能重建 gen/android；在每次准备原生库时幂等恢复打包配置。
GRADLE_FILE="$ROOT/src-tauri/gen/android/app/build.gradle.kts"
MANIFEST_FILE="$ROOT/src-tauri/gen/android/app/src/main/AndroidManifest.xml"
if ! grep -q 'useLegacyPackaging = true' "$GRADLE_FILE"; then
  cat >> "$GRADLE_FILE" <<'GRADLE'

// Android 本地 TTS：释放内置 llama-server 后可由应用进程执行
android {
    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
}
GRADLE
fi
python3 - "$MANIFEST_FILE" <<'PY'
import pathlib
import re
import sys

path = pathlib.Path(sys.argv[1])
text = path.read_text()
if 'android:extractNativeLibs=' in text:
    text = re.sub(r'android:extractNativeLibs="[^"]*"', 'android:extractNativeLibs="true"', text)
else:
    text = text.replace('<application\n', '<application\n        android:extractNativeLibs="true"\n', 1)
if 'android:extractNativeLibs="true"' not in text:
    raise SystemExit('无法在 AndroidManifest.xml 设置 extractNativeLibs=true')
path.write_text(text)
PY

fetch_repo() {
  local url=$1 commit=$2 dest=$3
  if [ ! -d "$dest/.git" ]; then
    mkdir -p "$dest"
    git -C "$dest" init -q
    git -C "$dest" remote add origin "$url"
  fi
  if ! git -C "$dest" cat-file -e "$commit^{commit}" 2>/dev/null; then
    git -C "$dest" fetch --depth 1 origin "$commit"
  fi
  git -C "$dest" checkout -q --detach "$commit"
}

check_16k() {
  local library=$1 aligns align
  aligns=$("$READELF" -lW "$library" | awk '$1 == "LOAD" { print $NF }' | sort -u)
  for align in $aligns; do
    [ "$align" = "0x4000" ] || {
      echo "::error::$library 的 LOAD 对齐为 $align，要求 0x4000"
      exit 1
    }
  done
  echo "  16KB 对齐通过：$(basename "$library") ($aligns)"
}

strip_library() {
  local library=$1
  "$STRIP" --strip-unneeded "$library"
  chmod 755 "$library"
  check_16k "$library"
}

JOBS=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)
LINK_FLAGS="-Wl,-z,max-page-size=16384"

# ── llama-server ─────────────────────────────────────────────
LLAMA_SRC="$WORK/src/llama.cpp"
LLAMA_BUILD="$WORK/build-llama-arm64"
fetch_repo "https://github.com/ggml-org/llama.cpp.git" "$LLAMA_COMMIT" "$LLAMA_SRC"
# Android 始终以 --no-webui 启动；关闭 UI 下载，并清除旧构建可能嵌入的动态 UI 缓存。
cmake -E remove_directory "$LLAMA_BUILD/ui/apps/chat/dist"
cmake -E rm -f "$LLAMA_BUILD/ui/apps/chat/.ui-stamp"
HF_UI_VERSION= cmake -S "$LLAMA_SRC" -B "$LLAMA_BUILD" \
  -DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN_FILE" \
  -DANDROID_ABI=arm64-v8a \
  -DANDROID_PLATFORM="android-$API_LEVEL" \
  -DANDROID_STL=c++_static \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_EXE_LINKER_FLAGS="$LINK_FLAGS" \
  -DCMAKE_SHARED_LINKER_FLAGS="$LINK_FLAGS" \
  -DBUILD_SHARED_LIBS=OFF \
  -DGGML_NATIVE=OFF \
  -DGGML_OPENMP=OFF \
  -DGGML_BACKEND_DL=OFF \
  -DGGML_LLAMAFILE=OFF \
  -DLLAMA_OPENSSL=OFF \
  -DLLAMA_CURL=OFF \
  -DLLAMA_BUILD_COMMON=ON \
  -DLLAMA_BUILD_TOOLS=ON \
  -DLLAMA_BUILD_SERVER=ON \
  -DLLAMA_BUILD_UI=OFF \
  -DLLAMA_USE_PREBUILT_UI=OFF \
  -DLLAMA_BUILD_APP=OFF \
  -DLLAMA_BUILD_EXAMPLES=OFF \
  -DLLAMA_BUILD_TESTS=OFF
cmake --build "$LLAMA_BUILD" --target llama-server -j"$JOBS"
install -m 755 "$LLAMA_BUILD/bin/llama-server" "$OUT/libllama_server.so"
strip_library "$OUT/libllama_server.so"
PROGRAM_HEADERS=$("$READELF" -lW "$OUT/libllama_server.so")
grep -q 'INTERP' <<<"$PROGRAM_HEADERS" || {
  echo "::error::libllama_server.so 不是可执行的 PIE 文件"
  exit 1
}

# ── CrispASR ─────────────────────────────────────────────────
CRISPASR_SRC="$WORK/src/CrispASR"
CRISPASR_BUILD="$WORK/build-crispasr-arm64"
fetch_repo "https://github.com/CrispStrobe/CrispASR.git" "$CRISPASR_COMMIT" "$CRISPASR_SRC"
git -C "$CRISPASR_SRC" submodule update --init --recursive --depth 1
cmake -S "$CRISPASR_SRC" -B "$CRISPASR_BUILD" \
  -DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN_FILE" \
  -DANDROID_ABI=arm64-v8a \
  -DANDROID_PLATFORM="android-$API_LEVEL" \
  -DANDROID_STL=c++_static \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_EXE_LINKER_FLAGS="$LINK_FLAGS" \
  -DCMAKE_SHARED_LINKER_FLAGS="$LINK_FLAGS" \
  -DBUILD_SHARED_LIBS=ON \
  -DGGML_NATIVE=OFF \
  -DGGML_OPENMP=OFF \
  -DGGML_BACKEND_DL=OFF \
  -DGGML_LLAMAFILE=OFF \
  -DGGML_VULKAN=OFF \
  -DCMAKE_DISABLE_FIND_PACKAGE_OpenMP=TRUE \
  -DCRISPASR_BUILD_TESTS=OFF \
  -DCRISPASR_BUILD_EXAMPLES=OFF \
  -DCRISPASR_BUILD_SERVER=OFF
cmake --build "$CRISPASR_BUILD" --target crispasr-lib -j"$JOBS"

install -m 755 "$CRISPASR_BUILD/src/libcrispasr.so" "$OUT/libcrispasr.so"
for name in libggml.so libggml-base.so libggml-cpu.so; do
  source_lib=$(find "$CRISPASR_BUILD/ggml/src" -type f -name "$name" | head -1)
  [ -n "$source_lib" ] || { echo "::error::CrispASR 构建未生成 $name"; exit 1; }
  install -m 755 "$source_lib" "$OUT/$name"
done

for name in libcrispasr.so libggml.so libggml-base.so libggml-cpu.so; do
  strip_library "$OUT/$name"
  DYNAMIC_SECTION=$("$READELF" -dW "$OUT/$name")
  if grep -q 'Shared library: \[libomp.so\]' <<<"$DYNAMIC_SECTION"; then
    echo "::error::$name 仍依赖未打包的 libomp.so"
    exit 1
  fi
done

echo "Android TTS 原生运行时已准备到 $OUT"
