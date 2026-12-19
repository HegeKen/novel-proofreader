// ============================================================
// 安全存储工具 — AES-GCM 加密 + localStorage 持久化
// ============================================================
import { logger } from './logger';

const STORAGE_PREFIX = 'secure-';
const DB_NAME = 'novel-proofreader-keys';
const STORE_NAME = 'crypto-keys';
const KEY_ID = 'master-key';

// 内存缓存，保持同步 API 兼容性
const memoryCache = new Map<string, string>();
let cryptoKey: CryptoKey | null = null;
let initPromise: Promise<void> | null = null;

// crypto.subtle 仅在安全上下文（HTTPS / localhost）可用；
// 通过 http://<局域网IP> 访问时为 undefined，此时降级为明文存储
const subtleAvailable = typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';

/** 当前环境是否启用了 AES-GCM 加密（false 表示已降级为明文存储） */
export function isSecureStorageEncrypted(): boolean {
	return subtleAvailable;
}

// v0.10.x 及以前的 XOR 密钥，仅用于一次性迁移旧数据
const LEGACY_XOR_KEY = 'novel-proofreader-secure-key';

/** 旧版 XOR 解密，仅用于迁移历史数据 */
function legacyXorDecrypt(data: string): string {
	let result = '';
	for (let i = 0; i < data.length; i++) {
		result += String.fromCharCode(data.charCodeAt(i) ^ LEGACY_XOR_KEY.charCodeAt(i % LEGACY_XOR_KEY.length));
	}
	return result;
}

/** 迁移安全阀：只接受可打印 ASCII（API Key 均为 ASCII），避免把乱码当成配置项 */
function isPrintableAscii(value: string): boolean {
	if (value.length === 0) return false;
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code < 0x20 || code > 0x7e) return false;
	}
	return true;
}

/** 原始值是否含控制字符（旧版 XOR 密文的特征；AES-GCM 的 base64 与明文都不含） */
function hasControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		if (value.charCodeAt(i) < 0x20) return true;
	}
	return false;
}

// IndexedDB 用于存储加密密钥（比 localStorage 更安全）
function openDB(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB_NAME, 1);
		req.onupgradeneeded = () => {
			req.result.createObjectStore(STORE_NAME);
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

async function loadOrCreateKey(): Promise<CryptoKey> {
	const db = await openDB();
	const tx = db.transaction(STORE_NAME, 'readonly');
	const store = tx.objectStore(STORE_NAME);

	return new Promise((resolve, reject) => {
		const req = store.get(KEY_ID);
		req.onsuccess = async () => {
			if (req.result) {
				const keyData = req.result as JsonWebKey;
				const key = await crypto.subtle.importKey(
					'jwk', keyData, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt'],
				);
				resolve(key);
			} else {
				const key = await crypto.subtle.generateKey(
					{ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'],
				);
				const exported = await crypto.subtle.exportKey('jwk', key);
				const writeTx = db.transaction(STORE_NAME, 'readwrite');
				writeTx.objectStore(STORE_NAME).put(exported, KEY_ID);
				resolve(key);
			}
		};
		req.onerror = () => reject(req.error);
	});
}

async function ensureKey(): Promise<CryptoKey | null> {
	if (!subtleAvailable) return null;
	if (cryptoKey) return cryptoKey;
	cryptoKey = await loadOrCreateKey();
	return cryptoKey;
}

/** 密文标记：用于区分「已加密的值」与「非安全上下文下存的明文」 */
const CIPHER_PREFIX = 'enc1:';

async function encrypt(plaintext: string): Promise<string> {
	const key = await ensureKey();
	// 降级：非安全上下文下直接存储明文
	if (!key) return plaintext;
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const encoded = new TextEncoder().encode(plaintext);
	const ciphertext = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv }, key, encoded,
	);
	const combined = new Uint8Array(iv.length + ciphertext.byteLength);
	combined.set(iv, 0);
	combined.set(new Uint8Array(ciphertext), iv.length);
	return CIPHER_PREFIX + btoa(String.fromCharCode(...combined));
}

async function decrypt(stored: string): Promise<string> {
	const key = await ensureKey();
	// 没有密钥时不能把密文当明文返回，交给调用方按「无法解密」处理
	if (!key) throw new Error('当前环境不支持解密（非安全上下文）');
	const cipherBase64 = stored.startsWith(CIPHER_PREFIX)
		? stored.slice(CIPHER_PREFIX.length)
		: stored;
	const combined = Uint8Array.from(atob(cipherBase64), c => c.charCodeAt(0));
	const iv = combined.slice(0, 12);
	const ciphertext = combined.slice(12);
	const plaintext = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv }, key, ciphertext,
	);
	return new TextDecoder().decode(plaintext);
}

/** 值是否像 AES 密文（base64 容器），用于区分「历史密文」与「历史明文」 */
function isLikelyCiphertext(value: string): boolean {
	return /^[A-Za-z0-9+/=]+$/.test(value) && value.length >= 24 && value.length % 4 === 0;
}

/**
 * 读取并解密一条记录。
 * 解密顺序：AES-GCM → 旧版 XOR（仅当原始值含控制字符，即确实是旧密文）。
 * 都失败时返回 null 且**不删除原值**，避免历史数据被静默丢弃（用户重新填写后会自动覆盖）。
 */
async function readAndDecrypt(
	encrypted: string,
): Promise<{ value: string; needsRewrite: boolean } | null> {
	const key = await ensureKey();
	// 非安全上下文：只能读明文；带密文标记的记录明确返回不可用，
	// 避免把 base64 密文当成 API Key 发给模型接口
	if (!key) {
		if (encrypted.startsWith(CIPHER_PREFIX)) {
			logger.warn('[SecureStorage] 当前为非安全上下文，无法解密已加密的配置；请使用 HTTPS 或 localhost 访问');
			return null;
		}
		return { value: encrypted, needsRewrite: false };
	}
	try {
		return { value: await decrypt(encrypted), needsRewrite: !encrypted.startsWith(CIPHER_PREFIX) };
	} catch {
		// 旧版 XOR 密文通常含控制字符；AES 的 base64 容器与明文都不含，可安全区分
		if (hasControlChars(encrypted)) {
			const legacy = legacyXorDecrypt(encrypted);
			if (isPrintableAscii(legacy)) {
				logger.warn('[SecureStorage] 检测到旧版加密数据，已自动迁移为 AES-GCM');
				return { value: legacy, needsRewrite: true };
			}
		}
		// 非安全上下文时期写入的明文：按明文返回并标记重写为密文
		if (!encrypted.startsWith(CIPHER_PREFIX) && !isLikelyCiphertext(encrypted)) {
			return { value: encrypted, needsRewrite: true };
		}
		logger.warn('[SecureStorage] 存在无法解密的历史数据，已保留原值；重新填写该配置后会自动覆盖');
		return null;
	}
}

/** 把明文重新加密后写回（用于旧数据迁移） */
async function rewriteEncrypted(key: string, plaintext: string): Promise<void> {
	const encrypted = await encrypt(plaintext);
	localStorage.setItem(`${STORAGE_PREFIX}${key}`, encrypted);
}

// ============================================================
// 同步 API（基于内存缓存，写入时异步持久化）
// ============================================================

/** 从 localStorage 迁移旧版（XOR/明文）数据到加密存储 */
async function migrateOldData(): Promise<void> {
	try {
		for (let i = 0; i < localStorage.length; i++) {
			const rawKey = localStorage.key(i);
			if (rawKey?.startsWith(STORAGE_PREFIX)) {
				const realKey = rawKey.slice(STORAGE_PREFIX.length);
				const oldData = localStorage.getItem(rawKey);
				if (oldData && !memoryCache.has(realKey)) {
					const result = await readAndDecrypt(oldData);
					if (!result) continue;
					memoryCache.set(realKey, result.value);
					if (result.needsRewrite) {
						await rewriteEncrypted(realKey, result.value);
					}
				}
			}
		}
	} catch (e) {
		logger.errorGeneric('secureStorage - Migration failed:', e);
	}
}

function ensureInit(): void {
	if (!initPromise) {
		if (!subtleAvailable) {
			logger.warn('[SecureStorage] crypto.subtle 不可用（非安全上下文），敏感配置将以明文存储；请通过 HTTPS 或 localhost 访问以启用 AES-GCM 加密');
		}
		initPromise = ensureKey().then(() => migrateOldData());
	}
}

/**
 * 预加载所有安全存储数据到内存缓存
 * 必须在应用初始化时调用，确保后续同步读取能拿到数据
 */
export async function preloadSecureStorage(): Promise<void> {
	ensureInit();
	await initPromise!;
	try {
		const keysToLoad: string[] = [];
		for (let i = 0; i < localStorage.length; i++) {
			const rawKey = localStorage.key(i);
			if (rawKey?.startsWith(STORAGE_PREFIX)) {
				keysToLoad.push(rawKey.slice(STORAGE_PREFIX.length));
			}
		}
		for (const key of keysToLoad) {
			if (!memoryCache.has(key)) {
				const encrypted = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
				if (encrypted) {
					const result = await readAndDecrypt(encrypted);
					if (!result) continue;
					memoryCache.set(key, result.value);
					if (result.needsRewrite) {
						await rewriteEncrypted(key, result.value);
					}
				}
			}
		}
	} catch (e) {
		logger.errorGeneric('secureStorage - Preload failed:', e);
	}
}

/**
 * 安全存储敏感数据（加密后存储）
 * 写入内存缓存（同步）+ 异步持久化到 localStorage
 */
export async function secureStorageSetAsync(key: string, value: string): Promise<boolean> {
	try {
		memoryCache.set(key, value);
		ensureInit();
		await initPromise!;
		const encrypted = await encrypt(value);
		localStorage.setItem(`${STORAGE_PREFIX}${key}`, encrypted);
		return true;
	} catch (e) {
		logger.errorGeneric('secureStorage - Failed to set:', e);
		return false;
	}
}

export function secureStorageSet(key: string, value: string): boolean {
	memoryCache.set(key, value);
	void secureStorageSetAsync(key, value);
	return true;
}

/**
 * 读取安全存储的数据
 * 优先从内存缓存读取，缓存未命中则从 localStorage 解密
 */
export function secureStorageGet(key: string): string | null {
	try {
		if (memoryCache.has(key)) {
			return memoryCache.get(key)!;
		}
		const encrypted = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
		if (encrypted === null) return null;
		// 异步解密并缓存（首次读取可能稍慢）
		ensureInit();
		initPromise!.then(async () => {
			const result = await readAndDecrypt(encrypted);
			if (!result) return;
			memoryCache.set(key, result.value);
			if (result.needsRewrite) {
				try {
					await rewriteEncrypted(key, result.value);
				} catch (e) {
					logger.errorGeneric('secureStorage - Rewrite failed:', e);
				}
			}
		});
		return null;
	} catch (e) {
		logger.errorGeneric('secureStorage - Failed to get:', e);
		return null;
	}
}
