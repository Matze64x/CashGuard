/** CashGuard's files in the desktop app's dialogs (the rest of the desktop side is Keel's `keel/desktop`) */
import { DesktopFiles } from 'keel/desktop';
import keelModule from '../keel-module';

export const files = new DesktopFiles(keelModule.files);
