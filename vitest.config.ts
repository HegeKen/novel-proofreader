import { defineConfig } from 'vitest/config'
import { readFileSync } from 'node:fs'

// 测试环境不走 vite.config.ts 的 define，需在此补齐编译期常量
const packageJson = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'))

export default defineConfig({
	test: {
		environment: 'jsdom',
		globals: true,
	},
	define: {
		__APP_VERSION__: JSON.stringify(packageJson.version),
		__PROOFREADER_WEB__: JSON.stringify(false),
	},
})
