// ============================================================
// Prompt 模板设置 — 逐项编辑系统提示词，支持复制与恢复默认
// ============================================================
import { logger } from "../../utils/logger";
import { Field, IconButton } from "../ui";
import { Icons } from "../Icons";
import type { PromptConfig } from "./promptConfig";
import { DEFAULTS, LABELS } from "./promptConfig";
import { AutoResizeTextarea } from "../AutoResizeTextarea";

export function PromptSettingsSection({
	prompts,
	onChange,
}: {
	prompts: PromptConfig;
	onChange: (key: keyof PromptConfig, value: string) => void;
}) {
	const handleCopy = async (text: string, label: string) => {
		try { await navigator.clipboard.writeText(text); logger.ui(`已复制: ${label}`); }
		catch (err) { logger.errorGeneric('复制失败:', err); }
	};

	return (
		<div className="cfg-group">
			<div className="cfg-group-head">
				<div className="cfg-group-heading">
					<div className="cfg-group-title"><Icons.punctuation size={14} />Prompt 模板</div>
					<p className="cfg-group-desc">各项功能调用的系统提示词，可按需定制；修改后点击底部「保存所有设置」生效。</p>
				</div>
			</div>
			<div className="cfg-group-body">
				{(Object.keys(LABELS) as (keyof PromptConfig)[]).map((key) => (
					<div key={key} className="cfg-prompt">
						<div className="cfg-prompt-head">
							<span className="cfg-prompt-title">{LABELS[key].label}</span>
							<div className="cfg-prompt-actions">
								<IconButton size="sm" label="复制" onClick={() => handleCopy(prompts[key], LABELS[key].label)}>
									<Icons.copy size={14} />
								</IconButton>
								<IconButton size="sm" label="恢复默认" onClick={() => onChange(key, DEFAULTS[key])}>
									<Icons.reset size={14} />
								</IconButton>
							</div>
						</div>
						<Field hint={LABELS[key].hint}>
							<AutoResizeTextarea
								className="ui-textarea cfg-prompt-input"
								value={prompts[key]}
								onChange={(e) => onChange(key, e.target.value)}
								rows={LABELS[key].rows}
								maxHeight={520}
								spellCheck={false}
							/>
						</Field>
					</div>
				))}
			</div>
		</div>
	);
}
