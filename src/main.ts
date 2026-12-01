import { log } from 'keel/log';
import { APP_VERSION } from 'keel/updates';
import { mount } from 'svelte';
import 'keel/ui/base.css';
import 'keel/ui/desktop-first.css';
import './app.css';
import App from './App.svelte';

// first: the diagnostics log (events only, never data; copied in Settings). Its key is on users'
// devices: never change it
void log.start({ storageKey: 'cashguard-log-v1', appName: 'CashGuard', version: APP_VERSION });

// (the installed web app's service worker is registered by `updates.svelte.ts`, started in App)
mount(App, { target: document.getElementById('app')! });
