// ============================================================
// 校对引擎设置 — 并发处理与移动端熄屏保持
// ============================================================
import { useConfigStore } from "../../stores/configStore";
import { isAndroidPlatform } from "../../utils/mobile";
import { Field, Input, Switch } from "../ui";
import { Icons } from "../Icons";

export function ProofreadSettingsSection() {
	const proofreadConfig = useConfigStore((s) => s.proofreadConfig);
	const updateProofreadConfig = useConfigStore((s) => s.updateProofreadConfig);

	return (
		<div className="cfg-group">
			<div className="cfg-group-head">
				<div className="cfg-group-heading">
					<div className="cfg-group-title"><Icons.bolt size={14} />并发处理</div>
					<p className="cfg-group-desc">控制纠错请求的并发方式；并发越高速度越快，但对 API 限流与网络要求也更高。</p>
				</div>
			</div>
			<div className="cfg-group-body">
				<Field
					inline
					label="启用多线程并发"
					hint="启用后，校对将拆分成多个批次并发处理，提高检测速度"
					htmlFor="cfg-parallel-processing"
				>
					<Switch
						id="cfg-parallel-processing"
						checked={proofreadConfig.enableParallelProcessing}
						onCheckedChange={(checked) => updateProofreadConfig({ enableParallelProcessing: checked })}
					/>
				</Field>

				{proofreadConfig.enableParallelProcessing && (
					<Field label="最大并发数" hint="建议根据您的 API 限制和网络状况调整（默认：4）" htmlFor="cfg-max-concurrent">
						<div className="cfg-narrow">
							<Input
								id="cfg-max-concurrent"
								type="number"
								min={1}
								max={10}
								value={proofreadConfig.maxConcurrentBatches}
								onChange={(e) => updateProofreadConfig({ maxConcurrentBatches: parseInt(e.target.value) || 4 })}
							/>
						</div>
					</Field>
				)}

				{isAndroidPlatform() && (
					<Field
						inline
						label="熄屏模式"
						hint="启用后，校对期间会常驻通知栏并保持唤醒，锁屏后仍可继续检测（会略微增加耗电）"
						htmlFor="cfg-keep-awake"
					>
						<Switch
							id="cfg-keep-awake"
							checked={proofreadConfig.keepAwakeOnScreenOff}
							onCheckedChange={(checked) => updateProofreadConfig({ keepAwakeOnScreenOff: checked })}
						/>
					</Field>
				)}
			</div>
		</div>
	);
}
