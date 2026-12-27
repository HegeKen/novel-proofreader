// ============================================================
// EPUB 生成与解析的往返测试
// ============================================================
import { describe, it, expect } from "vitest";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { buildEpub, parseEpub } from "../epub";

describe("epub", () => {
	const chapters = [
		{ title: "第一章 风起", content: "林晚站在村口的老槐树下。\n风吹过田野，带来远处的钟声。" },
		{ title: "第二章 云涌", content: "客栈里人声鼎沸。\n说书先生一拍醒木：\"且听下回分解。\"" },
	];

	it("生成的 EPUB 结构符合规范", () => {
		const data = buildEpub("测试小说", chapters);
		const files = unzipSync(data);
		// mimetype 必须是第一个条目
		expect(Object.keys(files)[0]).toBe("mimetype");
		expect(strFromU8(files.mimetype)).toBe("application/epub+zip");
		expect(files["META-INF/container.xml"]).toBeDefined();
		expect(files["OEBPS/content.opf"]).toBeDefined();
		expect(files["OEBPS/nav.xhtml"]).toBeDefined();
		expect(files["OEBPS/ch001.xhtml"]).toBeDefined();
		expect(files["OEBPS/ch002.xhtml"]).toBeDefined();
		// OPF 包含书名与三个 spine 条目（目录页 + 两个章节）
		const opf = strFromU8(files["OEBPS/content.opf"]);
		expect(opf).toContain("<dc:title>测试小说</dc:title>");
		expect(opf.match(/<itemref /g)?.length).toBe(3);
		// 目录页面存在且为第一个 spine 条目
		expect(files["OEBPS/toc.xhtml"]).toBeDefined();
		expect(opf).toContain('<item id="toc" href="toc.xhtml"');
	});

	it("生成后可解析回原文（往返一致）", () => {
		const data = buildEpub("测试小说", chapters);
		const parsed = parseEpub(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
		expect(parsed.title).toBe("测试小说");
		expect(parsed.text).toContain("林晚站在村口的老槐树下。");
		expect(parsed.text).toContain("风吹过田野，带来远处的钟声。");
		expect(parsed.text).toContain("客栈里人声鼎沸。");
		expect(parsed.text).toContain("且听下回分解。");
		// 章节标题保留在正文中，便于导入后按标题重新分章
		expect(parsed.text).toContain("第一章 风起");
		expect(parsed.text).toContain("第二章 云涌");
	});

	it("特殊字符（XML 敏感字符）在导出导入后保持不变", () => {
		const special = [
			{ title: "特殊字符", content: "他笑着说：\"<你好> & 再见\"。\nA < B，B > C。" },
		];
		const data = buildEpub("特殊&书名", special);
		const parsed = parseEpub(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
		expect(parsed.title).toBe("特殊&书名");
		expect(parsed.text).toContain("\"<你好> & 再见\"");
		expect(parsed.text).toContain("A < B，B > C。");
	});

	it("英文导出写入 en 语言标记与英文段落样式", () => {
		const data = buildEpub("Test Book", [{ title: "Chapter One", content: "He said hello.\nShe waved back." }], undefined, "en");
		const files = unzipSync(data);
		expect(strFromU8(files["OEBPS/content.opf"])).toContain("<dc:language>en</dc:language>");
		expect(strFromU8(files["OEBPS/ch001.xhtml"])).toContain('xml:lang="en"');
		expect(strFromU8(files["OEBPS/nav.xhtml"])).toContain('xml:lang="en"');
		expect(strFromU8(files["OEBPS/style.css"])).toContain("margin: 0 0 0.8em");
	});

	it("无任何 XHTML 正文时抛出异常", () => {
		// 构造一个只有元数据、没有正文文件的 EPUB
		const data = zipSync({
			mimetype: [strToU8("application/epub+zip"), { level: 0 as const }],
			"META-INF/container.xml": strToU8(
				'<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
			),
			"OEBPS/content.opf": strToU8(
				'<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">x</dc:identifier><dc:title>空书</dc:title><dc:language>zh</dc:language></metadata><manifest></manifest><spine></spine></package>',
			),
		});
		expect(() =>
			parseEpub(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer),
		).toThrow();
	});

	// 1×1 透明 PNG，用于测试图片嵌入
	const TINY_PNG =
		"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

	it("封面图嵌入为 cover-image 资源与封面页，并位于 spine 最前", () => {
		const data = buildEpub("带封面", chapters, { cover: TINY_PNG });
		const files = unzipSync(data);
		const opf = strFromU8(files["OEBPS/content.opf"]);
		// 封面图资源带 cover-image 属性
		expect(opf).toContain('properties="cover-image"');
		expect(files["OEBPS/images/cover.png"]).toBeDefined();
		// 封面页存在并在 spine 最前（在目录页之前）
		expect(files["OEBPS/cover.xhtml"]).toBeDefined();
		expect(opf).toContain('<item id="cover-page"');
		const spineMatch = opf.match(/<spine>([\s\S]*?)<\/spine>/);
		const spine = spineMatch ? spineMatch[1] : "";
		expect(spine.indexOf("cover-page")).toBeLessThan(spine.indexOf('idref="toc"'));
		// 封面页引用封面图
		expect(strFromU8(files["OEBPS/cover.xhtml"])).toContain('src="images/cover.png"');
	});

	it("角色头像与画面类型图片嵌入附录页", () => {
		const data = buildEpub("带角色图", chapters, {
			characters: [
				{
					name: "林雪",
					gender: "女",
					avatar: TINY_PNG,
					images: [
						{ label: "半身照", dataUrl: TINY_PNG },
						{ label: "三视图", dataUrl: TINY_PNG },
					],
				},
			],
		});
		const files = unzipSync(data);
		const opf = strFromU8(files["OEBPS/content.opf"]);
		const appendix = strFromU8(files["OEBPS/appendix-characters.xhtml"]);
		// 头像 + 两张画面类型图共 3 个图片资源
		expect(opf.match(/<item id="img-\d+"/g)?.length).toBe(3);
		expect(Object.keys(files).filter((p) => p.startsWith("OEBPS/images/img-")).length).toBe(3);
		// 附录页包含头像图与图集标签
		expect(appendix).toContain('class="character-avatar"');
		expect(appendix).toContain("半身照");
		expect(appendix).toContain("三视图");
		expect(appendix).toContain("林雪");
	});

	it("无封面与无图片时不生成图片资源与封面页", () => {
		const data = buildEpub("纯文本", chapters);
		const files = unzipSync(data);
		const opf = strFromU8(files["OEBPS/content.opf"]);
		expect(opf).not.toContain("cover-image");
		expect(opf).not.toContain("cover-page");
		expect(files["OEBPS/cover.xhtml"]).toBeUndefined();
		expect(Object.keys(files).filter((p) => p.startsWith("OEBPS/images/")).length).toBe(0);
	});

	it("事件配图嵌入大事记附录并显示在文字之前", () => {
		const data = buildEpub("带事件图", chapters, {
			events: [
				{ title: "青云门拜师", description: "林雪正式拜入青云门。", image: TINY_PNG },
				{ title: "无图事件", description: "没有配图的事件。" },
			],
		});
		const files = unzipSync(data);
		const opf = strFromU8(files["OEBPS/content.opf"]);
		const events = strFromU8(files["OEBPS/appendix-events.xhtml"]);
		// 只有带图的事件产生一个图片资源
		expect(opf.match(/<item id="img-\d+"/g)?.length).toBe(1);
		expect(Object.keys(files).filter((p) => p.startsWith("OEBPS/images/img-")).length).toBe(1);
		// 配图 img 标签位于事件标题之后、描述文字之前
		expect(events).toContain('class="event-image"');
		const headingIndex = events.indexOf("<h2>青云门拜师</h2>");
		const imageIndex = events.indexOf('class="event-image"');
		const descIndex = events.indexOf("林雪正式拜入青云门。");
		expect(headingIndex).toBeGreaterThanOrEqual(0);
		expect(imageIndex).toBeGreaterThan(headingIndex);
		expect(descIndex).toBeGreaterThan(imageIndex);
	});
});
