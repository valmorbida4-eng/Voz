type VoiceKind = 'padrao' | 'alternativa' | 'outro';
type AfterMode = 'stop' | 'same' | 'other';

interface ProgressInfo {
  file: number;
  files: number;
  chunk: number;
  chunks: number;
  elapsedSec: number;
  rtf: number | null;
}

interface LauncherModel {
  path: string;
  name: string;
}

interface LauncherState {
  running: boolean;
  model: string | null;
  models: LauncherModel[];
}

interface AppConfig {
  exe: string;
  model: string;
  tokenizer: string;
  launcherExe: string;
  apiUrl: string;
  token: string;
  tokenFile: string;
  outDir: string;
  voice: VoiceKind;
  voiceOutro: string;
  after: { mode: AfterMode; model?: string };
}

interface AppDefaults {
  exe: string;
  model: string;
  tokenizer: string;
  voices: { padrao: string; alternativa: string };
  tokenFile: string;
  launcherExe: string;
}

interface AppState {
  config: AppConfig;
  defaults: AppDefaults;
  launcher: LauncherState | { error: string };
  busy: boolean;
  platform: string;
  maxChars: number;
}

interface RunnerResult {
  name: string;
  out: string;
  ok: boolean;
  error?: string;
  audioSec?: number;
  elapsedSec?: number;
}

interface QueueItem {
  name: string;
  text: string;
}

interface VozApi {
  invoke<T = unknown>(
    channel: string,
    input?: object,
  ): Promise<{ ok: true; data: T } | { ok: false; message: string }>;
  onProgress(listener: (progress: ProgressInfo) => void): void;
}

interface Window {
  voz: VozApi;
}

let state: AppState | undefined;
let queue: QueueItem[] = [];
let lastRtf: number | null = null;
let rtfSum = 0;
let rtfCount = 0;
let results: RunnerResult[] = [];
let currentOut = '';
let busy = false;

function field<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error('Controle indisponível: ' + id);
  return node as T;
}

function value(id: string): string {
  return field<HTMLInputElement>(id).value.trim();
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function setStatus(text: string, error = false): void {
  const node = field('status');
  node.textContent = text;
  node.dataset.error = String(error);
}

async function invoke<T>(channel: string, input?: object): Promise<T> {
  const result = await window.voz.invoke<T>(channel, input);
  if (!result.ok) throw new Error(result.message);
  return result.data;
}

function clock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ':' + String(s).padStart(2, '0');
}

function formatSec(seconds: number | undefined): string {
  if (seconds === undefined) return '—';
  const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(seconds);
  return clock(seconds) + ' (' + number + ' s)';
}

function maxChars(): number {
  return state?.maxChars ?? 10000;
}

async function updateEstimate(): Promise<void> {
  const text = field<HTMLTextAreaElement>('text').value;
  const chars = text.length;
  const limit = maxChars();
  const counter = field('char-count');
  counter.textContent =
    chars.toLocaleString('pt-BR') + ' / ' + limit.toLocaleString('pt-BR') + ' caracteres';
  counter.dataset.error = String(chars > limit);
  updateButtons();
  if (!text.trim()) {
    field('estimate').textContent = 'Sem texto.';
    return;
  }
  try {
    const est = await invoke<{ audioSec: number; minSec: number; maxSec: number }>('estimate', { text });
    field('estimate').textContent =
      '≈ ' +
      clock(est.audioSec) +
      ' de áudio · entre ' +
      clock(est.minSec) +
      ' e ' +
      clock(est.maxSec) +
      ' para gerar';
  } catch (err) {
    setStatus(message(err), true);
  }
}

function afterReady(): boolean {
  if (selectedAfterMode() !== 'other') return true;
  return field<HTMLSelectElement>('after-model').value !== '';
}

function updateButtons(): void {
  const text = field<HTMLTextAreaElement>('text').value;
  const ready =
    !busy &&
    afterReady() &&
    (queue.length > 0 || (text.trim().length > 0 && text.length <= maxChars()));
  field<HTMLButtonElement>('generate').disabled = !ready;
  field<HTMLButtonElement>('cancel').disabled = !busy;
}

function setBusy(next: boolean): void {
  busy = next;
  updateButtons();
}

function updateAfterVisibility(): void {
  const mode = selectedAfterMode();
  const hasModel = field<HTMLSelectElement>('after-model').value !== '';
  field('after-model-label').hidden = mode !== 'other';
  field('after-warning').hidden = !(mode === 'other' && !hasModel);
  updateButtons();
}

function selectedAfterMode(): AfterMode {
  const checked = document.querySelector<HTMLInputElement>('input[name="after-mode"]:checked');
  const mode = checked?.value;
  return mode === 'same' || mode === 'other' ? mode : 'stop';
}

function updateVoiceOutroVisibility(): void {
  const kind = field<HTMLSelectElement>('voice').value;
  field('voice-outro-label').hidden = kind !== 'outro';
}

function renderQueue(): void {
  const list = field('queue');
  list.textContent = '';
  if (queue.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'Nenhum arquivo na fila.';
    list.append(empty);
  } else {
    queue.forEach((item, index) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = item.name + '.wav';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remover';
      remove.addEventListener('click', () => {
        queue.splice(index, 1);
        renderQueue();
        updateEstimate();
      });
      row.append(label, remove);
      list.append(row);
    });
  }
  updateButtons();
}

function renderLauncher(): void {
  if (!state) return;
  const badge = field('launcher-status');
  const launcher = state.launcher;
  const select = field<HTMLSelectElement>('server-model');
  select.textContent = '';

  if ('error' in launcher) {
    badge.textContent = 'Launcher indisponível';
    badge.dataset.state = 'stopped';
    badge.title = launcher.error;
    select.disabled = true;
    field<HTMLButtonElement>('server-start').disabled = true;
    field<HTMLButtonElement>('server-stop').disabled = true;
    field('launcher-detail').textContent = launcher.error;
    renderAfterModels([]);
    return;
  }

  select.disabled = false;
  for (const model of launcher.models) {
    const option = document.createElement('option');
    option.value = model.path;
    option.textContent = model.name || model.path;
    select.append(option);
  }
  if (launcher.model) select.value = launcher.model;

  badge.textContent = launcher.running ? 'Servidor rodando' : 'Servidor parado';
  badge.dataset.state = launcher.running ? 'running' : 'stopped';
  field<HTMLButtonElement>('server-start').disabled = false;
  field<HTMLButtonElement>('server-stop').disabled = !launcher.running;

  const running = launcher.models.find((model) => model.path === launcher.model);
  field('launcher-detail').textContent = launcher.running
    ? 'Modelo ativo: ' + (running?.name || launcher.model)
    : 'Nenhum servidor principal rodando.';
  renderAfterModels(launcher.models);
}

function renderAfterModels(models: LauncherModel[]): void {
  if (!state) return;
  const select = field<HTMLSelectElement>('after-model');
  const previous = select.value;
  select.textContent = '';
  for (const model of models) {
    const option = document.createElement('option');
    option.value = model.path;
    option.textContent = model.name || model.path;
    select.append(option);
  }
  if (previous) select.value = previous;
  if (state.config.after.mode === 'other' && state.config.after.model) {
    select.value = state.config.after.model;
  }
  updateAfterVisibility();
}

function fillConfig(): void {
  if (!state) return;
  const config = state.config;
  field<HTMLInputElement>('cfg-exe').value = config.exe;
  field<HTMLInputElement>('cfg-model').value = config.model;
  field<HTMLInputElement>('cfg-tokenizer').value = config.tokenizer;
  field<HTMLInputElement>('cfg-launcher').value = config.launcherExe;
  field<HTMLInputElement>('cfg-api').value = config.apiUrl;
  field<HTMLInputElement>('cfg-token').value = config.token;
  field<HTMLInputElement>('cfg-token-file').value = config.tokenFile;
  field<HTMLInputElement>('out-dir').value = config.outDir;
  field<HTMLSelectElement>('voice').value = config.voice;
  field<HTMLInputElement>('voice-outro').value = config.voiceOutro;
  if (!field<HTMLInputElement>('paste-name').value) field<HTMLInputElement>('paste-name').value = 'voz';
  document.querySelectorAll<HTMLInputElement>('input[name="after-mode"]').forEach((radio) => {
    radio.checked = radio.value === config.after.mode;
  });
  updateVoiceOutroVisibility();
  updateAfterVisibility();
}

async function loadState(): Promise<void> {
  state = await invoke<AppState>('state');
  fillConfig();
  renderLauncher();
  updateEstimate();
}

async function refreshLauncher(): Promise<void> {
  const fresh = await invoke<AppState>('state');
  if (!state) {
    state = fresh;
  } else {
    state.launcher = fresh.launcher;
    state.busy = fresh.busy;
  }
  renderLauncher();
}

function renderResults(): void {
  const panel = field('results');
  panel.textContent = '';
  if (results.length === 0) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  for (const result of results) {
    const row = document.createElement('div');
    row.className = 'result-row';
    const label = document.createElement('span');
    if (result.ok) {
      label.textContent = result.name + '.wav · ' + formatSec(result.audioSec);
    } else {
      label.textContent = result.name + '.wav · ' + (result.error || 'falhou');
      label.dataset.error = 'true';
    }
    row.append(label);
    if (result.ok) {
      const play = document.createElement('button');
      play.type = 'button';
      play.textContent = 'Ouvir';
      play.addEventListener('click', () => {
        void loadAudio(result.out, result);
      });
      const save = document.createElement('button');
      save.type = 'button';
      save.textContent = 'Salvar WAV…';
      save.addEventListener('click', () => {
        void saveWav(result.out, result.name);
      });
      row.append(play, save);
    }
    panel.append(row);
  }
}

async function loadAudio(out: string, result?: RunnerResult): Promise<void> {
  const payload = await invoke<{ data: Uint8Array; mime: string }>('read-audio', { path: out });
  const bytes = payload.data instanceof Uint8Array ? payload.data : new Uint8Array(payload.data);
  const blob = new Blob([new Uint8Array(bytes)], { type: payload.mime || 'audio/wav' });
  const player = field<HTMLAudioElement>('player');
  const previous = player.dataset.url;
  if (previous) URL.revokeObjectURL(previous);
  const url = URL.createObjectURL(blob);
  player.dataset.url = url;
  player.src = url;
  player.hidden = false;
  currentOut = out;
  field<HTMLButtonElement>('save-wav').disabled = false;
  field('result-time').textContent = 'Tempo: ' + formatSec(result?.audioSec);
  const average = rtfCount > 0 ? rtfSum / rtfCount : null;
  field('result-rtf').textContent =
    'RTF: ' + (average !== null ? average.toLocaleString('pt-BR') : '—');
}

async function saveWav(source: string, name: string): Promise<void> {
  try {
    const saved = await invoke<string | null>('save-wav', { path: source, name });
    if (saved) setStatus('Áudio salvo em ' + saved + '.');
  } catch (err) {
    setStatus(message(err), true);
  }
}

async function openTexts(): Promise<void> {
  try {
    const picked = await invoke<{ name: string; text: string }[]>('choose-texts');
    if (picked.length) {
      queue.push(...picked.map((item) => ({ name: item.name, text: item.text })));
      renderQueue();
      updateEstimate();
      setStatus(picked.length + ' arquivo(s) adicionado(s) à fila.');
    }
  } catch (err) {
    setStatus(message(err), true);
  }
}

async function startServer(): Promise<void> {
  const model = field<HTMLSelectElement>('server-model').value;
  if (!model) {
    setStatus('Escolha um modelo.', true);
    return;
  }
  setStatus('Iniciando o servidor…');
  try {
    await invoke('server-start', { model });
    await refreshLauncher();
    setStatus('Servidor iniciado.');
  } catch (err) {
    setStatus(message(err), true);
    await refreshLauncher().catch(() => undefined);
  }
}

async function stopServer(): Promise<void> {
  setStatus('Parando o servidor…');
  try {
    await invoke('server-stop');
    await refreshLauncher();
    setStatus('Servidor parado.');
  } catch (err) {
    setStatus(message(err), true);
    await refreshLauncher().catch(() => undefined);
  }
}

async function runGeneration(): Promise<void> {
  const text = field<HTMLTextAreaElement>('text').value;
  let jobs: QueueItem[];
  let mode: 'paste' | 'queue';
  if (queue.length > 0) {
    mode = 'queue';
    jobs = queue.map((item) => ({ name: item.name, text: item.text }));
  } else {
    mode = 'paste';
    jobs = [{ name: value('paste-name') || 'voz', text }];
  }

  lastRtf = null;
  rtfSum = 0;
  rtfCount = 0;
  results = [];
  renderResults();
  field('progress-text').textContent = 'Preparando a geração…';
  setBusy(true);
  setStatus('Liberando a GPU e gerando…');
  try {
    const after = await persistAfter();
    const got = await invoke<RunnerResult[]>('generate', {
      mode,
      jobs,
      after,
    });
    results = got;
    renderResults();
    const ok = got.filter((result) => result.ok);
    const failed = got.filter((result) => !result.ok);
    if (ok.length > 0) {
      setStatus(
        'Concluído: ' + ok.length + ' arquivo(s) gerado(s).' +
          (failed.length ? ' ' + failed.length + ' falha(s).' : ''),
      );
      await loadAudio(ok[ok.length - 1].out, ok[ok.length - 1]);
    } else {
      setStatus(failed[0]?.error || 'Nenhum arquivo foi gerado.', true);
    }
  } catch (err) {
    setStatus(message(err), true);
  } finally {
    setBusy(false);
    field('progress').hidden = true;
    field('progress-text').textContent = '';
  }
}

function currentAfter(): { mode: AfterMode; model?: string } {
  return {
    mode: selectedAfterMode(),
    model: field<HTMLSelectElement>('after-model').value || undefined,
  };
}

/** Persiste a escolha atual dos rádios (e do modelo) antes de gerar. */
async function persistAfter(): Promise<{ mode: AfterMode; model?: string }> {
  const after = currentAfter();
  const saved = await invoke<AppConfig>('save-config', { after });
  if (state) state.config = saved;
  return after;
}

async function saveSettings(): Promise<void> {
  // Só campos comuns: caminhos são definidos no processo principal pelos diálogos.
  const patch = {
    apiUrl: value('cfg-api'),
    token: field<HTMLInputElement>('cfg-token').value,
    voice: field<HTMLSelectElement>('voice').value,
    after: currentAfter(),
  };
  try {
    if (state) state.config = await invoke<AppConfig>('save-config', patch);
    setStatus('Configurações salvas.');
    await refreshLauncher().catch(() => undefined);
  } catch (err) {
    setStatus(message(err), true);
  }
}

function bindPick(buttonId: string, kind: string, target: string, targetId: string): void {
  field(buttonId).addEventListener('click', async () => {
    try {
      const picked = await invoke<string | null>('choose-file', { kind, target });
      if (picked) field<HTMLInputElement>(targetId).value = picked;
    } catch (err) {
      setStatus(message(err), true);
    }
  });
}

function wire(): void {
  field<HTMLTextAreaElement>('text').addEventListener('input', updateEstimate);
  field('open-texts').addEventListener('click', () => void openTexts());
  field('clear-queue').addEventListener('click', () => {
    queue = [];
    renderQueue();
    updateEstimate();
  });
  field('server-refresh').addEventListener('click', () => {
    void refreshLauncher().catch((err) => setStatus(message(err), true));
  });
  field('server-start').addEventListener('click', () => void startServer());
  field('server-stop').addEventListener('click', () => void stopServer());
  field('voice').addEventListener('change', updateVoiceOutroVisibility);
  field('pick-voice').addEventListener('click', async () => {
    try {
      const picked = await invoke<string | null>('choose-file', { kind: 'wav', target: 'voiceOutro' });
      if (picked) {
        field<HTMLInputElement>('voice-outro').value = picked;
        field<HTMLSelectElement>('voice').value = 'outro';
        updateVoiceOutroVisibility();
      }
    } catch (err) {
      setStatus(message(err), true);
    }
  });
  field('pick-out').addEventListener('click', async () => {
    try {
      const picked = await invoke<string | null>('choose-out-dir');
      if (picked) field<HTMLInputElement>('out-dir').value = picked;
    } catch (err) {
      setStatus(message(err), true);
    }
  });
  document.querySelectorAll<HTMLInputElement>('input[name="after-mode"]').forEach((radio) => {
    radio.addEventListener('change', updateAfterVisibility);
  });
  field<HTMLSelectElement>('after-model').addEventListener('change', updateAfterVisibility);
  field('generate').addEventListener('click', () => void runGeneration());
  field('cancel').addEventListener('click', () => {
    void invoke('cancel').catch((err) => setStatus(message(err), true));
  });
  field('save-wav').addEventListener('click', () => {
    if (currentOut) {
      const found = results.find((result) => result.out === currentOut);
      void saveWav(currentOut, found?.name || 'audio');
    }
  });
  field('save-config').addEventListener('click', () => void saveSettings());

  bindPick('pick-exe', 'exe', 'exe', 'cfg-exe');
  bindPick('pick-model', 'any', 'model', 'cfg-model');
  bindPick('pick-tokenizer', 'json', 'tokenizer', 'cfg-tokenizer');
  bindPick('pick-launcher', 'exe', 'launcherExe', 'cfg-launcher');
  bindPick('pick-token-file', 'any', 'tokenFile', 'cfg-token-file');
}

window.voz.onProgress((progress) => {
  const bar = field<HTMLProgressElement>('progress');
  bar.hidden = false;
  bar.max = progress.chunks;
  bar.value = progress.chunk;
  if (progress.rtf !== null) {
    lastRtf = progress.rtf;
    rtfSum += progress.rtf;
    rtfCount += 1;
  }
  field('progress-text').textContent =
    'arquivo ' + progress.file + ' de ' + progress.files +
    ' · trecho ' + progress.chunk + ' de ' + progress.chunks +
    ' · ' + clock(progress.elapsedSec) +
    (lastRtf !== null ? ' · RTF ' + lastRtf.toLocaleString('pt-BR') : '');
});

async function init(): Promise<void> {
  wire();
  renderQueue();
  updateEstimate();
  try {
    await loadState();
    setStatus('Pronto.');
  } catch (err) {
    setStatus(message(err), true);
  }
}

void init();
