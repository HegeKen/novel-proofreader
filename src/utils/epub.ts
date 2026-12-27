// ============================================================
// EPUB 电子书解析与生成
// ============================================================
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";

/** EPUB 解压后的总体积上限（防 zip bomb） */
const MAX_EPUB_UNCOMPRESSED_BYTES = 400 * 1024 * 1024;

/** 解析 EPUB 的结果 */
interface ParsedEpub {
	title?: string;
	text: string;
}

/** 用于生成 EPUB 的章节 */
interface EpubChapter {
	title: string;
	content: string;
}

/** EPUB 附录数据（角色信息、大事记等） */
export interface EpubAppendix {
	/** 小说封面（data URL），嵌入为 EPUB 封面图与封面页 */
	cover?: string;
	/** 角色信息列表 */
	characters?: Array<{
		name: string;
		gender?: string;
		role?: string;
		age?: string;
		identity?: string;
		personality?: string;
		appearance?: string;
		background?: string;
		notes?: string;
		/** 角色当前头像（data URL），在角色附录中展示 */
		avatar?: string;
		/** 角色其他画面类型图片（data URL + 展示标签），在角色附录中展示 */
		images?: Array<{ label: string; dataUrl: string }>;
	}>;
	/** 大事记列表 */
	events?: Array<{
		title: string;
		description: string;
		timeInfo?: string;
		chapter?: string;
		volume?: string;
		/** 事件配图（data URL），显示在事件文字之前 */
		image?: string;
	}>;
	/** 角色关系列表 */
	relationships?: Array<{
		sourceName: string;
		targetName: string;
		relationTypes: string[];
		sourceNicknames: string[];
		targetNicknames: string[];
	}>;
}

/** 统一 ZIP 内路径写法（去掉开头的 ./） */
function normalizeZipPath(path: string): string {
	return path.replace(/^\.\//, "");
}

/** 解析相对路径（支持 ../ 与 ./） */
function resolvePath(path: string): string {
	const parts: string[] = [];
	for (const seg of path.split("/")) {
		if (seg === "" || seg === ".") continue;
		if (seg === "..") {
			parts.pop();
		} else {
			parts.push(seg);
		}
	}
	return parts.join("/");
}

/** XML 转义 */
function escapeXml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

/** 将 XHTML/HTML 内容转换为纯文本（段落间以空行分隔） */
function extractXhtmlText(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	// 移除非正文节点
	doc.querySelectorAll("script, style, head, nav").forEach((el) => el.remove());
	const blocks = doc.querySelectorAll("p, div, h1, h2, h3, h4, h5, h6, li, blockquote, tr");
	if (blocks.length > 0) {
		const lines: string[] = [];
		blocks.forEach((block) => {
			// div 嵌套 p 等块级子元素时会重复收集，跳过外层 div
			if (
				block.tagName === "DIV" &&
				block.querySelector("p, div, h1, h2, h3, h4, h5, h6, li, blockquote")
			) {
				return;
			}
			const text = (block.textContent ?? "").replace(/\s+/g, " ").trim();
			if (text) lines.push(text);
		});
		if (lines.length > 0) return lines.join("\n\n");
	}
	return (doc.body?.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 解析 EPUB 文件，提取书名与纯文本正文
 * @throws 无法解析出正文内容时抛出异常
 */
export function parseEpub(buffer: ArrayBuffer): ParsedEpub {
	const files = unzipSync(new Uint8Array(buffer));

	// 解压体积保护：高压缩比 EPUB 可能是 zip bomb，解压后会撑爆内存
	const totalBytes = Object.values(files).reduce((sum, data) => sum + data.length, 0);
	if (totalBytes > MAX_EPUB_UNCOMPRESSED_BYTES) {
		throw new Error(
			`EPUB 解压后体积过大（${Math.round(totalBytes / 1024 / 1024)}MB），已中止解析`,
		);
	}

	const readText = (path: string): string | null => {
		const data = files[normalizeZipPath(path)];
		return data ? strFromU8(data) : null;
	};

	// 1. 通过 container.xml 定位 OPF
	const containerXml = readText("META-INF/container.xml");
	let opfPath = "";
	if (containerXml) {
		const doc = new DOMParser().parseFromString(containerXml, "application/xml");
		opfPath = doc.querySelector("rootfile")?.getAttribute("full-path") ?? "";
	}
	// 兜底：直接在文件列表中查找 .opf
	if (!opfPath) {
		opfPath = Object.keys(files).find((p) => p.toLowerCase().endsWith(".opf")) ?? "";
	}

	let title: string | undefined;
	let spineHrefs: string[] = [];

	// 2. 解析 OPF：书名 + spine 阅读顺序
	const opfXml = opfPath ? readText(opfPath) : null;
	if (opfXml) {
		const doc = new DOMParser().parseFromString(opfXml, "application/xml");
		title = doc.querySelector("metadata > title")?.textContent?.trim() || undefined;
		const manifest = new Map<string, string>();
		doc.querySelectorAll("manifest > item").forEach((item) => {
			const id = item.getAttribute("id");
			const href = item.getAttribute("href");
			if (id && href) manifest.set(id, href);
		});
		const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
		doc.querySelectorAll("spine > itemref").forEach((ref) => {
			const idref = ref.getAttribute("idref");
			const href = idref ? manifest.get(idref) : null;
			if (href) spineHrefs.push(resolvePath(opfDir + href));
		});
	}

	// 3. 兜底：无 spine 时按路径排序收集所有 XHTML/HTML，
	//    但排除导航页/目录页/封面页，避免把目录当正文导入
	if (spineHrefs.length === 0) {
		const NON_CONTENT_PATTERN = /(^|\/)(nav|toc|contents?|cover|titlepage|copyright)(\.[^/]*)?$/i;
		spineHrefs = Object.keys(files)
			.filter((p) => /\.(xhtml|html)$/i.test(p))
			.filter((p) => !NON_CONTENT_PATTERN.test(normalizeZipPath(p)))
			.sort();
	}

	// 4. 逐文件提取正文
	const chapterTexts: string[] = [];
	for (const href of spineHrefs) {
		const raw = readText(href);
		if (!raw) continue;
		const text = extractXhtmlText(raw);
		if (text.trim()) chapterTexts.push(text.trim());
	}

	const text = chapterTexts.join("\n\n");
	if (!text) {
		throw new Error("EPUB 中未解析到正文内容");
	}
	return { title, text };
}

/** 匹配图片 data URL（支持 jpeg/jpg/png/webp/gif） */
const IMAGE_DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;

interface DecodedImage {
	bytes: Uint8Array;
	mediaType: string;
	extension: string;
}

/** 将 data URL 解码为二进制与媒体类型，无法识别时返回 null */
function decodeImageDataUrl(dataUrl: string): DecodedImage | null {
	const match = IMAGE_DATA_URL_RE.exec(dataUrl.trim());
	if (!match) return null;
	try {
		const binary = atob(match[2].replace(/\s/g, ""));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		const raw = match[1].toLowerCase();
		const mediaType = raw === "image/jpg" ? "image/jpeg" : raw;
		const extension = mediaType.includes("png")
			? "png"
			: mediaType.includes("webp")
				? "webp"
				: mediaType.includes("gif")
					? "gif"
					: "jpg";
		return { bytes, mediaType, extension };
	} catch {
		return null;
	}
}

/** 封面页 XHTML：整页展示封面图，供阅读器在翻开书时首先呈现 */
function buildCoverPageXhtml(coverSrc: string, lang: string): string {
	return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}">
<head>
  <title>封面</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body class="cover-page">
  <img src="${coverSrc}" alt="封面" class="cover-image"/>
</body>
</html>`;
}

/** 图片相关 CSS（追加到基础排版样式后） */
const IMAGE_CSS = `
.cover-page { margin: 0; padding: 0; text-align: center; }
.cover-image { max-width: 100%; height: auto; }
.character-avatar { max-width: 200px; max-height: 300px; }
.character-shots { margin: 0.5em 0; }
.character-shot { display: inline-block; margin: 0.4em 0.4em 0 0; vertical-align: top; }
.character-shot img { max-width: 160px; max-height: 240px; }
.character-shot figcaption { font-size: 0.85em; text-align: center; }
.event-image { max-width: 300px; max-height: 200px; object-fit: cover; margin: 0.3em 0; }`;

/**
 * 由章节文本生成 EPUB 电子书二进制
 * @param title 书名
 * @param chapters 章节列表（title 为章节标题，content 为正文，段落以换行分隔）
 * @param appendix 附录数据（角色信息、大事记等），会附加到文档最后
 */
export function buildEpub(
	title: string,
	chapters: EpubChapter[],
	appendix?: EpubAppendix,
	language: "zh" | "en" = "zh",
): Uint8Array {
	const uid = `novel-proofreader-${Date.now()}`;
	// 书内语言标记：影响 Kindle/Apple Books 的断词、连字与朗读发音
	const lang = language === "en" ? "en" : "zh";
	const chapterFiles: Record<string, Uint8Array> = {};
	const imageFiles: Record<string, Uint8Array> = {};
	const navItems: string[] = [];
	const manifestItems: string[] = [];
	const imageManifestItems: string[] = [];
	const spineItems: string[] = [];

	// 正文目录页面（toc.xhtml），点击章节标题跳转对应位置
	const tocLinks: string[] = [];
	let imageSeq = 0;

	/** 将图片 data URL 写入 imageFiles 并返回相对 OEBPS 的路径，无法识别时返回 null */
	const addImage = (dataUrl: string): string | null => {
		const decoded = decodeImageDataUrl(dataUrl);
		if (!decoded) return null;
		const seq = imageSeq++;
		const imgPath = `images/img-${seq}.${decoded.extension}`;
		imageFiles[`OEBPS/${imgPath}`] = decoded.bytes;
		imageManifestItems.push(`    <item id="img-${seq}" href="${imgPath}" media-type="${decoded.mediaType}"/>`);
		return imgPath;
	};

	// 封面图：写入 cover-image 资源（含 properties="cover-image" 供书架缩略图）与封面页，
	// 封面页稍后插入 spine 最前（在目录页之前）
	let coverPageReady = false;
	if (appendix?.cover) {
		const decoded = decodeImageDataUrl(appendix.cover);
		if (decoded) {
			const coverImgPath = `images/cover.${decoded.extension}`;
			imageFiles[`OEBPS/${coverImgPath}`] = decoded.bytes;
			imageManifestItems.push(
				`    <item id="cover-image" href="${coverImgPath}" media-type="${decoded.mediaType}" properties="cover-image"/>`,
			);
			chapterFiles["OEBPS/cover.xhtml"] = strToU8(buildCoverPageXhtml(coverImgPath, lang));
			coverPageReady = true;
		}
	}

	chapters.forEach((ch, i) => {
		const fileName = `ch${String(i + 1).padStart(3, "0")}.xhtml`;
		const paras = ch.content
			.split("\n")
			.filter((p) => p.trim() !== "")
			.map((p) => `    <p>${escapeXml(p.trim())}</p>`)
			.join("\n");
		chapterFiles[`OEBPS/${fileName}`] = strToU8(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}">
<head>
  <title>${escapeXml(ch.title)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1>${escapeXml(ch.title)}</h1>
${paras}
</body>
</html>`);
		navItems.push(`      <li><a href="${fileName}">${escapeXml(ch.title)}</a></li>`);
		manifestItems.push(`    <item id="ch${i + 1}" href="${fileName}" media-type="application/xhtml+xml"/>`);
		spineItems.push(`    <itemref idref="ch${i + 1}"/>`);
		tocLinks.push(`    <p><a href="${fileName}">${escapeXml(ch.title)}</a></p>`);
	});

	// 附录：角色信息
	if (appendix?.characters && appendix.characters.length > 0) {
		const fileName = "appendix-characters.xhtml";
		const items = appendix.characters
			.map((c) => {
				const fields = [
					c.gender && `<p><strong>性别：</strong>${escapeXml(c.gender)}</p>`,
					c.role && `<p><strong>类型：</strong>${escapeXml(c.role)}</p>`,
					c.age && `<p><strong>年龄：</strong>${escapeXml(c.age)}</p>`,
					c.identity && `<p><strong>身份：</strong>${escapeXml(c.identity)}</p>`,
					c.personality && `<p><strong>性格：</strong>${escapeXml(c.personality)}</p>`,
					c.appearance && `<p><strong>外貌：</strong>${escapeXml(c.appearance)}</p>`,
					c.background && `<p><strong>背景：</strong>${escapeXml(c.background)}</p>`,
					c.notes && `<p><strong>小传：</strong>${escapeXml(c.notes)}</p>`,
				].filter(Boolean);
				// 角色当前头像
				const avatarPath = c.avatar ? addImage(c.avatar) : null;
				const avatarTag = avatarPath
					? `\n  <img class="character-avatar" src="${avatarPath}" alt="${escapeXml(c.name)}的头像"/>`
					: "";
				// 其他画面类型（半身照/全身照/三视图等），带标签的图集
				const shots = (c.images ?? [])
					.map((img) => ({ label: img.label, path: addImage(img.dataUrl) }))
					.filter((s) => s.path);
				const shotsTag = shots.length > 0
					? `\n  <div class="character-shots">${shots
							.map(
								(s) =>
									`<figure class="character-shot"><img src="${s.path}" alt="${escapeXml(c.name)}的${escapeXml(s.label)}"/><figcaption>${escapeXml(s.label)}</figcaption></figure>`,
							)
							.join("")}</div>`
					: "";
				return `  <h2>${escapeXml(c.name)}</h2>${avatarTag}${shotsTag}\n${fields.join("\n")}`;
			})
			.join("\n");
		chapterFiles[`OEBPS/${fileName}`] = strToU8(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}">
<head>
  <title>角色信息</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1>附录：角色信息</h1>
${items}
</body>
</html>`);
		navItems.push(`      <li><a href="${fileName}">附录：角色信息</a></li>`);
		manifestItems.push(`    <item id="appendix-characters" href="${fileName}" media-type="application/xhtml+xml"/>`);
		spineItems.push(`    <itemref idref="appendix-characters"/>`);
		tocLinks.push(`    <p><a href="${fileName}">附录：角色信息</a></p>`);
	}

	// 附录：大事记（含事件配图）
	if (appendix?.events && appendix.events.length > 0) {
		const fileName = "appendix-events.xhtml";
		const items = appendix.events
			.map((e) => {
				const meta = [
					e.volume && `[${escapeXml(e.volume)}]`,
					e.chapter && `[${escapeXml(e.chapter)}]`,
					e.timeInfo && `[${escapeXml(e.timeInfo)}]`,
				].filter(Boolean).join(" ");
				// 事件配图：嵌入图片并显示在事件文字之前
				const imagePath = e.image ? addImage(e.image) : null;
				const imageTag = imagePath
					? `\n  <img class="event-image" src="${imagePath}" alt="${escapeXml(e.title)} 配图"/>`
					: "";
				return `  <h2>${escapeXml(e.title)}</h2>${imageTag}\n  ${meta ? `<p class="meta">${meta}</p>` : ""}\n  <p>${escapeXml(e.description)}</p>`;
			})
			.join("\n");
		chapterFiles[`OEBPS/${fileName}`] = strToU8(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}">
<head>
  <title>小说大事记</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1>附录：小说大事记</h1>
${items}
</body>
</html>`);
		navItems.push(`      <li><a href="${fileName}">附录：小说大事记</a></li>`);
		manifestItems.push(`    <item id="appendix-events" href="${fileName}" media-type="application/xhtml+xml"/>`);
		spineItems.push(`    <itemref idref="appendix-events"/>`);
		tocLinks.push(`    <p><a href="${fileName}">附录：小说大事记</a></p>`);
	}

	// 附录：角色关系
	if (appendix?.relationships && appendix.relationships.length > 0) {
		const fileName = "appendix-relationships.xhtml";
		const items = appendix.relationships
			.map((r) => {
				const parts: string[] = [];
				parts.push(`  <h2>${escapeXml(r.sourceName)} ↔ ${escapeXml(r.targetName)}</h2>`);
				if (r.relationTypes.length > 0) {
					parts.push(`  <p><strong>关系：</strong>${escapeXml(r.relationTypes.join("、"))}</p>`);
				}
				if (r.sourceNicknames.length > 0) {
					parts.push(`  <p><strong>${escapeXml(r.sourceName)} 称呼 ${escapeXml(r.targetName)}：</strong>${escapeXml(r.sourceNicknames.join("、"))}</p>`);
				}
				if (r.targetNicknames.length > 0) {
					parts.push(`  <p><strong>${escapeXml(r.targetName)} 称呼 ${escapeXml(r.sourceName)}：</strong>${escapeXml(r.targetNicknames.join("、"))}</p>`);
				}
				return parts.join("\n");
			})
			.join("\n");
		chapterFiles[`OEBPS/${fileName}`] = strToU8(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}">
<head>
  <title>角色关系</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1>附录：角色关系</h1>
${items}
</body>
</html>`);
		navItems.push(`      <li><a href="${fileName}">附录：角色关系</a></li>`);
		manifestItems.push(`    <item id="appendix-relationships" href="${fileName}" media-type="application/xhtml+xml"/>`);
		spineItems.push(`    <itemref idref="appendix-relationships"/>`);
		tocLinks.push(`    <p><a href="${fileName}">附录：角色关系</a></p>`);
	}

	// 生成正文目录页面（toc.xhtml），放在正文之前
	const tocContent = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}">
<head>
  <title>目录</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1>目录</h1>
${tocLinks.join("\n")}
</body>
</html>`;
	chapterFiles["OEBPS/toc.xhtml"] = strToU8(tocContent);
	// 将目录页面插入到 manifest 和 spine 的最前面（正文之前）
	manifestItems.unshift(`    <item id="toc" href="toc.xhtml" media-type="application/xhtml+xml"/>`);
	spineItems.unshift(`    <itemref idref="toc"/>`);
	// 封面页插入到 spine 最前（在目录页之前），翻开书时首先看到封面
	if (coverPageReady) {
		manifestItems.unshift(`    <item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml"/>`);
		spineItems.unshift(`    <itemref idref="cover-page"/>`);
	}

	const baseCss =
		language === "en"
			? // 英文排版：段间距代替首行缩进，行高略紧
				"body { line-height: 1.6; margin: 1em; }\nh1 { text-align: center; font-size: 1.3em; margin: 1.5em 0 1.2em; }\np { margin: 0 0 0.8em; }"
			: "body { line-height: 1.8; margin: 1em; }\nh1 { text-align: center; font-size: 1.3em; }";

	const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
		// mimetype 必须是第一个条目且不压缩（EPUB 规范要求）
		mimetype: [strToU8("application/epub+zip"), { level: 0 }],
		"META-INF/container.xml": strToU8(`<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`),
		"OEBPS/style.css": strToU8(baseCss + IMAGE_CSS),
		"OEBPS/nav.xhtml": strToU8(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}">
<head>
  <title>目录</title>
</head>
<body>
  <nav epub:type="toc">
    <h1>目录</h1>
    <ol>
${navItems.join("\n")}
    </ol>
  </nav>
</body>
</html>`),
		"OEBPS/content.opf": strToU8(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">${escapeXml(uid)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>${lang}</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
${manifestItems.join("\n")}
${imageManifestItems.join("\n")}
  </manifest>
  <spine>
${spineItems.join("\n")}
  </spine>
</package>`),
		...chapterFiles,
		...imageFiles,
	};

	return zipSync(files, {
		level: 6,
		mtime: new Date(),
	});
}
