import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from './channels';

// A lista vem de ./channels; o build a embute aqui, porque o preload com
// sandbox não pode carregar arquivos locais com require.
const channels = new Set(CHANNELS);

contextBridge.exposeInMainWorld('voz', {
  invoke(channel: string, input?: object) {
    if (!channels.has(channel)) return Promise.reject(new Error('Operação inválida.'));
    return ipcRenderer.invoke(channel, input);
  },
  onProgress(listener: (progress: unknown) => void) {
    ipcRenderer.on('progress', (_event, progress: unknown) => listener(progress));
  },
  onTranscribeProgress(listener: (progress: unknown) => void) {
    ipcRenderer.on('transcribe-progress', (_event, progress: unknown) => listener(progress));
  },
  onDictateToggle(listener: () => void) {
    ipcRenderer.on('dictate-toggle', () => listener());
  },
  onDictateShortcut(listener: (info: unknown) => void) {
    ipcRenderer.on('dictate-shortcut', (_event, info: unknown) => listener(info));
  },
  onWarning(listener: (text: string) => void) {
    ipcRenderer.on('warning', (_event, text: string) => listener(text));
  },
  onEngines(listener: (engines: unknown) => void) {
    ipcRenderer.on('engines', (_event, engines: unknown) => listener(engines));
  },
  onResources(listener: (resources: unknown) => void) {
    ipcRenderer.on('resources', (_event, resources: unknown) => listener(resources));
  },
  onUpdate(listener: (update: unknown) => void) {
    ipcRenderer.on('update', (_event, update: unknown) => listener(update));
  },
  onZoom(listener: (factor: number) => void) {
    ipcRenderer.on('zoom', (_event, factor: number) => listener(factor));
  },
  onSetup(listener: (event: unknown) => void) {
    ipcRenderer.on('setup', (_event, payload: unknown) => listener(payload));
  },
  onArgs(listener: (payload: unknown) => void) {
    ipcRenderer.on('args', (_event, payload: unknown) => listener(payload));
  },
});
