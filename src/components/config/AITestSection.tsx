// ============================================================
// 测试 AI 连接 — 输入测试文本，请求一次模型并展示返回结果
// ============================================================
import { useState } from "react";
import { testConnection } from "../../utils/aiClient";
import { Button, Field, Input } from "../ui";
import { Icons } from "../Icons";
import { logger } from "../../utils/logger";
import type { ApiFormat } from "../../types";

export function AITestSection({ config }: { config: { baseUrl: string; apiKey: string; model: string; apiFormat?: ApiFormat } }) {
	const [testText, setTestText] = useState("请回复\"测试成功\"这四个字。");
	const [isTesting, setIsTesting] = useState(false);
	const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

	const handleTest = async () => {
		setIsTesting(true);
		setTestResult(null);
		try {
			const result = await testConnection({
				baseURL: config.baseUrl,
				apiKey: config.apiKey,
				model: config.model,
				maxCharsPerRequest: 5000,
				enableLogging: true,
				customHeaders: {},
				apiFormat: config.apiFormat,
			}, testText);
			setTestResult(result);
		} catch (err) {
			logger.warn("[AI]", "AI 连接测试失败:", err);
			setTestResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
		} finally {
			setIsTesting(false);
		}
	};

	const renderInline = (text: string): string => {
		let result = text;
		result = result.replace(/&/g, '&amp;');
		result = result.replace(/</g, '&lt;');
		result = result.replace(/>/g, '&gt;');
		result = result.replace(/"/g, '&quot;');
		result = result.replace(/'/g, '&#039;');
		result = result.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
		result = result.replace(/\*(.+?)\*/g, '<em>$1</em>');
		result = result.replace(/`(.+?)`/g, '<code>$1</code>');
		return result;
	};

	return (
		<div className="cfg-group">
			<div className="cfg-group-head">
				<div className="cfg-group-heading">
					<div className="cfg-group-title"><Icons.bolt size={14} />测试连接</div>
					<p className="cfg-group-desc">使用当前 Base URL、API Key 与模型发起一次最小请求，确认配置可用。</p>
				</div>
				{testResult && (
					<span className={testResult.ok ? "cfg-tag cfg-tag--ok" : "cfg-tag cfg-tag--danger"}>
						{testResult.ok ? "测试成功" : "测试失败"}
					</span>
				)}
			</div>
			<div className="cfg-group-body">
				<Field label="测试文本" hint="发送给模型的原始文本，可用于确认返回格式与中文支持情况。">
					<div className="cfg-inline-row">
						<Input
							value={testText}
							onChange={(e) => setTestText(e.target.value)}
							placeholder="输入测试文本..."
							autoComplete="off"
						/>
						<Button
							variant="primary"
							onClick={handleTest}
							disabled={isTesting || !config.baseUrl || !config.apiKey || !config.model}
						>
							{isTesting ? (
								<><Icons.loader2 size={14} className="spin" />测试中</>
							) : (
								<><Icons.play size={14} />测试</>
							)}
						</Button>
					</div>
				</Field>
				{testResult && (
					<div className={testResult.ok ? "cfg-result cfg-result--ok" : "cfg-result cfg-result--danger"}>
						<div className="cfg-result-head">
							{testResult.ok ? <Icons.checkCircle size={16} /> : <Icons.xCircle size={16} />}
							<span className="cfg-result-status">{testResult.ok ? "测试成功" : "测试失败"}</span>
						</div>
						<div className="cfg-result-body">
							<p dangerouslySetInnerHTML={{ __html: renderInline(testResult.message) }} />
						</div>
					</div>
				)}
			</div>
		</div>
	);
}
