// ============================================================
// 本地服务端点规范化：剥离误粘贴的 API 路径后缀，返回 origin 级基地址
// 独立成模块以避免 localModelStore → aiClient → modelLoadGate 的循环依赖
// ============================================================

/**
 * 规范化本地服务端点为 origin 级基地址
 * 用户可能从文档/curl 示例粘贴完整 API 路径（如 /api/v1/chat、/v1/chat/completions），
 * 此处剥离这些后缀，调用方再统一拼接所需路径
 */
export function normalizeLocalEndpoint(endpoint: string): string {
	let base = endpoint.trim().replace(/\/+$/, "");
	// 已知 API 路径后缀（长的在前，优先匹配）
	const suffixes = [
		"/api/v1/chat",
		"/v1/chat/completions",
		"/chat/completions",
		"/v1/completions",
		"/v1/models",
		"/api/tags",
		"/v1",
	];
	let changed = true;
	while (changed) {
		changed = false;
		for (const suffix of suffixes) {
			if (base.endsWith(suffix)) {
				base = base.slice(0, -suffix.length).replace(/\/+$/, "");
				changed = true;
				break;
			}
		}
	}
	return base;
}
