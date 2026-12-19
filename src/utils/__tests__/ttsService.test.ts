// ============================================================
// TTS 服务测试 — 覆盖音频缓存键、缓存淘汰与剧本文本解析
// ============================================================
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { TTSConfig } from "../../types";

// ttsService 顶层依赖 Tauri IPC 与 store，测试只覆盖缓存与解析纯逻辑
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { audioCache, parseScriptContent } = await import("../ttsService");

function makeConfig(overrides: Partial<TTSConfig> = {}): TTSConfig {
	return {
		provider: "cloud",
		apiKey: "",
		baseUrl: "",
		model: "",
		voice: "冰糖",
		speed: 1,
		volume: 1,
		audioCacheEnabled: true,
		cloudVoiceMode: "default",
		localEngine: "base",
		localModelPath: "",
		localSpeakerRefPath: "",
		localLanguage: "",
		voiceDesignModelPath: "",
		voiceDesignCodecPath: "",
		voiceDesignInstruct: "",
		externalTtsBaseUrl: "",
		externalTtsModel: "",
		externalTtsVoice: "",
		externalTtsMaleVoice: "",
		externalTtsFemaleVoice: "",
		externalTtsEmotionTags: false,
		externalTtsInstructions: "",
		externalTtsLanguage: "",
		...overrides,
	} as TTSConfig;
}

describe("audioCache", () => {
	beforeEach(() => {
		audioCache.clear();
	});

	it("相同文本与配置生成相同缓存键", () => {
		const config = makeConfig();
		expect(audioCache.generateKey("你好", config)).toBe(audioCache.generateKey("你好", config));
	});

	it("不同文本生成不同缓存键", () => {
		const config = makeConfig();
		expect(audioCache.generateKey("你好", config)).not.toBe(audioCache.generateKey("再见", config));
	});

	it("语速、音量变化会使缓存失效", () => {
		const base = makeConfig();
		const faster = makeConfig({ speed: 1.5 });
		const louder = makeConfig({ volume: 0.5 });
		expect(audioCache.generateKey("你好", base)).not.toBe(audioCache.generateKey("你好", faster));
		expect(audioCache.generateKey("你好", base)).not.toBe(audioCache.generateKey("你好", louder));
	});

	it("替换词指纹变化会使缓存失效", () => {
		const config = makeConfig();
		expect(audioCache.generateKey("你好", config)).toContain(":replace:");
	});

	it("方言与音色设计描述参与缓存键", () => {
		const plain = makeConfig();
		const dialect = makeConfig({ dialect: "四川" } as Partial<TTSConfig>);
		const designed = makeConfig();
		expect(audioCache.generateKey("你好", plain)).not.toBe(audioCache.generateKey("你好", dialect));
		expect(audioCache.generateKey("你好", plain)).not.toBe(
			audioCache.generateKey("你好", designed, undefined, "低沉男声"),
		);
	});

	it("本地 Base 引擎的参考音频变化会使缓存失效", () => {
		const a = makeConfig({ provider: "local", localSpeakerRefPath: "/a.wav" } as Partial<TTSConfig>);
		const b = makeConfig({ provider: "local", localSpeakerRefPath: "/b.wav" } as Partial<TTSConfig>);
		expect(audioCache.generateKey("你好", a)).not.toBe(audioCache.generateKey("你好", b));
	});

	it("外部 TTS 服务的模型变化会使缓存失效", () => {
		const a = makeConfig({ provider: "external", externalTtsModel: "m1" } as Partial<TTSConfig>);
		const b = makeConfig({ provider: "external", externalTtsModel: "m2" } as Partial<TTSConfig>);
		expect(audioCache.generateKey("你好", a)).not.toBe(audioCache.generateKey("你好", b));
	});

	it("缓存开启时写入后可读回", () => {
		const config = makeConfig();
		const key = audioCache.generateKey("你好", config);
		const buffer = new ArrayBuffer(8);
		audioCache.set(key, buffer, config);
		expect(audioCache.get(key, config)).toBe(buffer);
		expect(audioCache.getSize()).toBe(1);
	});

	it("缓存关闭时不写入也不读取", () => {
		const config = makeConfig({ audioCacheEnabled: false });
		const key = audioCache.generateKey("你好", config);
		audioCache.set(key, new ArrayBuffer(8), config);
		expect(audioCache.getSize()).toBe(0);
		expect(audioCache.get(key, config)).toBeUndefined();
	});

	it("未命中时返回 undefined", () => {
		const config = makeConfig();
		expect(audioCache.get("不存在的键", config)).toBeUndefined();
	});

	it("缓存条目过期后失效", () => {
		const config = makeConfig();
		const key = audioCache.generateKey("你好", config);
		audioCache.set(key, new ArrayBuffer(8), config);
		// 缓存有效期 30 分钟，伪造时间推进 31 分钟
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60 * 1000);
		try {
			expect(audioCache.get(key, config)).toBeUndefined();
		} finally {
			nowSpy.mockRestore();
		}
		expect(audioCache.getSize()).toBe(0);
	});

	it("clear 后缓存为空", () => {
		const config = makeConfig();
		audioCache.set(audioCache.generateKey("你好", config), new ArrayBuffer(8), config);
		audioCache.clear();
		expect(audioCache.getSize()).toBe(0);
	});
});

describe("parseScriptContent", () => {
	it("解析标准对白并提取角色名", () => {
		const result = parseScriptContent("张强：你好。\n李雪：好久不见。");
		expect(result.characters).toEqual(["张强", "李雪"]);
		expect(result.dialogues).toHaveLength(2);
		expect(result.dialogues[0]).toMatchObject({ character: "张强", text: "你好。" });
		expect(result.dialogues[1]).toMatchObject({ character: "李雪", text: "好久不见。" });
	});

	it("角色名去重并按字符码点排序", () => {
		const result = parseScriptContent("张强：第一句。\n张强：第二句。\n李雪：第三句。");
		// 排序使用默认字符码点比较，中文按 Unicode 顺序
		expect(result.characters).toEqual(Array.from(new Set(["张强", "李雪"])).sort());
		expect(result.characters).toHaveLength(2);
		expect(result.dialogues).toHaveLength(3);
	});

	it("忽略动作、场景、转场与内心独白", () => {
		const result = parseScriptContent("【动作】：他转身离开。\n【场景】：深夜的街道。\n【转场】：三天后。\n【内心独白】：我该怎么办。\n张强：说话。");
		expect(result.characters).toEqual(["张强"]);
		expect(result.dialogues).toHaveLength(1);
	});

	it("忽略空行与无冒号行", () => {
		const result = parseScriptContent("这是旁白。\n\n张强：你好。\n没有冒号的行");
		expect(result.dialogues).toHaveLength(1);
	});

	it("忽略只有角色名没有内容的行", () => {
		const result = parseScriptContent("张强：");
		expect(result.dialogues).toHaveLength(0);
	});

	it("支持可选方括号包裹角色名", () => {
		// 正则使用全角冒号「：」，半角冒号不匹配
		const result = parseScriptContent("【张强】：你好\n李雪：你好");
		expect(result.dialogues).toHaveLength(2);
		expect(result.dialogues[0]).toMatchObject({ character: "张强", text: "你好" });
		expect(result.dialogues[1]).toMatchObject({ character: "李雪", text: "你好" });
	});

	it("半角冒号不识别为对白", () => {
		const result = parseScriptContent("李雪: 你好");
		expect(result.dialogues).toHaveLength(0);
	});

	it("对白索引按顺序递增", () => {
		const result = parseScriptContent("A：一\nB：二\nA：三");
		expect(result.dialogues.map((d) => d.index)).toEqual([0, 1, 2]);
	});

	it("空文本返回空结果", () => {
		const result = parseScriptContent("");
		expect(result.characters).toEqual([]);
		expect(result.dialogues).toEqual([]);
	});
});
