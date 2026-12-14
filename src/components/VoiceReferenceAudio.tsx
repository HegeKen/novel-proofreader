// ============================================================
// 角色 Base 参考音频试听 — 读取本地参考音频并交给通用播放器播放
// ============================================================
import { useEffect, useState } from "react";
import { readFile } from "@tauri-apps/plugin-fs";
import { Spinner } from "./ui/spinner";
import { AudioPlayer } from "./AudioPlayer";
import { isTauriRuntime } from "../utils/localTts";
import { logger } from "../utils/logger";

interface Props {
	/** 参考音频绝对路径（角色信息里的 localVoiceRefPath） */
	path: string;
	characterName: string;
	className?: string;
}

interface VoiceReferenceSource {
	path: string;
	url: string | null;
	failed: boolean;
}

/** 把本地参考音频读成 Blob URL 后试听 */
export function VoiceReferenceAudio({ path, characterName, className }: Props) {
	const [source, setSource] = useState<VoiceReferenceSource | null>(null);

	useEffect(() => {
		let cancelled = false;
		let objectUrl: string | null = null;
		(async () => {
			try {
				if (!isTauriRuntime()) throw new Error("当前环境不支持读取本地参考音频");
				const bytes = await readFile(path);
				if (cancelled) return;
				const buffer = new ArrayBuffer(bytes.byteLength);
				new Uint8Array(buffer).set(bytes);
				objectUrl = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
				setSource({ path, url: objectUrl, failed: false });
			} catch (error) {
				if (cancelled) return;
				logger.errorGeneric("[VoiceReference]", "加载角色参考音频失败", { error });
				setSource({ path, url: null, failed: true });
			}
		})();
		return () => {
			cancelled = true;
			if (objectUrl) URL.revokeObjectURL(objectUrl);
		};
	}, [path]);

	const current = source?.path === path ? source : null;
	if (current?.url) {
		return (
			<AudioPlayer
				src={current.url}
				ariaLabel={`${characterName}的 Base 参考音频`}
				className={className}
			/>
		);
	}
	if (current?.failed) {
		return <div className="audio-ref-status is-error">参考音频加载失败，请重新生成并保留</div>;
	}
	return (
		<div className="audio-ref-status">
			<Spinner />
			<span>正在加载参考音频...</span>
		</div>
	);
}
