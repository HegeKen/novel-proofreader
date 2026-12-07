# gemm-common 0.19.0 (patched)

This is an unmodified copy of the `gemm-common` 0.19.0 crate except for four
functions in `src/simd.rs` (`pub mod aarch64`):

```rust
#[target_feature(enable = "fp16")]
#[inline]
pub unsafe fn vmulq_f16(..)
#[target_feature(enable = "fp16")]
#[inline]
pub unsafe fn vaddq_f16(..)
#[target_feature(enable = "fp16")]
#[inline]
pub unsafe fn vfmaq_f16(..)
#[target_feature(enable = "fp16")]
#[inline]
pub unsafe fn vfmaq_laneq_f16<const LANE: i32>(..)
```

Upstream 0.19.0 writes these helpers with inline `fadd/fmul/fmla ...h` assembly
but without a `#[target_feature]` attribute (the neighbouring `add_f16_fp16`
etc. do have it). Their callers in `gemm-f16` are correctly gated with
`["neon,fp16"]`, but because the helpers themselves are compiled without the
FP16 feature, `aarch64-linux-android` builds fail with:

```
error: instruction requires: fullfp16
```

This patch only adds the missing attribute, so the functions keep the same
runtime dispatch (`feature_detected!("fp16")`) and no FP16 instruction leaks
into code paths that may run on hardware without ARMv8.2 FP16 support.

Remove this vendored crate and the `[patch.crates-io]` entry in
`src-tauri/Cargo.toml` once an upstream release fixes the attributes.

License: MIT OR Apache-2.0 (see `LICENSE`).
