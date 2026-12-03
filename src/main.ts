import { log } from 'keel/log';
import { APP_VERSION } from 'keel/updates';
import { followTheme, preventPinchZoom } from 'keel/ui';
import { mount } from 'svelte';
import 'keel/ui/base.css';
import 'keel/ui/adaptive.css';
import './app.css';
import App from './App.svelte';
import { settings } from './lib/settings.svelte';

// first: the diagnostics log (events only, never data; copied in Settings). Its key is on users'
// devices: never change it
void log.start({ storageKey: 'cashguard-log-v1', appName: 'CashGuard', version: APP_VERSION });

// on a phone an app, not a page: no pinch zoom (on a PC zoom works)
preventPinchZoom();

// light or dark (the per-device setting, Automatic follows the system), before anything shows
followTheme(() => settings.theme);

// (the installed web app's service worker is registered by `updates.svelte.ts`, started in App)
mount(App, { target: document.getElementById('app')! });
