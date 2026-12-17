// ============================================================
// 小说元数据离线解析单元测试
// ============================================================
import { describe, expect, it } from "vitest";
import { parseNovelMetaFromText, parseNovelTags } from "../novelMetaParser";

describe("parseNovelTags", () => {
	it("支持逗号、顿号、空格分隔并去重", () => {
		expect(parseNovelTags("悬疑、科幻, 群像 悬疑")).toEqual(["悬疑", "科幻", "群像"]);
	});

	it("过滤空项与超长标签", () => {
		expect(parseNovelTags(",,、 " + "很".repeat(30) + "、正常")).toEqual(["正常"]);
	});

	it("支持分号、竖线、斜杠与井号分隔", () => {
		expect(parseNovelTags("悬疑;群像；科幻|奇幻/武侠#言情")).toEqual([
			"悬疑",
			"群像",
			"科幻",
			"奇幻",
			"武侠",
			"言情",
		]);
	});

	it("去除标签两端引号与括号", () => {
		expect(parseNovelTags("「悬疑」、【科幻】、“群像”")).toEqual(["悬疑", "科幻", "群像"]);
	});

	it("最多保留 10 个标签", () => {
		const input = Array.from({ length: 12 }, (_, i) => `标签${i + 1}`).join("、");
		const tags = parseNovelTags(input);
		expect(tags).toHaveLength(10);
		expect(tags[0]).toBe("标签1");
		expect(tags[9]).toBe("标签10");
	});

	it("输入为空白或仅分隔符时返回空数组", () => {
		expect(parseNovelTags("")).toEqual([]);
		expect(parseNovelTags("、，; #")).toEqual([]);
	});
});

describe("parseNovelMetaFromText", () => {
	it("识别书名、作者、简介、标签", () => {
		const text = [
			"书名：长夜将明",
			"作者：林深",
			"标签：悬疑、科幻、群像",
			"简介：一座被浓雾封锁的城市。",
			"真相藏在每个人的记忆里。",
			"",
			"第一章 雾起",
			"正文开始。",
		].join("\n");
		expect(parseNovelMetaFromText(text)).toEqual({
			name: "长夜将明",
			author: "林深",
			description: "一座被浓雾封锁的城市。\n真相藏在每个人的记忆里。",
			tags: ["悬疑", "科幻", "群像"],
		});
	});

	it("兼容全角冒号、书名号与作者后缀", () => {
		const text = "《书名》：山海旧事\n作者：青梧 著\n简介：一段旧事。\n标签：#古风 #志怪";
		expect(parseNovelMetaFromText(text)).toEqual({
			name: "山海旧事",
			author: "青梧",
			description: "一段旧事。",
			tags: ["古风", "志怪"],
		});
	});

	it("首行为《书名》时兜底识别名称", () => {
		const text = "《星海孤舟》\n作者：南川\n\n第一章 启航\n正文";
		const guess = parseNovelMetaFromText(text);
		expect(guess.name).toBe("星海孤舟");
		expect(guess.author).toBe("南川");
		expect(guess.description).toBeUndefined();
	});

	it("没有元数据时返回空对象", () => {
		expect(parseNovelMetaFromText("夜色渐深，雨下得很大。\n他推开了门。")).toEqual({});
	});

	it("空文本或纯空白文本返回空对象", () => {
		expect(parseNovelMetaFromText("")).toEqual({});
		expect(parseNovelMetaFromText("   \n\t\n\u3000")).toEqual({});
	});

	it("兼容 CRLF 换行、全角空格与 BOM / 零宽字符", () => {
		const text = "\ufeff书名：\u3000长夜将明\r\n作者　：\u200b林深\r\n\r\n正文";
		expect(parseNovelMetaFromText(text)).toEqual({
			name: "长夜将明",
			author: "林深",
		});
	});

	it("支持多种字段别名", () => {
		const text = [
			"小说名称：雾港",
			"著者：闻笛",
			"文案：港口终年大雾。",
			"分类：悬疑;都市",
		].join("\n");
		expect(parseNovelMetaFromText(text)).toEqual({
			name: "雾港",
			author: "闻笛",
			description: "港口终年大雾。",
			tags: ["悬疑", "都市"],
		});
	});

	it("字段顺序打乱时仍能识别", () => {
		const text = "标签：奇幻\n简介：少年远行。\n作者：白露\n作品名：远山行";
		expect(parseNovelMetaFromText(text)).toEqual({
			name: "远山行",
			author: "白露",
			description: "少年远行。",
			tags: ["奇幻"],
		});
	});

	it("同字段重复出现时保留首个非空结果", () => {
		const text = "书名：甲\n书名：乙\n作者：A\n作者：B\n标签：标签一\n标签：标签二";
		const guess = parseNovelMetaFromText(text);
		expect(guess.name).toBe("甲");
		expect(guess.author).toBe("A");
		expect(guess.tags).toEqual(["标签一"]);
	});

	it("字段值为空时不填充对应字段", () => {
		expect(parseNovelMetaFromText("书名：\n作者：\n简介：\n标签：")).toEqual({});
	});

	it("清理书名与作者两端的书名号、引号和作者后缀", () => {
		const text = "标题：「长夜」\n原作者：“林深” 编著";
		expect(parseNovelMetaFromText(text)).toEqual({
			name: "长夜",
			author: "林深",
		});
	});

	it("书名超过 60 字、作者超过 40 字时忽略", () => {
		const text = `书名：${"长".repeat(61)}\n作者：${"名".repeat(41)}`;
		expect(parseNovelMetaFromText(text)).toEqual({});
	});

	it("简介字段为空时从下一行开始收集多行内容", () => {
		const text = "简介：\n第一段。\n第二段。\n\n作者：林深";
		expect(parseNovelMetaFromText(text)).toEqual({
			author: "林深",
			description: "第一段。\n第二段。",
		});
	});

	it("简介内单个空行继续收集，连续空行结束收集", () => {
		const text = [
			"简介：第一段。",
			"",
			"第二段。",
			"",
			"",
			"不应收录的正文。",
		].join("\n");
		expect(parseNovelMetaFromText(text)).toEqual({
			description: "第一段。\n第二段。",
		});
	});

	it("简介遇到章节标题时停止且不收录章节及正文", () => {
		const text = "简介：故事开始。\n第二章 风暴\n章节正文不该进入简介";
		expect(parseNovelMetaFromText(text)).toEqual({
			description: "故事开始。",
		});
	});

	it("简介遇到分隔线时停止", () => {
		for (const separator of ["---", "===", "***"]) {
			const text = `简介：简介内容。\n${separator}\n正文不该进入简介`;
			expect(parseNovelMetaFromText(text)).toEqual({
				description: "简介内容。",
			});
		}
	});

	it("英文 Chapter / Part 章节行同样终止简介", () => {
		expect(parseNovelMetaFromText("简介：内容。\nChapter 1\n正文")).toEqual({
			description: "内容。",
		});
		expect(parseNovelMetaFromText("简介：内容。\nPart 2\n正文")).toEqual({
			description: "内容。",
		});
	});

	it("简介超过 2000 字时截断", () => {
		const longDescription = "字".repeat(2500);
		const guess = parseNovelMetaFromText(`简介：${longDescription}`);
		expect(guess.description).toHaveLength(2000);
	});

	it("书名兜底只匹配独立成行的书名号文本", () => {
		const standalone = parseNovelMetaFromText("《星海孤舟》\n正文");
		expect(standalone.name).toBe("星海孤舟");

		const inline = parseNovelMetaFromText("他合上了《星海孤舟》这本书。\n正文");
		expect(inline.name).toBeUndefined();
	});

	it("已识别到书名时兜底不会覆盖", () => {
		const guess = parseNovelMetaFromText("书名：正名\n《别名》\n正文");
		expect(guess.name).toBe("正名");
	});

	it("只扫描前 4000 字符", () => {
		const text = `${"正".repeat(4000)}\n作者：隐藏`;
		expect(parseNovelMetaFromText(text)).toEqual({});
	});

	it("只扫描前 60 行", () => {
		const filler = Array.from({ length: 60 }, () => "正文行").join("\n");
		const text = `${filler}\n作者：隐藏在第六十一行`;
		expect(parseNovelMetaFromText(text)).toEqual({});
	});

	it("正文中的字段样式文本不会越界干扰已识别字段", () => {
		const text = [
			"书名：正文名",
			"作者：林深",
			"",
			"第一章 开始",
			"正文里写着：",
			"作者：别的名字",
		].join("\n");
		const guess = parseNovelMetaFromText(text);
		expect(guess.name).toBe("正文名");
		expect(guess.author).toBe("林深");
	});
});
