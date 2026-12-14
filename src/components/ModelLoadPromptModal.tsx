// ============================================================
// 内置模型加载确认弹窗：提示用户先加载模型再执行当前任务
// ============================================================
import { Modal } from "./Modal";
import { Button } from "./Button";
import { Icons } from "./Icons";
import { useModelLoadPromptStore } from "../stores/modelLoadPromptStore";
import { cancelModelLoad, confirmModelLoad } from "../utils/modelLoadGate";

export function ModelLoadPromptModal() {
	const open = useModelLoadPromptStore((s) => s.open);
	const kind = useModelLoadPromptStore((s) => s.kind);
	const modelLabel = useModelLoadPromptStore((s) => s.modelLabel);
	const estimate = useModelLoadPromptStore((s) => s.estimate);
	const busy = useModelLoadPromptStore((s) => s.busy);
	const error = useModelLoadPromptStore((s) => s.error);

	const isTts = kind === "tts";
	const taskName = isTts ? "语音朗读" : "校对";

	return (
		<Modal
			open={open}
			onClose={() => {
				if (!busy) cancelModelLoad();
			}}
			size="sm"
			title={isTts ? "本地朗读模型尚未加载" : "内置校对模型尚未加载"}
			icon={isTts ? <Icons.volume size={16} /> : <Icons.brain size={16} />}
			footer={
				<>
					<Button variant="ghost" onClick={cancelModelLoad} disabled={busy}>
						取消任务
					</Button>
					<Button
						variant="primary"
						onClick={() => void confirmModelLoad()}
						disabled={busy}
					>
						{busy ? (
							<>
								<Icons.loader2 size={15} className="spin" />
								正在加载…
							</>
						) : error ? (
							"重试加载并执行任务"
						) : (
							"立即加载模型并执行任务"
						)}
					</Button>
				</>
			}
		>
			<div className="mlp">
				<div className="mlp-intro">
					<span className="mlp-icon">
						<Icons.alertTriangle size={18} />
					</span>
					<p className="mlp-text">
						当前{taskName}模型尚未加载完成。系统已启用内置模型，但模型尚未载入内存，
						是否立即加载模型并继续执行本次任务？
					</p>
				</div>
				<div className="mlp-meta">
					<div>
						<span>模型</span>
						<strong>{modelLabel || (isTts ? "本地朗读模型" : "内置校对模型")}</strong>
					</div>
					<div>
						<span>预计耗时</span>
						<strong>{estimate}</strong>
					</div>
				</div>
				{busy && (
					<div className="mlp-status">
						<Icons.loader2 size={14} className="spin" />
						<span>正在加载模型，完成后将自动继续当前任务，请稍候…</span>
					</div>
				)}
				{error && (
					<div className="mlp-error">
						<Icons.alertTriangle size={14} />
						<span>{error}</span>
					</div>
				)}
				<p className="mlp-note">取消将终止当前任务，且不会加载模型。</p>
			</div>
		</Modal>
	);
}
