/**
 * keel/sync's protocol for specs that play the other device in Node, with CashGuard's format and
 * name. Node can't load Keel's TypeScript from node_modules, so it comes through Vite.
 */
import { runnerImport } from 'vite';
import type * as KeelSyncCore from 'keel/sync/core';
import type { PeerSessionOptions, StoredBase as KeelStoredBase } from 'keel/sync/core';
import { syncFormat, type CashGuardData, type ChangeSummary } from '../../src/core';

const keel = (await runnerImport<typeof KeelSyncCore>('keel/sync/core')).module;

export const hashText = keel.hashText;
export type { DeviceInfo, SyncMessage } from 'keel/sync/core';
export type StoredBase = KeelStoredBase<CashGuardData>;

export class PeerSession extends keel.PeerSession<CashGuardData, ChangeSummary> {
	constructor(options: Omit<PeerSessionOptions<CashGuardData, ChangeSummary>, 'format' | 'appName'>) {
		super({ ...options, format: syncFormat, appName: 'CashGuard' });
	}
}
