#!/usr/bin/env bash
# ============================================================
# 校验 Android 产物满足 16KB page size 要求
# （Google Play 对 targetSdk 35+ 的应用强制要求）
#   1) APK 内未压缩 .so 的 zip 偏移按 16KB 对齐（zipalign -P 16）
#   2) 64 位 .so 的 ELF LOAD 段 p_align 为 0x4000（16KB）
# 用法：bash scripts/verify-android-16kb.sh [apk 目录]
# 依赖：Android SDK（build-tools 35+）、NDK（llvm-readelf）
# ============================================================
set -euo pipefail

APK_ROOT="${1:-src-tauri/gen/android/app/build/outputs/apk}"
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
[ -n "$SDK" ] || { echo "::error::未找到 ANDROID_SDK_ROOT / ANDROID_HOME"; exit 1; }

# zipalign -P 自 build-tools 35 起支持，优先用 35.0.0，否则取已安装的最高版本
if [ -x "$SDK/build-tools/35.0.0/zipalign" ]; then
  ZIPALIGN="$SDK/build-tools/35.0.0/zipalign"
else
  ZIPALIGN=$(ls "$SDK"/build-tools/*/zipalign 2>/dev/null | sort -V | tail -1)
fi
[ -n "${ZIPALIGN:-}" ] && [ -x "$ZIPALIGN" ] || { echo "::error::未找到 zipalign（需 build-tools 35+）"; exit 1; }

NDK_DIR=$(ls -d "$SDK"/ndk/*/ 2>/dev/null | sort -V | tail -1)
READELF=$(ls "${NDK_DIR:-/nonexistent}"toolchains/llvm/prebuilt/*/bin/llvm-readelf 2>/dev/null | head -1)
[ -n "${READELF:-}" ] && [ -x "$READELF" ] || { echo "::error::未找到 NDK 的 llvm-readelf"; exit 1; }

found=0
while IFS= read -r apk; do
  found=1
  echo "== 校验 $apk"
  listing=$(unzip -l "$apk" || true)
  # 16KB page size 要求仅适用于 64 位 ABI，32 位包跳过 zip 对齐断言
  if grep -qE 'lib/(arm64-v8a|x86_64)/' <<<"$listing"; then
    "$ZIPALIGN" -c -P 16 -v 4 "$apk" | grep -E 'lib/.*\.so|Verification'
  else
    echo "  32 位包，跳过 16KB zip 对齐校验"
  fi

  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  unzip -q -o "$apk" 'lib/*/*.so' -d "$tmp" || true
  while IFS= read -r so; do
    case "$so" in
      */arm64-v8a/*|*/x86_64/*) need16k=1 ;;
      *) need16k=0 ;;
    esac
    aligns=$("$READELF" -l "$so" | awk '$1=="LOAD"{print $NF}' | sort -u | tr '\n' ' ')
    echo "  ${so#"$tmp"/} LOAD align:$aligns"
    if [ "$need16k" = 1 ]; then
      for a in $aligns; do
        [ "$a" = "0x4000" ] || { echo "::error::$so 的 LOAD 段对齐为 $a，未满足 16KB（应为 0x4000）"; exit 1; }
      done
    fi
  done < <(find "$tmp" -name '*.so')
  rm -rf "$tmp"
  trap - EXIT
done < <(find "$APK_ROOT" -name '*.apk' 2>/dev/null)

[ "$found" = 1 ] || { echo "::error::未在 $APK_ROOT 找到 APK"; exit 1; }
echo "16KB page size 校验通过"
