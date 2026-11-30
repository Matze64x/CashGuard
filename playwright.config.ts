import { defineConfig, devices } from '@playwright/test';

// End-to-end tests against the dev server, and against the build exactly as it's published on
// GitHub Pages (below /CashGuard/, in dist-pages; the publish workflow uploads that directory).
// Run with: npm run test:e2e (in Docker, as in CI: scripts/test-e2e.sh)
export default defineConfig({
	testDir: 'tests/e2e',
	outputDir: 'tests/e2e-results',
	fullyParallel: true,
	reporter: 'list',
	forbidOnly: Boolean(process.env['CI']),
	// CI machines are slower; one retry keeps timing hiccups from blocking a deployment
	retries: process.env['CI'] ? 1 : 0,
	// 127.0.0.1, not localhost: on pages from the IPv6 loopback ([::1], what "localhost" resolves to
	// for Vite) Firefox gathers no WebRTC candidates, so the phone sync test couldn't connect
	use: { baseURL: 'http://127.0.0.1:5420', trace: 'retain-on-failure' },
	webServer: [
		{ command: 'npx vite --port 5420 --strictPort --host 127.0.0.1', url: 'http://127.0.0.1:5420', reuseExistingServer: false },
		// the published build, for what only exists there (service worker, manifest, base path)
		{
			command: 'export CASHGUARD_BASE=/CashGuard/ && npx vite build --outDir dist-pages && npx vite preview --outDir dist-pages --port 5421 --strictPort',
			url: 'http://localhost:5421/CashGuard/',
			reuseExistingServer: false,
		},
		// two published builds of different versions, for updates (Keel's keel-update-server): one
		// server per project (5428 Firefox, 5429 iPhone), since publishing switches a whole server.
		// (Each of the user's apps has its own ports, 54x0–54x9, so their tests can run at once.)
		{
			command:
				'export CASHGUARD_BASE=/CashGuard/ && npx vite build --outDir dist-update/first --emptyOutDir && CASHGUARD_VERSION_SUFFIX=next npx vite build --outDir dist-update/next --emptyOutDir && (npx keel-update-server 5429 /CashGuard/ dist-update & npx keel-update-server 5428 /CashGuard/ dist-update)',
			url: 'http://127.0.0.1:5428/CashGuard/',
			reuseExistingServer: false,
		},
	],
	projects: [
		{ name: 'firefox', use: { ...devices['Desktop Firefox'] } },
		// WebKit is Safari's engine: the closest to the iPhone we can test here
		{ name: 'iphone', use: { ...devices['iPhone 15'] } },
	],
});
