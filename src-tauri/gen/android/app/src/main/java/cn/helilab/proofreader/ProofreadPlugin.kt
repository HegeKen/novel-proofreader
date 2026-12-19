// ============================================================
// 校对前台服务插件：桥接 Rust 侧的 start/stop 调用
// 用于熄屏模式下保持后台持续检测
// ============================================================

package cn.helilab.proofreader

import android.app.Activity
import android.content.Intent
import android.net.Uri
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@TauriPlugin
class ProofreadPlugin(private val ctx: Activity) : Plugin(ctx) {

    @Command
    fun start(invoke: Invoke) {
        try {
            ProofreadSyncService.start(ctx)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "启动熄屏保活服务失败")
        }
    }

    @Command
    fun stop(invoke: Invoke) {
        try {
            ProofreadSyncService.stop(ctx)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "停止熄屏保活服务失败")
        }
    }

    @Command
    fun openExternalUrl(invoke: Invoke) {
        try {
            val url = invoke.getArgs().getString("url")
            if (url.isNullOrBlank()) {
                invoke.reject("缺少要打开的地址")
                return
            }
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            ctx.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "打开外部链接失败")
        }
    }

    /** 启动 TTS 朗读前台服务（通知栏控制 + WakeLock 防息屏中断） */
    @Command
    fun startTts(invoke: Invoke) {
        try {
            TtsPlaybackService.start(ctx)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "启动朗读服务失败")
        }
    }

    @Command
    fun stopTts(invoke: Invoke) {
        try {
            TtsPlaybackService.stop(ctx)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "停止朗读服务失败")
        }
    }

    @Command
    fun updateTtsNotification(invoke: Invoke) {
        try {
            val title = invoke.getArgs().getString("title")
            val isPlaying = invoke.getArgs().getBoolean("isPlaying", true)
            if (!title.isNullOrBlank()) {
                TtsPlaybackService.updateTitle(ctx, title)
            }
            TtsPlaybackService.updatePlayingState(ctx, isPlaying)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "更新朗读通知失败")
        }
    }
}
