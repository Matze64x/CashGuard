/**
 * The installed web app's service worker (Keel's `updates` module): keeps the whole app on the
 * device, so it starts offline, and installs a new version only as the update setting allows.
 */
/// <reference lib="webworker" />
import { startServiceWorker } from 'keel/updates/sw';
import { POLICY_KEY } from '../lib/update-key';

startServiceWorker({ policyKey: POLICY_KEY });
