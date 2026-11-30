import { defineConfig } from '@playwright/test';
import { e2eConfig } from 'keel/test/playwright';

// End-to-end tests (Keel's setup: the dev server, the build as published below /CashGuard/, two
// builds for the update tests; ports 5420–5429). Run with: npm run test:e2e (in Docker, as in CI)
export default defineConfig(e2eConfig({ name: 'CashGuard', envPrefix: 'CASHGUARD', port: 5420 }));
