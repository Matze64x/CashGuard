/**
 * Where the update setting is stored for the service worker (IndexedDB, idb-keyval's default store,
 * shared with the other apps on github.io: prefixed). Read by the page (`updates.svelte.ts`) and the
 * service worker (`src/sw/sw.ts`). Never change it: installed versions look for this key, and one
 * that finds none installs the next version without asking.
 */
export const POLICY_KEY = 'cashguard-update-policy-v1';
