// ============================================================
// 抓取 sounddino.com 全站音效目录（24 个分类），生成 public/sfx/*.json
// 用法：node scripts/fetch-sounddino-library.mjs
// 说明：分类页为懒加载，需按 hasMore 分页请求 categoryTracksAjax 接口
// ============================================================
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(ROOT, "public", "sfx");
const ORIGIN = "https://sounddino.com";
const LIMIT = 48;
const CONCURRENCY = 6;

/** 24 个分类：slug → 中文名 */
const CATEGORIES = [
	["effects", "效果"],
	["human", "人类"],
	["musical-instruments", "乐器"],
	["stuff", "东西"],
	["firearms", "枪械"],
	["transport", "交通"],
	["construction", "建筑"],
	["wild-birds", "野生鸟类"],
	["nature", "自然"],
	["wild-animals", "野生动物"],
	["viral", "热门音效"],
	["sports", "运动"],
	["scary", "可怕的"],
	["indoors", "室内"],
	["electronics", "电子产品"],
	["cars", "汽车"],
	["domestic-animals", "家畜之声"],
	["interior", "户内"],
	["edible", "食用"],
	["smartphones", "智能手机"],
	["games", "游戏素材"],
	["natural-phenomena", "自然现象"],
	["cold-weapon", "冷兵器"],
	["buttons", "按钮音效"],
];

/** 内置精选素材 → 搜索关键词（用于挑选真实音效） */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchText(url, retries = 3) {
	for (let attempt = 1; attempt <= retries; attempt += 1) {
		try {
			const res = await fetch(url, {
				headers: {
					"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
					Referer: `${ORIGIN}/zh/effects/`,
				},
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return await res.text();
		} catch (error) {
			if (attempt === retries) throw error;
			await sleep(500 * attempt);
		}
	}
	throw new Error("unreachable");
}

function decodeEntities(text) {
	return text
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#0?39;/g, "'")
		.replace(/&nbsp;/g, " ");
}

/** 从列表 HTML 提取音效条目 */
function parseItems(html) {
	const items = [];
	const liRegex = /<li[^>]*data-id="(\d+)"[^>]*data-duration="(\d+)"[^>]*data-track="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g;
	let match;
	while ((match = liRegex.exec(html))) {
		const [, id, duration, track, body] = match;
		const nameMatch = body.match(/<div class="name">([\s\S]*?)<\/div>/);
		const bitrateMatch = body.match(/trackMeta__bitrate[^>]*>(\d+)\s*kb\/s/);
		const downloadsMatch = body.match(/trackMeta__downloads[^>]*>(\d+)/);
		const name = nameMatch ? decodeEntities(nameMatch[1].replace(/<[^>]+>/g, "").trim()) : "";
		if (!name || !track) continue;
		items.push({
			id,
			name,
			url: `${ORIGIN}${track}`,
			duration: Number(duration) || 0,
			bitrate: bitrateMatch ? Number(bitrateMatch[1]) : 0,
			downloads: downloadsMatch ? Number(downloadsMatch[1]) : 0,
		});
	}
	return items;
}

async function fetchCategoryMeta(slug) {
	const html = await fetchText(`${ORIGIN}/zh/effects/${slug}/`);
	const category = html.match(/data-v3-category="(\d+)"/)?.[1];
	const tag = html.match(/data-v3-tag="([^"]+)"/)?.[1] ?? slug;
	if (!category) throw new Error(`${slug} 未找到 category id`);
	return { categoryId: category, tag };
}

async function crawlCategory(slug, name, index) {
	const { categoryId, tag } = await fetchCategoryMeta(slug);
	const byId = new Map();
	let page = 1;
	let hasMore = true;
	while (hasMore && page <= 2000) {
		const url = `${ORIGIN}/index.php?r=categoryV3/categoryTracksAjax&category_id=${categoryId}&tag=${encodeURIComponent(tag)}&lang=zh&sort=popular&page=${page}&limit=${LIMIT}`;
		let json;
		try {
			json = JSON.parse(await fetchText(url));
		} catch (error) {
			console.error(`[${index + 1}/24] ${name} 第 ${page} 页失败：${error.message}`);
			break;
		}
		for (const item of parseItems(json.html ?? "")) byId.set(item.id, item);
		hasMore = Boolean(json.hasMore);
		page = Number(json.nextPage) || page + 1;
		if (page % 10 === 0) {
			console.log(`[${index + 1}/24] ${name} 第 ${page} 页，累计 ${byId.size} 条`);
		}
	}
	const items = [...byId.values()].map((item) => [
		item.id,
		item.name,
		item.url,
		item.duration,
		item.bitrate,
		item.downloads,
	]);
	return { slug, name, items };
}

async function main() {
	await mkdir(OUT_DIR, { recursive: true });
	const index = [];
	const records = [];

	// 分批发起分类抓取，避免一次性压满
	for (let i = 0; i < CATEGORIES.length; i += CONCURRENCY) {
		const batch = CATEGORIES.slice(i, i + CONCURRENCY);
		const results = await Promise.all(
			batch.map(([slug, name], offset) => crawlCategory(slug, name, i + offset)),
		);
		for (const result of results) {
			records.push(result);
		}
	}

	for (const record of records) {
		const file = `${record.slug}.json`;
		await writeFile(join(OUT_DIR, file), JSON.stringify({ items: record.items }));
		index.push({ id: record.slug, name: record.name, file, count: record.items.length });
		console.log(`写入 ${file}：${record.items.length} 条`);
	}

	await writeFile(join(OUT_DIR, "index.json"), JSON.stringify(index, null, 2));
	console.log(`完成：24 个分类，共 ${records.reduce((sum, r) => sum + r.items.length, 0)} 条音效`);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
