/**
 * Ponte do navegador (modo servidor): define `window.voz` com a mesma forma do
 * `preload.ts`, falando com `src/server.ts` por HTTP (`POST /api/<canal>`,
 * `POST /api/upload`, `GET /api/file`) e SSE (`GET /api/events`).
 *
 * Script clássico (sem import/export): no Electron o preload já definiu
 * `window.voz` e esta ponte não faz nada.
 */
(() => {
  type Reply = { ok: true; data: unknown } | { ok: false; message: string };
  type Listener = (payload: any) => void;

  const w = window as any;
  if (w.voz) return;

  const fetchFn: typeof fetch = (...args) => w.fetch(...args);
  const listeners = new Map<string, Listener[]>();

  /** `Buffer` do Node vira `{type:'Buffer',data:[…]}` no JSON; volta a ser bytes. */
  function revive(value: unknown): unknown {
    if (value && typeof value === 'object' && (value as any).type === 'Buffer' && Array.isArray((value as any).data)) {
      return new Uint8Array((value as any).data);
    }
    return value;
  }

  async function post(channel: string, input?: object): Promise<{ ok: true; data: unknown }> {
    const res = await fetchFn('/api/' + channel, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input ?? {}),
    });
    const body = (await res.json()) as Reply;
    if (!body || body.ok !== true) throw new Error((body && (body as any).message) || 'Falha no pedido (' + res.status + ').');
    return { ok: true, data: revive(body.data) };
  }

  /** Abre o seletor de arquivos do navegador; `[]` quando cancelado. */
  function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.multiple = multiple;
      input.addEventListener('change', () => resolve(Array.from(input.files ?? [])));
      input.addEventListener('cancel', () => resolve([]));
      input.click();
    });
  }

  async function upload(file: File): Promise<string> {
    const res = await fetchFn('/api/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-voz-name': encodeURIComponent(file.name) },
      body: file,
    });
    const body = (await res.json()) as Reply;
    if (!body || body.ok !== true) throw new Error((body && (body as any).message) || 'Falha no envio (' + res.status + ').');
    return String(body.data);
  }

  function fileUrl(file: string, download: boolean): string {
    return '/api/file?' + (download ? 'download=1&' : '') + 'path=' + encodeURIComponent(file);
  }

  function download(file: string): void {
    const a = document.createElement('a');
    a.href = fileUrl(file, true);
    a.download = '';
    document.body.append(a);
    a.click();
    a.remove();
  }

  const ACCEPT: Record<string, string> = {
    wav: '.wav,audio/wav',
    json: '.json,application/json',
    txt: '.txt,text/plain',
    tgz: '.gz,.tgz',
    exe: '',
    any: '',
  };

  /** Canais que no navegador são atendidos aqui (seletor de arquivo, download). */
  const local: Record<string, (input: any) => Promise<unknown>> = {
    async 'choose-file'(input) {
      const [file] = await pickFiles(ACCEPT[String(input?.kind)] ?? '', false);
      if (!file) return null;
      const uploaded = await upload(file);
      return (await post('choose-file', { ...input, uploaded })).data;
    },
    async 'choose-texts'() {
      const files = await pickFiles('.txt,text/plain', true);
      return Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() })));
    },
    async 'choose-audio'() {
      const files = await pickFiles('audio/*', true);
      const out: { file: string; name: string }[] = [];
      for (const file of files) out.push({ file: await upload(file), name: file.name });
      return out;
    },
    async 'read-audio'(input) {
      const res = await fetchFn(fileUrl(String(input?.path ?? ''), false));
      if (!res.ok) throw new Error('Não foi possível ler o áudio (' + res.status + ').');
      return { data: new Uint8Array(await res.arrayBuffer()), mime: 'audio/wav' };
    },
    async 'save-wav'(input) {
      download(String(input?.path ?? ''));
      return null;
    },
    async 'show-item'(input) {
      download(String(input?.path ?? ''));
      return null;
    },
  };

  function on(channel: string): (listener: Listener) => void {
    return (listener) => {
      const list = listeners.get(channel) ?? [];
      list.push(listener);
      listeners.set(channel, list);
    };
  }

  const noop = (): void => {};

  w.voz = {
    isServer: true,
    async invoke(channel: string, input?: object): Promise<Reply> {
      if (Object.prototype.hasOwnProperty.call(local, channel)) return { ok: true, data: await local[channel](input) };
      return post(channel, input);
    },
    onProgress: on('progress'),
    onTranscribeProgress: on('transcribe-progress'),
    onWarning: on('warning'),
    onEngines: on('engines'),
    onResources: on('resources'),
    onUpdate: on('update'),
    onZoom: on('zoom'),
    onSetup: on('setup'),
    onArgs: on('args'),
    // Ditado e atalho global só existem no desktop.
    onDictateToggle: noop,
    onDictateShortcut: noop,
  };

  // Eventos do servidor (SSE). O EventSource reconecta sozinho.
  if (typeof w.EventSource === 'function') {
    const source = new w.EventSource('/api/events');
    for (const channel of ['progress', 'transcribe-progress', 'warning', 'engines', 'resources', 'update', 'setup', 'args']) {
      source.addEventListener(channel, (event: MessageEvent) => {
        let payload: unknown = null;
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }
        for (const listener of listeners.get(channel) ?? []) listener(payload);
      });
    }
  }
})();
