// ============================================================
// 通用音频播放控件 — 细边框紧凑播放条（替代原生 audio controls）
// ============================================================
import { useCallback, useEffect, useRef, useState } from "react";
import { Icons } from "./Icons";
import { Button, IconButton } from "./ui/button";
import { Slider } from "./ui/slider";
import { cn } from "../utils/cn";

interface AudioPlayerProps {
	src: string;
	/** 无障碍描述 */
	ariaLabel?: string;
	className?: string;
	/** 播放状态变化回调 */
	onPlayingChange?: (playing: boolean) => void;
}

/** 秒数格式化为 m:ss / h:mm:ss */
function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
	const total = Math.floor(seconds);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const rest = total % 60;
	if (hours > 0) {
		return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
	}
	return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function AudioPlayer({ src, ariaLabel, className, onPlayingChange }: AudioPlayerProps) {
	const audioRef = useRef<HTMLAudioElement | null>(null);
	const [playing, setPlaying] = useState(false);
	const [duration, setDuration] = useState(0);
	const [currentTime, setCurrentTime] = useState(0);
	const [muted, setMuted] = useState(false);

	useEffect(() => {
		const audio = audioRef.current;
		if (audio) audio.muted = muted;
	}, [muted]);

	useEffect(() => {
		const audio = audioRef.current;
		return () => {
			audio?.pause();
		};
	}, []);

	const updatePlaying = useCallback((next: boolean) => {
		setPlaying(next);
		onPlayingChange?.(next);
	}, [onPlayingChange]);

	const togglePlay = useCallback(async () => {
		const audio = audioRef.current;
		if (!audio) return;
		if (audio.paused) {
			try {
				await audio.play();
			} catch {
				// 播放失败时保持暂停状态
			}
		} else {
			audio.pause();
		}
	}, []);

	const handleSeek = useCallback(([next]: number[]) => {
		const audio = audioRef.current;
		if (audio) audio.currentTime = next;
		setCurrentTime(next);
	}, []);

	return (
		<div className={cn("audio-player", className)}>
			<audio
				ref={audioRef}
				src={src}
				preload="metadata"
				aria-label={ariaLabel}
				onLoadStart={() => {
					setPlaying(false);
					setCurrentTime(0);
					setDuration(0);
				}}
				onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
				onDurationChange={(e) => setDuration(e.currentTarget.duration)}
				onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
				onPlay={() => updatePlaying(true)}
				onPause={() => updatePlaying(false)}
				onEnded={() => {
					updatePlaying(false);
					setCurrentTime(0);
				}}
			/>
			<Button
				variant="primary"
				size="sm"
				className="audio-play"
				onClick={() => void togglePlay()}
				aria-label={playing ? "暂停" : "播放"}
			>
				{playing ? <Icons.pause size={14} /> : <Icons.play size={14} />}
			</Button>
			<span className="audio-time num">
				<span>{formatTime(currentTime)}</span>
				<em>/</em>
				<span>{formatTime(duration)}</span>
			</span>
			<Slider
				className="audio-seek"
				min={0}
				max={duration || 1}
				step={0.1}
				value={[Math.min(currentTime, duration || 0)]}
				onValueChange={handleSeek}
				disabled={duration <= 0}
				aria-label="播放进度"
			/>
			<IconButton
				size="sm"
				label={muted ? "取消静音" : "静音"}
				onClick={() => setMuted((value) => !value)}
			>
				{muted ? <Icons.volumeMute size={14} /> : <Icons.volume size={14} />}
			</IconButton>
		</div>
	);
}
