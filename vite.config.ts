import { svelte } from '@sveltejs/vite-plugin-svelte';
import { keelModule } from 'keel/module/vite';
import { appVersion, pwaOptions } from 'keel/updates/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

// GitHub Pages serves the app below the repository name; everything else (dev server, desktop
// app) serves it at the root. playwright.config.ts sets CASHGUARD_BASE for the published build.
const base = process.env['CASHGUARD_BASE'] ?? '/';

// https://vite.dev/config/
export default defineConfig({
	base,
	// ECharts is a chunk of its own (~600 kB), loaded when the first chart is shown
	build: { chunkSizeWarningLimit: 700 },
	plugins: [
		svelte(),
		// the version (__APP_VERSION__, version.json) from git, or CASHGUARD_VERSION (passed in by
		// keel-test-e2e: Docker has no git; + _SUFFIX: a second build for the update tests);
		// also keeps Keel out of the dev server's pre-bundling
		appVersion('CASHGUARD'),
		// keel-module.js (CashGuard's format, merge and names, for Keel's desktop app; see src/keel-module.ts)
		keelModule('src/keel-module.ts'),
		// installable web app that works offline, with Keel's service worker setup (src/sw/sw.ts; none
		// in the desktop app, which ships its files itself; version.json is never precached),
		// registered by `updates.svelte.ts`; a new version installs only as the update setting allows
		VitePWA(
			pwaOptions({
				// icons made from src-tauri/icons/app-icon.svg (see src-tauri/icons/README.md)
				manifest: {
					id: '.',
					name: 'CashGuard',
					short_name: 'CashGuard',
					description: 'Personal finances',
					start_url: '.',
					scope: '.',
					display: 'standalone',
					background_color: '#f4f7f9',
					theme_color: '#ffffff',
					icons: [
						{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
						{ src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
						// (on a full square: Android cuts its own shape out of it)
						{ src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
					],
				},
			}),
		),
	],
	test: {
		include: ['tests/**/*.test.ts'],
	},
});
