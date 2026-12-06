import { contextBridge, ipcRenderer } from 'electron';

const channels = new Set([
  'state',
  'save-config',
  'estimate',
  'choose-file',
  'choose-texts',
  'choose-out-dir',
  'server-start',
  'server-stop',
  'generate',
  'cancel',
  'read-audio',
  'save-wav',
]);

contextBridge.exposeInMainWorld('voz', {
  invoke(channel: string, input?: object) {
    if (!channels.has(channel)) return Promise.reject(new Error('Operação inválida.'));
    return ipcRenderer.invoke(channel, input);
  },
  onProgress(listener: (progress: unknown) => void) {
    ipcRenderer.on('progress', (_event, progress: unknown) => listener(progress));
  },
});
