interface ProgressInfo {
  phase?: 'plan' | 'loading' | 'generating';
  file?: number;
  files?: number;
  chunk?: number;
  chunks?: number;
  elapsedSec?: number;
  rtf?: number | null;
  engine?: string;
  engineLabel?: string;
  engineIndex?: number;
  engines?: number;
  engineList?: string[];
  engineChunks?: number[];
  totalChunks?: number;
  doneChunks?: number;
  currentChunk?: number;
}

interface RamInfo {
  free: number;
  total: number;
}

interface VramInfo {
  free: number | null;
  total: number | null;
}

interface ResourceCheck {
  level: 'ok' | 'atencao' | 'insuficiente';
  mensagens: string[];
}

interface ResourceState {
  ram: RamInfo | null;
  vram: VramInfo | null;
  engines: string[];
  check: ResourceCheck;
}

interface EngineInfo {
  id: string;
  label: string;
  resource: 'gpu' | 'cpu';
  ownVoice: boolean;
  available: boolean;
  reason: string | null;
  detail: string | null;
}

interface Voice {
  id: string;
  label: string;
  wav: string;
  refText: string | null;
}

interface AppConfig {
  exe: string;
  model: string;
  tokenizer: string;
  outDir: string;
  python: string;
  voice: string;
  voiceOutro: string;
  engines: string[];
  updateCheck: boolean;
  whisperExe: string;
  whisperModel: string;
  whisperServer: string;
  whisperLang: 'pt' | 'auto';
  whisperSrt: boolean;
  whisperDevice: 'gpu' | 'cpu';
  dictateShortcut: string;
  dictatePaste: boolean;
  commonVoiceArchive: string;
  setupSeen: boolean;
}

interface AppDefaults {
  exe: string;
  model: string;
  tokenizer: string;
  voices: { padrao: string; alternativa: string };
}

interface AppState {
  /** Versão instalada do Voz (package.json). */
  version: string;
  config: AppConfig;
  defaults: AppDefaults;
  engines: EngineInfo[];
  selectedEngines: string[];
  voices: Voice[];
  resources: ResourceState;
  busy: boolean;
  platform: string;
  maxChars: number;
  /** Disponibilidade do motor de transcrição, avaliada no processo principal. */
  whisper: { available: boolean; reason: string | null };
  /** Estado do atalho global do ditado e da opção de colar. */
  dictate: { shortcut: string; registered: boolean; paste: boolean; warning: string | null };
}

interface RunnerResult {
  name: string;
  out: string;
  ok: boolean;
  error?: string;
  audioSec?: number;
  elapsedSec?: number;
  cachedChunks?: number;
  totalChunks?: number;
}

interface UpdateInfo {
  status: string;
  version?: string;
  current?: string;
  url?: string;
  tag?: string;
  notes?: string;
  error?: string;
}

interface QueueItem {
  name: string;
  text: string;
}

/** Um áudio da aba Transcrever. */
interface TranscribeResultInfo {
  file: string;
  txt?: string;
  srt?: string;
  text?: string;
  error?: string;
  empty?: boolean;
  elapsedSec: number;
}

/** Progresso de um arquivo da fila de transcrição. */
interface TranscribeProgressInfo {
  fileIndex: number;
  files: number;
  percent: number;
  elapsedSec: number;
  name: string;
}

type Aba = 'falar' | 'transcrever';

type VoiceStatus = 'ready' | 'loading' | 'generating' | 'cancelling' | 'done' | 'error';

interface VozApi {
  invoke<T = unknown>(
    channel: string,
    input?: object,
  ): Promise<{ ok: true; data: T } | { ok: false; message: string }>;
  onProgress(listener: (progress: ProgressInfo) => void): void;
  onTranscribeProgress(listener: (progress: TranscribeProgressInfo) => void): void;
  onDictateToggle(listener: () => void): void;
  onDictateShortcut(
    listener: (info: { accelerator: string; registered: boolean; warning: string | null }) => void,
  ): void;
  onWarning(listener: (text: string) => void): void;
  onEngines(listener: (engines: EngineInfo[]) => void): void;
  onResources(listener: (resources: ResourceState) => void): void;
  onUpdate(listener: (update: UpdateInfo) => void): void;
  onZoom(listener: (factor: number) => void): void;
  onArgs(listener: (payload: { engines: string[] | null; warnings: string[]; announcement?: string | null }) => void): void;
  onSetup(listener: (event: SetupEvent) => void): void;
  /** `true` na ponte do navegador (modo servidor). */
  isServer?: boolean;
}

/** Item de download do assistente (espelha `DownloadItem` do main). */
interface SetupItem {
  kind: 'uv' | 'python' | 'pip' | 'weights';
  name: string;
  origin: string;
  bytes: number | null;
}

type SetupEvent =
  | { type: 'log'; line: string }
  | { type: 'progress'; step: string; done: number; total: number | null }
  | { type: 'confirm'; id: number; item: SetupItem };

interface SetupResult {
  python: string;
  numpyChanged: { before: string; after: string } | null;
  tested: Record<string, boolean>;
  switched: boolean;
}

interface Window {
  voz: VozApi;
}

/** Anúncio do launcher e destaque dos motores: durações (ms). */
const ARGS_NOTICE_MS = 6000;
const ARGS_HIGHLIGHT_MS = 2000;
/** Releitura de RAM/VRAM enquanto a janela está visível e ociosa (ms). */
const RESOURCE_REFRESH_MS = 10000;

let state: AppState | undefined;
let pendingEngines: EngineInfo[] | null = null;
let queue: QueueItem[] = [];
let results: RunnerResult[] = [];
let busy = false;
let availableUpdate = false;
/** O botão do topo abre a página da release (instalador não baixável pelo app). */
let releaseOnTop = false;
let pendingArgs: { engines: string[] | null; warnings: string[]; announcement?: string | null } | null = null;
let noticeTimer: number | undefined;
let noticeSeq = 0;
let highlightTimer: number | undefined;
let resourceTimer: number | undefined;

/** Áudios na fila da aba Transcrever (caminhos absolutos). */
let audioQueue: string[] = [];
/** Resultados da última transcrição. */
let transcripts: TranscribeResultInfo[] = [];
/** Há uma transcrição em andamento. */
let transcribing = false;

/** Há uma gravação de ditado em andamento. */
let dictating = false;

/** Resultado da última colagem do ditado ('pasted' | 'copied' | 'kept' | 'skipped'). */
let lastDictatePaste: 'pasted' | 'copied' | 'kept' | 'skipped' | null = null;

/** Plano da fita de trechos: motores na ordem e quantos trechos cada um gera. */
let ribbonPlan: { engines: string[]; chunks: number[]; total: number } | null = null;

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

/** Último segmento do caminho (nome do arquivo), sem depender do módulo `path`. */
function baseName(file: string): string {
  const parts = file.split(/[\\/]/);
  return parts[parts.length - 1] || file;
}

/** Faixa de avisos/erros no topo do conteúdo. `autoHideMs` some sozinha depois. */
function showNotice(text: string, kind: 'info' | 'warning' | 'error' = 'info', autoHideMs = 0): void {
  const node = field('notice');
  noticeSeq += 1;
  const seq = noticeSeq;
  if (noticeTimer !== undefined) {
    window.clearTimeout(noticeTimer);
    noticeTimer = undefined;
  }
  node.textContent = text;
  node.dataset.kind = kind;
  node.hidden = !text;
  if (text && autoHideMs > 0) {
    noticeTimer = window.setTimeout(() => {
      // Só apaga se nenhum aviso mais novo substituiu este.
      if (noticeSeq === seq) {
        node.textContent = '';
        node.hidden = true;
      }
      noticeTimer = undefined;
    }, autoHideMs);
  }
}

function clearNotice(): void {
  showNotice('');
}

function setStatus(text: string, error = false): void {
  showNotice(text, error ? 'error' : 'info');
}

function showWarning(text: string): void {
  showNotice(text, 'warning');
}

/** Selo da voz na barra do topo. */
function setVoiceStatus(status: VoiceStatus, text: string): void {
  const node = field('voice-status');
  node.textContent = text;
  node.dataset.state = status;
}

async function invoke<T>(channel: string, input?: object): Promise<T> {
  const result = await window.voz.invoke<T>(channel, input);
  if (!result.ok) throw new Error(result.message);
  return result.data;
}

function clock(seconds: number): string {
  // Trunca como o player de áudio, para os dois mostrarem a mesma duração.
  const total = Math.max(0, Math.floor(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ':' + String(s).padStart(2, '0');
}

function humanDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return total + ' s';
  const minutes = Math.round(total / 60);
  if (minutes < 60) return minutes + ' min';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? h + ' h ' + m + ' min' : h + ' h';
}

/** Faixa curta em segundos: "6 a 10 s"; acima de um minuto, usa `humanDuration`. */
function secondsRange(min: number, max: number): string {
  if (min < 60 && max < 60) {
    return Math.max(0, Math.round(min)) + ' a ' + Math.max(0, Math.round(max)) + ' s';
  }
  return humanDuration(min) + ' a ' + humanDuration(max);
}

function formatSec(seconds: number | undefined): string {
  if (seconds === undefined) return '—';
  return clock(seconds);
}

function maxChars(): number {
  return state?.maxChars ?? 10000;
}

function engineById(id: string): EngineInfo | undefined {
  return state?.engines.find((engine) => engine.id === id);
}

/** Motores marcados na tela; vazio quando nenhum. */
function checkedEngines(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLInputElement>('#engines input[data-engine]'),
  )
    .filter((input) => input.checked)
    .map((input) => input.dataset.engine!);
}

function enginesReady(): boolean {
  return checkedEngines().length > 0;
}

/** "3,5 GB": valor em bytes com uma casa decimal no formato pt-BR. */
function gb(bytes: number): string {
  return (Math.max(0, bytes) / (1024 ** 3)).toFixed(1).replace('.', ',') + ' GB';
}

/**
 * Linha de memória da seção Voz e faixa de atenção quando a RAM/VRAM não basta
 * para os motores marcados. A faixa é só aviso: o Gerar continua liberado.
 */
function renderResources(): void {
  const line = field('memory-line');
  const band = field('resource-band');
  if (!state) return;
  const res = state.resources;
  const ramText = res?.ram ? `RAM livre ${gb(res.ram.free)} de ${gb(res.ram.total)}` : 'RAM desconhecida';
  const vramText =
    res?.vram && res.vram.free !== null && res.vram.total !== null
      ? `VRAM livre ${gb(res.vram.free)} de ${gb(res.vram.total)}`
      : 'VRAM desconhecida';
  line.textContent = 'Memória: ' + ramText + '; ' + vramText + '.';

  const level = res?.check.level ?? 'ok';
  const mensagens = res?.check.mensagens ?? [];
  band.dataset.level = level;
  band.hidden = level === 'ok' || mensagens.length === 0;
  field('resource-band-text').textContent = mensagens.join(' ');
}

/** Relê a memória no processo principal para os motores marcados na tela. */
async function updateResources(): Promise<void> {
  try {
    const fresh = await invoke<ResourceState>('resources', { engines: checkedEngines() });
    if (state) state.resources = fresh;
    renderResources();
  } catch {
    /* sem medição: segue com o que já havia */
  }
}

/** Releitura periódica só com a janela visível e sem geração em andamento. */
function startResourceTimer(): void {
  if (resourceTimer !== undefined) window.clearInterval(resourceTimer);
  resourceTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible' && !busy) void updateResources();
  }, RESOURCE_REFRESH_MS);
}

async function updateEstimate(): Promise<void> {
  const text = field<HTMLTextAreaElement>('text').value;
  const chars = text.length;
  const limit = maxChars();
  const counter = field('char-count');
  counter.textContent =
    chars.toLocaleString('pt-BR') + ' / ' + limit.toLocaleString('pt-BR');
  counter.dataset.error = String(chars > limit);
  updateButtons();
  if (!text.trim()) {
    field('estimate').textContent = 'Sem texto.';
    return;
  }
  try {
    const est = await invoke<{ audioSec: number; minSec: number; maxSec: number }>('estimate', {
      text,
      engines: checkedEngines(),
    });
    field('estimate').textContent =
      'Cerca de ' + humanDuration(est.audioSec) + ' de áudio; leva de ' +
      secondsRange(est.minSec, est.maxSec);
  } catch (err) {
    setStatus(message(err), true);
  }
}

function updateButtons(): void {
  const text = field<HTMLTextAreaElement>('text').value;
  const hasWork = queue.length > 0 || (text.trim().length > 0 && text.length <= maxChars());
  const ready = !busy && !transcribing && !dictationActive() && enginesReady() && hasWork;
  const generate = field<HTMLButtonElement>('generate');
  generate.disabled = !ready;
  generate.textContent = busy ? 'Gerando…' : 'Gerar áudio';
  field<HTMLButtonElement>('cancel').disabled = !busy;
  // Com a transcrição em curso, o Gerar fica bloqueado com a razão à vista.
  const note = field('generate-note');
  note.hidden = !transcribing;
  note.textContent = transcribing ? 'Aguarde a transcrição terminar.' : '';
}

function setBusy(next: boolean): void {
  busy = next;
  updateButtons();
  updateTranscribeButtons();
  updateDictateButtons();
}

function updateVoiceOutroVisibility(): void {
  const kind = field<HTMLSelectElement>('voice').value;
  field('voice-outro-label').hidden = kind !== 'outro';
  updateVoiceTools();
}

/** Destaca brevemente (~2 s) as caixas dos motores marcados. */
function highlightEngines(ids: readonly string[]): void {
  const wanted = new Set(ids);
  const boxes = document.querySelectorAll<HTMLElement>('#engines .engine-option');
  boxes.forEach((box) => {
    const input = box.querySelector<HTMLInputElement>('input[data-engine]');
    box.classList.toggle('highlight', Boolean(input && wanted.has(input.dataset.engine!)));
  });
  if (highlightTimer !== undefined) window.clearTimeout(highlightTimer);
  highlightTimer = window.setTimeout(() => {
    document
      .querySelectorAll('#engines .engine-option.highlight')
      .forEach((box) => box.classList.remove('highlight'));
    highlightTimer = undefined;
  }, ARGS_HIGHLIGHT_MS);
}

function renderEngines(): void {
  if (!state) return;
  const container = field('engines');
  const chosen = new Set(checkedEngines());
  container.textContent = '';
  for (const engine of state.engines) {
    const box = document.createElement('div');
    box.className = 'engine-option';
    const label = document.createElement('label');
    label.className = 'check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.engine = engine.id;
    input.disabled = !engine.available;
    input.checked = chosen.size ? chosen.has(engine.id) : state.selectedEngines.includes(engine.id);
    input.title = engine.available ? engine.label : engine.reason || engine.label;
    input.addEventListener('change', onEnginesChanged);
    const text = document.createElement('span');
    text.textContent = engine.label + (engine.resource === 'gpu' ? ' (GPU)' : ' (CPU)');
    label.append(input, text);
    box.append(label);
    if (!engine.available && engine.reason) {
      // Só a razão curta e humana aparece; o texto técnico fica em "Ver detalhes".
      const reason = document.createElement('span');
      reason.className = 'engine-reason';
      reason.textContent = engine.reason;
      box.append(reason);
      if (engine.detail) {
        const details = document.createElement('details');
        details.className = 'engine-details';
        const summary = document.createElement('summary');
        summary.textContent = 'Ver detalhes';
        const pre = document.createElement('pre');
        pre.textContent = engine.detail;
        details.append(summary, pre);
        box.append(details);
      }
    }
    container.append(box);
  }
  const available = state.engines.filter((engine) => engine.available);
  field('engine-note').textContent = available.length
    ? ''
    : 'Nenhum motor disponível: configure o Python ou o higgs_cli nas Configurações.';
}

function renderVoices(): void {
  if (!state) return;
  const select = field<HTMLSelectElement>('voice');
  const previous = select.value;
  select.textContent = '';
  const option = (id: string, label: string) => {
    const item = document.createElement('option');
    item.value = id;
    item.textContent = label;
    select.append(item);
  };
  for (const voice of state.voices) option(voice.id, voice.label);
  // "Voz própria do modelo" só quando o único motor marcado é o Chatterbox.
  const checked = checkedEngines();
  const onlyChatterbox = checked.length === 1 && checked[0] === 'chatterbox';
  if (onlyChatterbox && engineById('chatterbox')?.ownVoice) option('own', 'Voz própria do modelo');
  option('outro', 'Outro WAV…');

  const options = Array.from(select.options).map((item) => item.value);
  const wanted = previous || state.config.voice;
  if (wanted && options.includes(wanted)) {
    select.value = wanted;
  } else if (options.includes('padrao')) {
    select.value = 'padrao';
  } else if (select.options.length > 0) {
    select.value = select.options[0].value;
  }
  updateVoiceOutroVisibility();
}

function onEnginesChanged(): void {
  const select = field<HTMLSelectElement>('voice');
  const hadOwn = select.value === 'own';
  renderVoices();
  if (hadOwn && select.value !== 'own') {
    showWarning(
      'A voz própria do modelo só é oferecida quando só o Chatterbox está marcado. A voz voltou para Padrão.',
    );
  }
  void updateEstimate();
  void updateResources();
}

function renderQueue(): void {
  const list = field('queue');
  list.textContent = '';
  if (queue.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'Nenhum arquivo na fila.';
    list.append(empty);
  } else {
    queue.forEach((item, index) => {
      const row = document.createElement('li');
      row.className = 'tag';
      const label = document.createElement('span');
      label.textContent = item.name + '.wav';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '✕';
      remove.title = 'Remover da fila';
      remove.setAttribute('aria-label', 'Remover ' + item.name + '.wav da fila');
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

function fillConfig(): void {
  if (!state) return;
  const config = state.config;
  field<HTMLInputElement>('cfg-exe').value = config.exe;
  field<HTMLInputElement>('cfg-model').value = config.model;
  field<HTMLInputElement>('cfg-tokenizer').value = config.tokenizer;
  field<HTMLInputElement>('cfg-python').value = config.python;
  field<HTMLInputElement>('out-dir').value = config.outDir;
  field<HTMLInputElement>('cfg-whisper-exe').value = config.whisperExe;
  field<HTMLInputElement>('cfg-whisper-model').value = config.whisperModel;
  field<HTMLInputElement>('cfg-whisper-server').value = config.whisperServer;
  field<HTMLInputElement>('cfg-cv-archive').value = config.commonVoiceArchive ?? '';
  const voice = field<HTMLSelectElement>('voice');
  if (Array.from(voice.options).some((item) => item.value === config.voice)) {
    voice.value = config.voice;
  }
  field('voice-outro').textContent = config.voiceOutro || 'nenhum';
  field<HTMLInputElement>('update-check').checked = config.updateCheck;
  field<HTMLSelectElement>('whisper-lang').value = config.whisperLang;
  field<HTMLInputElement>('whisper-srt').checked = config.whisperSrt;
  field<HTMLSelectElement>('whisper-device').value = config.whisperDevice;
  field<HTMLInputElement>('dictate-shortcut').value = config.dictateShortcut;
  field<HTMLInputElement>('dictate-paste').checked = config.dictatePaste;
  renderDictateShortcut(state.dictate);
  if (!field<HTMLInputElement>('paste-name').value) field<HTMLInputElement>('paste-name').value = 'voz';
  updateVoiceOutroVisibility();
  updateTranscribeButtons();
}

/**
 * Nota do atalho do ditado nas Configurações: some quando o atalho está
 * registrado e vira aviso quando ele já está em uso por outro programa.
 */
function renderDictateShortcut(info: { warning: string | null }): void {
  const note = field('dictate-shortcut-note');
  note.hidden = !info.warning;
  note.textContent = info.warning ?? '';
}

async function loadState(): Promise<void> {
  state = await invoke<AppState>('state');
  field('app-version').textContent = 'v' + state.version;
  // A sondagem do Python pode terminar enquanto o estado ainda carrega.
  if (pendingEngines) {
    state.engines = pendingEngines;
    pendingEngines = null;
  }
  renderEngines();
  renderVoices();
  fillConfig();
  renderResources();
  updateEstimate();
}

// --- Fita de trechos -------------------------------------------------------

function resetRibbon(): void {
  ribbonPlan = null;
  const ribbon = field('ribbon');
  ribbon.textContent = '';
  ribbon.removeAttribute('aria-valuemin');
  ribbon.removeAttribute('aria-valuemax');
  ribbon.removeAttribute('aria-valuenow');
}

function setRibbonPlan(plan: ProgressInfo): void {
  const engines = plan.engineList ?? [];
  const chunks = plan.engineChunks ?? [];
  const total = plan.totalChunks ?? chunks.reduce((sum, n) => sum + n, 0);
  ribbonPlan = { engines, chunks, total };
  const ribbon = field('ribbon');
  ribbon.textContent = '';
  for (let engineIndex = 0; engineIndex < engines.length; engineIndex++) {
    const count = chunks[engineIndex] ?? 0;
    for (let i = 0; i < count; i++) {
      const seg = document.createElement('span');
      seg.className = 'seg';
      seg.dataset.engine = engines[engineIndex];
      ribbon.append(seg);
    }
  }
  ribbon.setAttribute('aria-valuemin', '0');
  ribbon.setAttribute('aria-valuemax', String(total));
  ribbon.setAttribute('aria-valuenow', '0');
}

function updateRibbon(done: number, active: number): void {
  const segments = field('ribbon').querySelectorAll<HTMLElement>('.seg');
  segments.forEach((seg, index) => {
    seg.classList.toggle('done', index < done);
    seg.classList.toggle('active', index === active);
  });
  const total = ribbonPlan?.total ?? segments.length;
  field('ribbon').setAttribute('aria-valuenow', String(Math.min(done, total)));
}

// --- Resultados ------------------------------------------------------------

function renderResults(): void {
  const list = field('results');
  list.textContent = '';
  if (results.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty muted';
    empty.textContent = 'Nenhum áudio gerado ainda.';
    list.append(empty);
    return;
  }
  for (const result of results) {
    const row = document.createElement('li');
    row.className = 'result';
    const main = document.createElement('div');
    main.className = 'result-main';
    const name = document.createElement('span');
    name.className = 'result-name';
    name.textContent = result.name + '.wav';
    const meta = document.createElement('span');
    meta.className = 'result-meta';
    main.append(name, meta);
    row.append(main);

    if (result.ok) {
      const rtf = result.elapsedSec && result.audioSec ? result.elapsedSec / result.audioSec : null;
      const total = result.totalChunks ?? 0;
      const cached = result.cachedChunks ?? 0;
      const allCached = total > 0 && cached === total;
      let note = '';
      if (allCached) note = 'Reaproveitado de uma geração anterior; ';
      else if (cached > 0) note = cached + ' de ' + total + ' trechos reaproveitados; ';
      const rtfText = allCached || rtf === null
        ? '—'
        : rtf.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
      meta.textContent = formatSec(result.audioSec) + ', ' + note + 'RTF ' + rtfText;

      const actions = document.createElement('div');
      actions.className = 'result-actions';

      const audio = document.createElement('audio');
      audio.controls = true;
      audio.hidden = true;
      audio.dataset.out = result.out;

      const play = document.createElement('button');
      play.type = 'button';
      play.textContent = 'Ouvir';
      play.addEventListener('click', () => {
        void playResult(result.out, audio);
      });

      const save = document.createElement('button');
      save.type = 'button';
      save.textContent = isServer() ? 'Baixar' : 'Salvar como…';
      save.addEventListener('click', () => {
        void saveWav(result.out, result.name);
      });

      const reveal = document.createElement('button');
      reveal.type = 'button';
      reveal.textContent = 'Mostrar na pasta';
      reveal.hidden = isServer();
      reveal.addEventListener('click', () => {
        void revealResult(result.out);
      });

      const transcribeThis = document.createElement('button');
      transcribeThis.type = 'button';
      transcribeThis.textContent = 'Transcrever este áudio';
      transcribeThis.addEventListener('click', () => {
        void transcribeThisAudio(result.out);
      });

      actions.append(play, save, reveal, transcribeThis);
      row.append(audio, actions);
    } else {
      meta.dataset.error = 'true';
      meta.textContent = result.error || 'falhou';
    }
    list.append(row);
  }
}

async function playResult(out: string, audio: HTMLAudioElement): Promise<void> {
  try {
    if (!audio.dataset.loaded) {
      const payload = await invoke<{ data: Uint8Array; mime: string }>('read-audio', { path: out });
      const bytes = payload.data instanceof Uint8Array ? payload.data : new Uint8Array(payload.data);
      const blob = new Blob([new Uint8Array(bytes)], { type: payload.mime || 'audio/wav' });
      audio.src = URL.createObjectURL(blob);
      audio.dataset.loaded = '1';
    }
    audio.hidden = false;
    await audio.play();
  } catch (err) {
    setStatus(message(err), true);
  }
}

async function revealResult(out: string): Promise<void> {
  try {
    await invoke('show-item', { path: out });
  } catch (err) {
    setStatus(message(err), true);
  }
}

async function saveWav(source: string, name: string): Promise<void> {
  try {
    const saved = await invoke<string | null>('save-wav', { path: source, name });
    if (saved) setStatus('Áudio salvo em ' + saved + '.');
  } catch (err) {
    setStatus(message(err), true);
  }
}

// --- Abas (Falar / Transcrever) --------------------------------------------

interface AbaDef {
  aba: Aba;
  tab: string;
  panel: string;
}

const ABAS: AbaDef[] = [
  { aba: 'falar', tab: 'tab-falar', panel: 'panel-falar' },
  { aba: 'transcrever', tab: 'tab-transcrever', panel: 'panel-transcrever' },
];

/** Mostra a aba pedida e o painel dela; `focus` move o foco para a aba. */
function selectTab(aba: Aba, focus = false): void {
  for (const def of ABAS) {
    const ativa = def.aba === aba;
    const tab = field<HTMLButtonElement>(def.tab);
    tab.setAttribute('aria-selected', String(ativa));
    tab.tabIndex = ativa ? 0 : -1;
    field(def.panel).hidden = !ativa;
    if (ativa && focus) tab.focus();
  }
}

function wireTabs(): void {
  ABAS.forEach((def, index) => {
    const tab = field(def.tab);
    tab.addEventListener('click', () => selectTab(def.aba));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const passo = event.key === 'ArrowRight' ? 1 : -1;
      selectTab(ABAS[(index + passo + ABAS.length) % ABAS.length].aba, true);
    });
  });
}

// --- Transcrever -----------------------------------------------------------

/** `true` quando o processo principal confirma `whisper-cli` e modelo no disco. */
function whisperReady(): boolean {
  return state?.whisper.available === true;
}

/** Razão curta, vinda do processo principal, pela qual a transcrição está bloqueada. */
function whisperUnavailableReason(): string {
  return state?.whisper.reason ?? 'Configure o whisper-cli e o modelo em Configurações.';
}

/** Habilita/desabilita Transcrever e Cancelar e mostra a razão quando bloqueado. */
function updateTranscribeButtons(): void {
  const pronto = !transcribing && !busy && !dictationActive() && whisperReady() && audioQueue.length > 0;
  const botao = field<HTMLButtonElement>('transcribe');
  botao.disabled = !pronto;
  botao.textContent = transcribing ? 'Transcrevendo…' : 'Transcrever';
  field<HTMLButtonElement>('transcribe-cancel').disabled = !transcribing;
  let razao = '';
  if (audioQueue.length === 0) razao = 'Escolha um ou mais áudios para transcrever.';
  else if (!whisperReady()) razao = whisperUnavailableReason();
  else if (dictationActive()) razao = 'Aguarde o ditado terminar.';
  else if (busy) razao = 'Aguarde a geração terminar.';
  field('transcribe-note').textContent = transcribing ? '' : razao;
}

function renderAudioQueue(): void {
  const list = field('audio-queue');
  list.textContent = '';
  if (audioQueue.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'Nenhum áudio na fila.';
    list.append(empty);
  } else {
    audioQueue.forEach((file, index) => {
      const row = document.createElement('li');
      row.className = 'tag';
      const label = document.createElement('span');
      label.textContent = baseName(file);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '✕';
      remove.title = 'Remover da fila';
      remove.setAttribute('aria-label', 'Remover ' + baseName(file) + ' da fila');
      remove.addEventListener('click', () => {
        audioQueue.splice(index, 1);
        renderAudioQueue();
      });
      row.append(label, remove);
      list.append(row);
    });
  }
  updateTranscribeButtons();
}

function renderTranscripts(): void {
  const list = field('transcripts');
  list.textContent = '';
  if (transcripts.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty muted';
    empty.textContent = 'Nenhuma transcrição ainda.';
    list.append(empty);
    return;
  }
  for (const item of transcripts) {
    const row = document.createElement('li');
    row.className = 'result';
    const main = document.createElement('div');
    main.className = 'result-main';
    const name = document.createElement('span');
    name.className = 'result-name';
    name.textContent = baseName(item.txt ?? item.file);
    const meta = document.createElement('span');
    meta.className = 'result-meta';
    main.append(name, meta);
    row.append(main);

    if (item.error) {
      meta.dataset.error = 'true';
      meta.textContent = item.error;
    } else {
      meta.textContent = formatSec(item.elapsedSec);
      const text = document.createElement('p');
      text.className = 'transcript-text';
      text.textContent = item.empty ? 'Sem fala detectada' : item.text ?? '';
      row.append(text);
      const actions = document.createElement('div');
      actions.className = 'result-actions';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.textContent = 'Copiar';
      copy.addEventListener('click', () => void copyTranscript(item, copy));
      const reveal = document.createElement('button');
      reveal.type = 'button';
      reveal.textContent = 'Abrir pasta';
      reveal.hidden = isServer();
      reveal.addEventListener('click', () => openTranscriptFolder(item));
      actions.append(copy, reveal);
      row.append(actions);
    }
    list.append(row);
  }
}

async function copyTranscript(item: TranscribeResultInfo, button: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(item.text ?? '');
    button.textContent = 'Copiado';
    window.setTimeout(() => {
      button.textContent = 'Copiar';
    }, 1500);
  } catch (err) {
    setStatus(message(err), true);
  }
}

function openTranscriptFolder(item: TranscribeResultInfo): void {
  const target = item.txt ?? item.srt;
  void invoke('open-out-dir', target ? { path: target } : {}).catch((err) =>
    setStatus(message(err), true),
  );
}

async function openAudio(): Promise<void> {
  try {
    const picked = await invoke<{ file: string; name: string }[]>('choose-audio');
    const novos = picked.map((item) => item.file).filter((file) => !audioQueue.includes(file));
    if (novos.length) {
      audioQueue.push(...novos);
      renderAudioQueue();
      setStatus(novos.length + ' áudio(s) adicionado(s) à fila de transcrição.');
    }
  } catch (err) {
    setStatus(message(err), true);
  }
}

function setTranscribing(next: boolean): void {
  transcribing = next;
  updateButtons();
  updateTranscribeButtons();
  updateDictateButtons();
}

/**
 * Converte na própria tela os áudios que o `whisper-cli` não lê e que não têm
 * `ffmpeg` para converter (mensagem de voz do WhatsApp em `.ogg` com Opus, M4A,
 * WEBM…). O processo principal diz quais precisam e entrega os bytes; aqui o
 * Chromium decodifica e devolve um WAV 16 kHz mono por arquivo. Se algo falhar,
 * o arquivo segue sem conversão e o erro de formato aparece no resultado dele.
 */
async function convertForWhisper(files: string[]): Promise<Record<string, Uint8Array>> {
  const wavs: Record<string, Uint8Array> = {};
  const g = globalThis as any;
  for (const file of files) {
    try {
      const prep = await invoke<{ decode: boolean; bytes?: Uint8Array }>('transcribe-prepare', { file });
      if (!prep?.decode || !prep.bytes) continue;
      field('transcribe-progress').textContent = 'Convertendo ' + baseName(file) + '…';
      const bytes = prep.bytes;
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const pcm = (await g.decodeToMono(buf, 16000)) as Float32Array;
      wavs[file] = g.encodeWavPcm16(pcm, 16000) as Uint8Array;
    } catch {
      // Sem conversão: o processo principal informa o motivo no resultado.
    }
  }
  return wavs;
}

/** Roda a transcrição para `files`; a fila da aba nunca é alterada aqui. */
async function runTranscription(files: string[]): Promise<void> {
  if (transcribing || busy || dictationActive()) return;
  transcripts = [];
  renderTranscripts();
  clearNotice();
  field('transcribe-progress').textContent = '';
  setTranscribing(true);
  try {
    const wavs = await convertForWhisper(files);
    field('transcribe-progress').textContent = '';
    const got = await invoke<TranscribeResultInfo[]>('transcribe', { files, wavs });
    transcripts = got;
    renderTranscripts();
    const falhas = got.filter((item) => item.error);
    if (got.length && falhas.length === 0) {
      setStatus('Transcrição concluída: ' + got.length + ' arquivo(s).');
    } else if (falhas.length) {
      setStatus(falhas[0].error || 'Falha na transcrição.', true);
    }
  } catch (err) {
    setStatus(message(err), true);
  } finally {
    setTranscribing(false);
    field('transcribe-progress').textContent = '';
  }
}

/** Atalho "Transcrever este áudio": só aquele WAV, sem tocar na fila. */
async function transcribeThisAudio(file: string): Promise<void> {
  selectTab('transcrever');
  if (busy) {
    setStatus('Aguarde a geração terminar.', true);
    return;
  }
  if (!whisperReady()) {
    setStatus(whisperUnavailableReason(), true);
    return;
  }
  await runTranscription([file]);
}

/** Grava as opções da transcrição escolhidas na tela. */
async function saveWhisperOptions(): Promise<void> {
  const patch = {
    whisperLang: field<HTMLSelectElement>('whisper-lang').value,
    whisperSrt: field<HTMLInputElement>('whisper-srt').checked,
    whisperDevice: field<HTMLSelectElement>('whisper-device').value,
  };
  try {
    if (state) state.config = await invoke<AppConfig>('save-config', patch);
  } catch (err) {
    setStatus(message(err), true);
  }
}

// --- Ditado ----------------------------------------------------------------

/** Duração máxima de um ditado (5 min); ao atingir, para e transcreve. */
const MAX_DICTATION_MS = 5 * 60 * 1000;
/** Intervalo do relógio do ditado na tela (ms). */
const DICTATE_TICK_MS = 250;

/** Captura de microfone em andamento. */
interface DictationRecorder {
  /** Encerra a captura e devolve as amostras mono e a taxa de amostragem. */
  stop(): Promise<{ samples: Float32Array; sampleRate: number }>;
  /** Libera o microfone sem transcrever. */
  cancel(): void;
}

/** Relógio em ms; injetável no smoke para testar o limite de 5 min. */
let dictateNow: () => number = () => Date.now();
/** Abre o microfone; injetável no smoke (`getUserMedia` simulado). */
let dictateGetUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream> =
  (constraints) => navigator.mediaDevices.getUserMedia(constraints);
/** Cria o gravador a partir do stream; injetável no smoke (áudio simulado). */
let dictateNewRecorder: (stream: MediaStream) => DictationRecorder = createDictationRecorder;

let dictateStartedAt = 0;
let dictateTimer: number | undefined;
let dictateRecorder: DictationRecorder | null = null;
/** Reserva o ditado enquanto o microfone não chega (bloqueia gerar/transcrever). */
let dictateStarting = false;
/** Está parando e transcrevendo; mantém o bloqueio até o `finally`. */
let dictateStopping = false;
/** Invalida um início cancelado antes de o microfone atrasado chegar. */
let dictateStartToken = 0;

/**
 * Há ditado ativo em alguma fase: pedindo o microfone (`dictateStarting`),
 * gravando (`dictating`) ou transcrevendo depois da parada (`dictateStopping`).
 * Nessas fases, gerar e transcrever arquivos ficam bloqueados.
 */
function dictationActive(): boolean {
  return dictateStarting || dictating || dictateStopping;
}

/**
 * Gravador com Web Audio: junta blocos de Float32 do microfone. O processador
 * vai para um ganho zero antes do destino, sem realimentar o alto-falante.
 */
function createDictationRecorder(stream: MediaStream): DictationRecorder {
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  const blocks: Float32Array[] = [];
  processor.onaudioprocess = (event) => {
    blocks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
  };
  source.connect(processor);
  processor.connect(mute);
  mute.connect(context.destination);
  const release = (): void => {
    processor.disconnect();
    source.disconnect();
    mute.disconnect();
    stream.getTracks().forEach((track) => track.stop());
  };
  return {
    async stop() {
      const sampleRate = context.sampleRate;
      release();
      await context.close();
      let total = 0;
      for (const block of blocks) total += block.length;
      const samples = new Float32Array(total);
      let offset = 0;
      for (const block of blocks) {
        samples.set(block, offset);
        offset += block.length;
      }
      return { samples, sampleRate };
    },
    cancel() {
      release();
      void context.close();
    },
  };
}

/** Mostra o botão (Gravar/Parar/Transcrevendo…) e o relógio do ditado. */
function renderDictation(): void {
  const button = field<HTMLButtonElement>('dictate-toggle');
  if (dictateStopping) {
    button.textContent = 'Transcrevendo…';
    button.setAttribute('aria-pressed', 'false');
    field('dictate-timer').textContent = clock(0);
    return;
  }
  button.textContent = dictating ? '■ Parar' : '● Gravar';
  button.setAttribute('aria-pressed', String(dictating));
  field('dictate-timer').textContent = clock(
    dictating ? (dictateNow() - dictateStartedAt) / 1000 : 0,
  );
}

/** Atualiza o relógio e para sozinho ao atingir o limite de 5 min. */
function updateDictateTimer(): void {
  if (!dictating) return;
  const elapsedMs = dictateNow() - dictateStartedAt;
  field('dictate-timer').textContent = clock(elapsedMs / 1000);
  if (elapsedMs >= MAX_DICTATION_MS) void stopDictation();
}

/** Habilita/desabilita os controles do ditado conforme o estado. */
function updateDictateButtons(): void {
  // Na parada/transcrição fica desabilitado; ao reservar o microfone segue
  // clicável para o segundo toque cancelar.
  field<HTMLButtonElement>('dictate-toggle').disabled =
    dictateStopping || (!dictationActive() && (busy || transcribing));
  const text = field<HTMLTextAreaElement>('dictate-text').value.trim();
  field<HTMLButtonElement>('dictate-copy').disabled = !text;
  field<HTMLButtonElement>('dictate-to-speak').disabled = !text;
}

/** Libera a reserva do microfone (sem invalidar tokens) e atualiza os controles. */
function releaseDictateStart(): void {
  dictateStarting = false;
  renderDictation();
  updateButtons();
  updateTranscribeButtons();
  updateDictateButtons();
}

/** Abre o microfone e começa a gravar; falhas viram aviso na tela. */
interface DictationMissing {
  item: 'server' | 'model';
  path: string;
  message: string;
}

/** Explica a falha do `getUserMedia` pelo nome do erro (captura do microfone). */
function microphoneError(err: unknown): string {
  const name = err instanceof Error || err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Microfone bloqueado: libere o acesso ao microfone para apps da área de trabalho nas Configurações de Privacidade do Windows.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'Nenhum microfone encontrado. Conecte um microfone e tente de novo.';
  if (name === 'NotReadableError' || name === 'AbortError')
    return 'O Windows não conseguiu abrir o microfone. Feche apps que usam o microfone em modo exclusivo (DAW, amplificador virtual, chamadas) ou desative o modo exclusivo nas propriedades do dispositivo, e tente de novo.';
  return 'Falha ao capturar o microfone: ' + message(err);
}

/** Mostra qual arquivo do Whisper falta e abre as Configurações no campo certo. */
function showWhisperMissing(missing: DictationMissing): void {
  setStatus(missing.message, true);
  const note = field('whisper-missing');
  note.textContent =
    missing.message +
    (missing.item === 'server'
      ? ' Baixe o whisper.cpp pelo link abaixo do campo e selecione o whisper-server.exe.'
      : ' Baixe um modelo .bin pelo link abaixo do campo e selecione-o.');
  note.hidden = false;
  setSettingsOpen(true);
  const target = field<HTMLInputElement>(missing.item === 'server' ? 'cfg-whisper-server' : 'cfg-whisper-model');
  target.scrollIntoView({ block: 'center' });
  field<HTMLButtonElement>(missing.item === 'server' ? 'pick-whisper-server' : 'pick-whisper-model').focus();
}

async function startDictation(): Promise<void> {
  if (dictationActive()) return;
  if (busy || transcribing) {
    setStatus('Aguarde a geração ou a transcrição terminar.', true);
    return;
  }
  // Reserva a exclusão antes do `await`: gerar/transcrever ficam bloqueados e um
  // segundo toque cancela, em vez de abrir outra solicitação de microfone.
  dictateStarting = true;
  const token = ++dictateStartToken;
  renderDictation();
  updateButtons();
  updateTranscribeButtons();
  updateDictateButtons();
  // Antes de abrir o microfone: o whisper-server e o modelo existem?
  let missing: DictationMissing | null = null;
  try {
    missing = await invoke<DictationMissing | null>('dictate-check');
  } catch {
    missing = null;
  }
  if (token !== dictateStartToken) return;
  if (missing) {
    releaseDictateStart();
    showWhisperMissing(missing);
    await notifyDictateResult({ notice: missing.item === 'server' ? 'Falta o whisper-server' : 'Falta o modelo do Whisper' });
    return;
  }
  field('whisper-missing').hidden = true;
  let stream: MediaStream;
  try {
    stream = await dictateGetUserMedia({ audio: true });
  } catch (err) {
    if (token !== dictateStartToken) return; // início cancelado: ignora a falha
    releaseDictateStart();
    const text = microphoneError(err);
    setStatus(text, true);
    // Minimizado, a faixa da janela não aparece: o principal mostra na janelinha.
    await notifyDictateResult({ notice: 'Microfone indisponível' });
    return;
  }
  // Revalida ao receber o microfone: o início pode ter sido cancelado (segunda
  // pressão) ou outro bloqueio pode ter surgido enquanto ele não chegava.
  if (token !== dictateStartToken || !dictateStarting || busy || transcribing) {
    stream.getTracks().forEach((track) => track.stop());
    if (token === dictateStartToken) releaseDictateStart();
    return;
  }
  try {
    dictateRecorder = dictateNewRecorder(stream);
  } catch (err) {
    stream.getTracks().forEach((track) => track.stop());
    releaseDictateStart();
    setStatus('Falha ao iniciar o gravador de áudio: ' + message(err), true);
    await notifyDictateResult({ notice: 'Falha no gravador' });
    return;
  }
  dictateStarting = false;
  dictating = true;
  dictateStartedAt = dictateNow();
  lastDictatePaste = null;
  // Avisa o principal para a janelinha do ditado (quando o Voz está minimizado).
  void invoke('dictate-state', { active: true }).catch(() => undefined);
  renderDictation();
  if (dictateTimer !== undefined) window.clearInterval(dictateTimer);
  dictateTimer = window.setInterval(updateDictateTimer, DICTATE_TICK_MS);
  updateButtons();
  updateTranscribeButtons();
  updateDictateButtons();
}

/**
 * Avisa o principal do texto ditado: ele decide colar no app em uso (quando o
 * Voz não está em foco e a opção está ligada) e mostra, com o Voz minimizado,
 * erros e avisos na janelinha flutuante por 3 s. Guarda o que aconteceu e avisa
 * quando não deu para colar ("Texto copiado; cole com Ctrl+V") ou quando a área
 * de transferência foi preservada por segurança ("Texto no Voz; …").
 */
async function notifyDictateResult(payload: {
  text?: string;
  error?: string;
  notice?: string;
}): Promise<void> {
  try {
    const result = await invoke<{ status: 'pasted' | 'copied' | 'kept' | 'skipped' }>(
      'dictate-result',
      payload,
    );
    lastDictatePaste = result.status;
    if (result.status === 'copied') setStatus('Texto copiado; cole com Ctrl+V');
    else if (result.status === 'kept')
      setStatus('Texto no Voz; não deu para colar sem perder sua área de transferência');
  } catch {
    lastDictatePaste = null;
  }
}

/** Para a gravação, transcreve o WAV e mostra o texto no bloco Ditado. */
async function stopDictation(): Promise<void> {
  if (!dictating || dictateStopping) return;
  // Mantém o bloqueio (dictateStopping) durante a parada e a inferência para
  // gerar/transcrever não disputarem a trava; só o `finally` libera.
  dictateStopping = true;
  if (dictateTimer !== undefined) {
    window.clearInterval(dictateTimer);
    dictateTimer = undefined;
  }
  const recorder = dictateRecorder;
  dictateRecorder = null;
  dictating = false;
  // Esconde a janelinha do ditado: acabou a gravação.
  void invoke('dictate-state', { active: false }).catch(() => undefined);
  renderDictation();
  updateButtons();
  updateTranscribeButtons();
  updateDictateButtons();
  try {
    if (!recorder) return;
    const { samples, sampleRate } = await recorder.stop();
    const wav = encodeWav16k(samples, sampleRate);
    const result = await invoke<{ text: string; elapsedSec: number }>('dictate-transcribe', { wav });
    const text = (result.text || '').trim();
    field<HTMLTextAreaElement>('dictate-text').value = text;
    if (text) setStatus('Ditado concluído em ' + clock(result.elapsedSec) + '.');
    else {
      // Sem texto não há o que colar, mas o principal precisa mostrar "Não ouvi
      // nada" na janelinha quando o Voz está minimizado.
      setStatus('Não ouvi nada');
      await notifyDictateResult({ notice: 'Não ouvi nada' });
      return;
    }
    // Cola no app em uso quando o Voz não está em foco; com o Voz em foco, o
    // texto fica só no bloco Ditado.
    await notifyDictateResult({ text });
  } catch (err) {
    setStatus('Falha no Whisper: ' + message(err), true);
    await notifyDictateResult({ error: 'Falha no Whisper: ' + message(err) });
  } finally {
    dictateStopping = false;
    renderDictation();
    updateButtons();
    updateTranscribeButtons();
    updateDictateButtons();
  }
}

/** Cancela a gravação em curso e libera o microfone (ao sair do Voz). */
function cancelDictation(): void {
  if (!dictating && !dictateStarting && !dictateRecorder) return;
  // Cancela também um início pendente, invalidando o token para descartar o
  // microfone que ainda vai chegar.
  if (dictateStarting) {
    dictateStartToken += 1;
    dictateStarting = false;
  }
  dictating = false;
  // Esconde a janelinha do ditado (cancelamento).
  void invoke('dictate-state', { active: false }).catch(() => undefined);
  if (dictateTimer !== undefined) {
    window.clearInterval(dictateTimer);
    dictateTimer = undefined;
  }
  const recorder = dictateRecorder;
  dictateRecorder = null;
  recorder?.cancel();
  renderDictation();
  updateButtons();
  updateTranscribeButtons();
  updateDictateButtons();
}

/** Alterna gravar/parar: usado pelo botão e pelo atalho global. */
function toggleDictation(): void {
  if (dictating) void stopDictation();
  else if (dictateStarting) cancelDictation();
  else void startDictation();
}

/** Copia o texto ditado para a área de transferência. */
async function copyDictation(button: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(field<HTMLTextAreaElement>('dictate-text').value);
    button.textContent = 'Copiado';
    window.setTimeout(() => {
      button.textContent = 'Copiar';
    }, 1500);
  } catch (err) {
    setStatus(message(err), true);
  }
}

/** Leva o texto ditado para a caixa da aba Falar. */
function dictateToSpeak(): void {
  const text = field<HTMLTextAreaElement>('dictate-text').value;
  if (!text.trim()) return;
  const target = field<HTMLTextAreaElement>('text');
  target.value = text;
  target.dispatchEvent(new Event('input'));
  selectTab('falar');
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

async function runGeneration(): Promise<void> {
  if (dictationActive()) {
    setStatus('Pare o ditado antes de gerar.', true);
    return;
  }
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

  results = [];
  renderResults();
  clearNotice();
  resetRibbon();
  field('progress-wrap').hidden = false;
  field('progress-text').textContent = 'Preparando a geração…';
  setVoiceStatus('loading', 'Carregando modelo…');
  setBusy(true);
  try {
    const engines = checkedEngines();
    await invoke<AppConfig>('save-config', {
      engines,
      voice: field<HTMLSelectElement>('voice').value,
    });
    const got = await invoke<RunnerResult[]>('generate', {
      mode,
      jobs,
      engines,
      regenerate: field<HTMLInputElement>('regen').checked,
    });
    results = got;
    renderResults();
    const ok = got.filter((result) => result.ok);
    const failed = got.filter((result) => !result.ok);
    if (ok.length > 0) {
      setVoiceStatus('done', 'Concluído');
      setStatus(
        'Concluído: ' + ok.length + ' arquivo(s) gerado(s).' +
          (failed.length ? ' ' + failed.length + ' falha(s).' : ''),
      );
      const last = ok[ok.length - 1];
      const audio = listAudioFor(last.out);
      if (audio) void playResult(last.out, audio);
    } else {
      setVoiceStatus('error', 'Erro');
      setStatus(failed[0]?.error || 'Nenhum arquivo foi gerado.', true);
    }
  } catch (err) {
    setVoiceStatus('error', 'Erro');
    setStatus(message(err), true);
  } finally {
    setBusy(false);
    field('progress-wrap').hidden = true;
    field('progress-text').textContent = '';
    resetRibbon();
  }
}

function listAudioFor(out: string): HTMLAudioElement | null {
  const nodes = document.querySelectorAll<HTMLAudioElement>('#results audio');
  for (const node of nodes) if (node.dataset.out === out) return node;
  return null;
}

/**
 * Relê no processo principal a disponibilidade do Whisper (existência do
 * `whisper-cli` e do modelo) e recalcula os botões. Os caminhos são gravados
 * pelos diálogos no principal; o renderizador não toca no disco, então precisa
 * perguntar de novo depois de salvar.
 */
async function refreshWhisperState(): Promise<void> {
  try {
    const fresh = await invoke<AppState>('state');
    if (state) state.whisper = fresh.whisper;
  } catch {
    /* sem leitura: mantém o estado atual e não trava a tela */
  }
  updateTranscribeButtons();
}

async function saveSettings(): Promise<void> {
  const patch = {
    voice: field<HTMLSelectElement>('voice').value,
    engines: checkedEngines(),
    updateCheck: field<HTMLInputElement>('update-check').checked,
    whisperLang: field<HTMLSelectElement>('whisper-lang').value,
    whisperSrt: field<HTMLInputElement>('whisper-srt').checked,
    whisperDevice: field<HTMLSelectElement>('whisper-device').value,
    dictateShortcut: value('dictate-shortcut'),
    dictatePaste: field<HTMLInputElement>('dictate-paste').checked,
  };
  try {
    if (state) state.config = await invoke<AppConfig>('save-config', patch);
    // O `save-config` devolve o config do processo principal, com os caminhos do
    // Whisper que os diálogos gravaram lá. A disponibilidade é reavaliada no
    // principal (existência no disco) e recalculada aqui (ex.: caminhos antes
    // vazios, agora definidos; ou preenchidos, mas inexistentes).
    await refreshWhisperState();
    setStatus('Configurações salvas.');
  } catch (err) {
    setStatus(message(err), true);
  }
}

function bindPick(buttonId: string, kind: string, target: string, targetId: string): void {
  field(buttonId).addEventListener('click', async () => {
    try {
      const picked = await invoke<string | null>('choose-file', { kind, target });
      if (picked) {
        field<HTMLInputElement>(targetId).value = picked;
        field(targetId).dispatchEvent(new Event('picked'));
      }
    } catch (err) {
      setStatus(message(err), true);
    }
  });
}

function renderUpdate(info: UpdateInfo | null): void {
  const badge = field('update-badge');
  const status = field('update-status');
  const apply = field<HTMLButtonElement>('apply-update');
  availableUpdate = false;
  releaseOnTop = false;
  apply.disabled = true;
  badge.hidden = true;
  if (!info) return;
  const top = field<HTMLButtonElement>('update-top');
  top.hidden = true;
  if (info.status === 'available') {
    top.hidden = false;
    top.textContent = 'Atualizar para ' + info.version;
    top.title = 'Baixa, confere o SHA-256 e instala a versão ' + info.version;
    availableUpdate = true;
    badge.hidden = false;
    badge.textContent = 'Nova versão disponível';
    status.textContent = 'Versão ' + info.version + ' disponível para download e instalação.';
    apply.disabled = false;
  } else if (info.status === 'current') {
    status.textContent = 'Você está na versão mais recente (' + (info.current || '') + ').';
  } else if (info.status === 'unsupported') {
    badge.hidden = !info.version;
    badge.textContent = 'Nova versão disponível';
    status.textContent = info.version
      ? 'Versão ' + info.version + ' disponível; baixe o pacote na página da release.'
      : 'Atualização automática disponível apenas no Windows.';
  } else if (info.status === 'asset_unavailable') {
    // Há versão nova, mas o app não consegue baixar o instalador (sem pacote,
    // sem SHA-256 ou acima do limite de tamanho). Avisa no topo e leva à
    // página da release, para a pessoa não ficar presa na versão antiga.
    if (info.version) {
      top.hidden = false;
      top.textContent = 'Baixar versão ' + info.version;
      top.title = 'Abre a página da release ' + info.version + ' no navegador';
      releaseOnTop = true;
      badge.hidden = false;
      badge.textContent = 'Nova versão disponível';
      status.textContent = 'Versão ' + info.version
        + ' disponível, mas o instalador não pode ser baixado por aqui; baixe na página da release.';
    } else {
      status.textContent = 'Há uma versão nova sem pacote instalável; abra a página da release.';
    }
  } else if (info.status === 'no_release') {
    status.textContent = 'Nenhuma release publicada ainda.';
  } else if (info.status === 'error') {
    status.textContent = info.error || 'Não foi possível verificar as releases.';
  }
}

async function checkUpdateNow(): Promise<void> {
  const status = field('update-status');
  const button = field<HTMLButtonElement>('check-update');
  button.disabled = true;
  status.textContent = 'Consultando as releases…';
  try {
    renderUpdate(await invoke<UpdateInfo>('update-check'));
  } catch (err) {
    status.textContent = message(err);
  } finally {
    button.disabled = false;
  }
}

async function applyUpdate(): Promise<void> {
  if (!availableUpdate) return;
  const status = field('update-status');
  const button = field<HTMLButtonElement>('apply-update');
  button.disabled = true;
  status.textContent = 'Baixando e conferindo o SHA-256…';
  try {
    const info = await invoke<{ asset: string; canInstall: boolean }>('update-download');
    status.textContent = 'Instalador verificado.';
    if (info.canInstall) {
      const started = await invoke<boolean>('update-install');
      if (!started) status.textContent = 'Instalação cancelada; o pacote foi baixado e verificado.';
    } else {
      status.textContent = 'Pacote baixado e verificado (instalação automática só no Windows).';
    }
  } catch (err) {
    status.textContent = message(err);
    button.disabled = false;
  }
}

/* ---------- Mais vozes (Common Voice) ---------- */

interface CvSpeaker {
  id: string;
  gender: string;
  accent: string;
  age: string;
  clips: { path: string; sentence: string }[];
}

/** Máximo de linhas mostradas na lista do navegador de vozes. */
const CV_MAX_ROWS = 200;
/** Máximo de trechos decodificados por pessoa ao adicionar uma voz. */
const CV_MAX_DECODE = 8;

let cvSpeakers: CvSpeaker[] | null = null;
let cvLoading = false;
let cvAudio: HTMLAudioElement | null = null;
let cvAudioUrl: string | null = null;
/** Geração do ▶: um clique novo invalida o anterior ainda carregando. */
let cvPlayToken = 0;

/** Rótulo sugerido: Homem/Mulher/Pessoa · sotaque. */
function cvLabel(speaker: CvSpeaker): string {
  const gender = speaker.gender.startsWith('male')
    ? 'Homem'
    : speaker.gender.startsWith('female')
      ? 'Mulher'
      : 'Pessoa';
  return `${gender} · ${speaker.accent || 'sem sotaque'}`;
}

function isExtraVoice(id: string): boolean {
  return id.startsWith('extra:ref-cv-');
}

function updateVoiceTools(): void {
  const extra = isExtraVoice(field<HTMLSelectElement>('voice').value);
  field('voice-rename').hidden = !extra;
  field('voice-remove').hidden = !extra;
}

function cvSetError(text: string | null): void {
  field('cv-error').hidden = text === null;
  field('cv-error-text').textContent = text ?? '';
}

function cvFillSelect(id: string, values: string[]): void {
  const select = field<HTMLSelectElement>(id);
  const previous = select.value;
  select.textContent = '';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = 'Todos';
  select.append(all);
  for (const v of [...new Set(values.filter(Boolean))].sort()) {
    const item = document.createElement('option');
    item.value = v;
    item.textContent = v;
    select.append(item);
  }
  select.value = Array.from(select.options).some((o) => o.value === previous) ? previous : '';
}

function cvStopAudio(): void {
  cvAudio?.pause();
  cvAudio = null;
  if (cvAudioUrl) URL.revokeObjectURL(cvAudioUrl);
  cvAudioUrl = null;
}

async function cvClipBytes(speakerId: string, clipPath: string): Promise<Uint8Array> {
  return invoke<Uint8Array>('cv-clip', { speakerId, path: clipPath });
}

async function cvPlay(speaker: CvSpeaker): Promise<void> {
  cvStopAudio();
  const token = ++cvPlayToken;
  const first = speaker.clips[0];
  if (!first) return;
  try {
    const bytes = await cvClipBytes(speaker.id, first.path);
    if (token !== cvPlayToken) return;
    cvStopAudio();
    cvAudioUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/mpeg' }));
    cvAudio = new Audio(cvAudioUrl);
    cvAudio.addEventListener('ended', cvStopAudio);
    await cvAudio.play();
  } catch (err) {
    if (token !== cvPlayToken) return;
    cvStopAudio();
    field('cv-status').textContent = message(err);
  }
}

async function cvAdd(speaker: CvSpeaker, button: HTMLButtonElement): Promise<void> {
  const g = globalThis as any;
  button.disabled = true;
  field('cv-status').textContent = `Preparando a voz ${cvLabel(speaker)}…`;
  try {
    const decoded: { path: string; seconds: number; pcm: Float32Array; sentence: string }[] = [];
    const rate = g.CLONE_SAMPLE_RATE as number;
    // Prefere as frases mais longas: tendem a dar trechos mais longos, e
    // assim bastam poucos dos 8 decodificados para somar ~10 s de referência.
    const ordered = [...speaker.clips].sort((a, b) => b.sentence.length - a.sentence.length);
    for (const clip of ordered) {
      if (decoded.length >= CV_MAX_DECODE) break;
      try {
        const bytes = await cvClipBytes(speaker.id, clip.path);
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const pcm = (await g.decodeToMono24k(buf)) as Float32Array;
        decoded.push({ path: clip.path, seconds: pcm.length / rate, pcm, sentence: clip.sentence });
      } catch {
        // Trecho ilegível: pula.
      }
    }
    if (decoded.length === 0) throw new Error('Não foi possível decodificar os trechos desta pessoa.');
    const chosen = g.pickClips(decoded.map((d) => ({ path: d.path, seconds: d.seconds }))) as string[];
    const parts = chosen.map((p) => decoded.find((d) => d.path === p)!);
    const pcm = g.joinPcm(parts.map((p) => p.pcm)) as Float32Array;
    const wav = g.encodeWav16(pcm, rate) as ArrayBuffer;
    const text = parts.map((p) => p.sentence).join(' ');
    const voice = await invoke<Voice>('cv-add-voice', { speakerId: speaker.id, wav, text, label: '' });
    await reloadVoices(voice.id);
    field('cv-status').textContent = `Voz adicionada: ${voice.label}.`;
    setStatus(`Voz adicionada: ${voice.label}.`);
  } catch (err) {
    field('cv-status').textContent = message(err);
  } finally {
    button.disabled = false;
  }
}

function cvRenderList(): void {
  const list = field('cv-list');
  list.textContent = '';
  if (!cvSpeakers) return;
  const gender = field<HTMLSelectElement>('cv-gender').value;
  const accent = field<HTMLSelectElement>('cv-accent').value;
  const age = field<HTMLSelectElement>('cv-age').value;
  const matches = cvSpeakers.filter(
    (s) => (!gender || s.gender === gender) && (!accent || s.accent === accent) && (!age || s.age === age),
  );
  for (const speaker of matches.slice(0, CV_MAX_ROWS)) {
    const item = document.createElement('li');
    item.className = 'result cv-row';
    const name = document.createElement('span');
    name.className = 'result-name';
    name.textContent = cvLabel(speaker);
    const meta = document.createElement('span');
    meta.className = 'result-meta';
    meta.textContent = `${speaker.clips.length} ${speaker.clips.length === 1 ? 'trecho' : 'trechos'}`;
    const play = document.createElement('button');
    play.type = 'button';
    play.textContent = '▶';
    play.setAttribute('aria-label', `Ouvir ${cvLabel(speaker)}`);
    play.addEventListener('click', () => void cvPlay(speaker));
    const add = document.createElement('button');
    add.type = 'button';
    add.textContent = 'Adicionar';
    add.setAttribute('aria-label', `Adicionar ${cvLabel(speaker)}`);
    add.addEventListener('click', () => void cvAdd(speaker, add));
    item.append(name, meta, play, add);
    list.append(item);
  }
  const status = field('cv-status');
  if (matches.length === 0) status.textContent = 'Nenhuma pessoa com esses filtros.';
  else if (matches.length > CV_MAX_ROWS) {
    status.textContent = `Mostrando ${CV_MAX_ROWS} de ${matches.length} pessoas. Refine os filtros.`;
  } else status.textContent = `${matches.length} ${matches.length === 1 ? 'pessoa' : 'pessoas'}.`;
}

async function cvLoad(): Promise<void> {
  if (cvLoading) return;
  cvLoading = true;
  cvSetError(null);
  field('cv-status').textContent = 'Preparando o arquivo… (só na primeira vez)';
  try {
    const result = await invoke<{ ok: true; speakers: CvSpeaker[] } | { ok: false; error: string }>('cv-index');
    if (!result.ok) {
      cvSpeakers = null;
      field('cv-list').textContent = '';
      field('cv-status').textContent = '';
      cvSetError(result.error);
      return;
    }
    cvSpeakers = result.speakers;
    cvFillSelect('cv-gender', cvSpeakers.map((s) => s.gender));
    cvFillSelect('cv-accent', cvSpeakers.map((s) => s.accent));
    cvFillSelect('cv-age', cvSpeakers.map((s) => s.age));
    cvRenderList();
  } catch (err) {
    field('cv-status').textContent = '';
    cvSetError(message(err));
  } finally {
    cvLoading = false;
  }
}

/** Relê a lista de vozes do principal e seleciona `selectId`, se dado. */
async function reloadVoices(selectId?: string, voices?: Voice[]): Promise<void> {
  if (!state) return;
  state.voices = voices ?? (await invoke<AppState>('state')).voices;
  const select = field<HTMLSelectElement>('voice');
  if (selectId) select.value = '';
  renderVoices();
  if (selectId && Array.from(select.options).some((o) => o.value === selectId)) select.value = selectId;
  updateVoiceOutroVisibility();
}

function renameVoice(): void {
  const voiceId = field<HTMLSelectElement>('voice').value;
  const current = state?.voices.find((v) => v.id === voiceId);
  if (!current) return;
  const dialog = field<HTMLDialogElement>('voice-rename-dialog');
  const input = field<HTMLInputElement>('voice-rename-input');
  input.value = current.label;
  dialog.dataset.voiceId = voiceId;
  dialog.showModal();
  input.select();
}

async function saveRename(): Promise<void> {
  const dialog = field<HTMLDialogElement>('voice-rename-dialog');
  const voiceId = dialog.dataset.voiceId ?? '';
  const label = value('voice-rename-input').trim();
  if (!label) return;
  try {
    const voices = await invoke<Voice[]>('cv-rename-voice', { voiceId, label });
    dialog.close();
    await reloadVoices(voiceId, voices);
    setStatus('Voz renomeada.');
  } catch (err) {
    setStatus(message(err), true);
  }
}

async function removeVoice(): Promise<void> {
  const voiceId = field<HTMLSelectElement>('voice').value;
  const current = state?.voices.find((v) => v.id === voiceId);
  if (!current) return;
  if (!confirm(`Remover a voz "${current.label}"?`)) return;
  try {
    const voices = await invoke<Voice[]>('cv-remove-voice', { voiceId });
    field<HTMLSelectElement>('voice').value = '';
    await reloadVoices(undefined, voices);
    if (state && !voices.some((v) => v.id === state!.config.voice)) {
      const select = field<HTMLSelectElement>('voice');
      if (Array.from(select.options).some((o) => o.value === 'padrao')) select.value = 'padrao';
      updateVoiceOutroVisibility();
      state.config = await invoke<AppConfig>('save-config', { voice: select.value });
    }
    setStatus('Voz removida.');
  } catch (err) {
    setStatus(message(err), true);
  }
}

function wireCvBrowser(): void {
  const dialog = field<HTMLDialogElement>('cv-browser');
  field('cv-open').addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
    field('cv-close').focus();
    if (!cvSpeakers) void cvLoad();
  });
  field('cv-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    cvPlayToken++;
    cvStopAudio();
  });
  for (const id of ['cv-gender', 'cv-accent', 'cv-age']) field(id).addEventListener('change', cvRenderList);
  field('cv-error-settings').addEventListener('click', () => {
    dialog.close();
    setSettingsOpen(true);
    field('pick-cv-archive').focus();
  });
  field('voice-rename').addEventListener('click', renameVoice);
  field('voice-rename-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void saveRename();
  });
  field('voice-rename-cancel').addEventListener('click', () => field<HTMLDialogElement>('voice-rename-dialog').close());
  // O bindPick grava o caminho no campo; só descarta o índice se ele mudou.
  let cvArchiveSeen = '';
  field('pick-cv-archive').addEventListener('click', () => {
    cvArchiveSeen = value('cfg-cv-archive');
  });
  field('cfg-cv-archive').addEventListener('picked', () => {
    if (value('cfg-cv-archive') !== cvArchiveSeen) cvSpeakers = null;
  });
  field('voice-remove').addEventListener('click', () => void removeVoice());
  field('voice').addEventListener('change', updateVoiceTools);
}

// --- Assistente "Preparar motores" -------------------------------------------

const SETUP_PY_ENGINES = ['chatterbox', 'qwen', 'kokoro'];
const SETUP_LOG_MAX = 500;
let setupRunning = false;
/** Já abriu sozinho nesta sessão (não insiste). */
let setupAutoTried = false;
/** "Baixar todos": confirma sozinho os itens que ainda vierem. */
let setupAcceptAll = false;
/** Decisões tomadas antes do pedido chegar, por chave do item. */
const setupDecisions = new Map<string, boolean>();
/** Pedidos de confirmação esperando resposta, por chave do item. */
const setupAsks = new Map<string, number>();
const setupLogLines: string[] = [];

function setupKey(item: SetupItem): string {
  return item.kind + ':' + item.name;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !(bytes > 0)) return 'tamanho desconhecido';
  if (bytes >= 1e9) return (bytes / 1e9).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' GB';
  return Math.max(1, Math.round(bytes / 1e6)).toLocaleString('pt-BR') + ' MB';
}

function setupLog(line: string): void {
  setupLogLines.push(line);
  if (setupLogLines.length > SETUP_LOG_MAX) setupLogLines.splice(0, setupLogLines.length - SETUP_LOG_MAX);
  const pre = field('setup-log');
  pre.hidden = false;
  pre.textContent = setupLogLines.join('\n');
  pre.scrollTop = pre.scrollHeight;
}

function setupChosen(): string[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>('#setup-engines input[data-engine]'))
    .filter((input) => input.checked && !input.disabled)
    .map((input) => input.dataset.engine!);
}

function renderSetupEngines(engines: EngineInfo[]): void {
  const list = field('setup-engines');
  list.replaceChildren();
  for (const info of engines) {
    const li = document.createElement('li');
    li.className = 'result';
    const row = document.createElement('div');
    row.className = 'result-main';
    const label = document.createElement('label');
    label.className = 'check result-name';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.engine = info.id;
    const installable = SETUP_PY_ENGINES.includes(info.id);
    box.disabled = !installable || info.available || setupRunning;
    box.checked = installable && !info.available;
    label.append(box, info.label);
    const meta = document.createElement('span');
    meta.className = 'result-meta';
    meta.textContent = info.available ? 'Pronto' : info.reason ?? 'Faltando';
    row.append(label, meta);
    li.append(row);
    list.append(li);
  }
  const higgs = engines.find((e) => e.id === 'higgs');
  field('setup-higgs').hidden = !higgs || higgs.available;
}

function setupDecide(key: string, ok: boolean): void {
  const id = setupAsks.get(key);
  if (id !== undefined) {
    setupAsks.delete(key);
    void invoke('setup-confirm', { id, ok });
  } else {
    setupDecisions.set(key, ok);
  }
  if (!ok) field('setup-step').textContent = 'A instalação para sem este item.';
  const row = document.querySelector<HTMLElement>('#setup-downloads li[data-key="' + CSS.escape(key) + '"]');
  if (row) {
    row.querySelectorAll('button').forEach((b) => (b.disabled = true));
    const meta = row.querySelector('.setup-choice');
    if (meta) meta.textContent = ok ? 'Aprovado' : 'Não baixado';
  }
}

function renderSetupDownloads(items: SetupItem[]): void {
  const list = field('setup-downloads');
  list.replaceChildren();
  for (const item of items) {
    const key = setupKey(item);
    const li = document.createElement('li');
    li.className = 'result';
    li.dataset.key = key;
    const row = document.createElement('div');
    row.className = 'result-main';
    const name = document.createElement('span');
    name.className = 'result-name';
    name.textContent = item.name;
    const size = document.createElement('span');
    size.className = 'result-meta';
    size.textContent = formatBytes(item.bytes);
    row.append(name, size);
    const origin = document.createElement('p');
    origin.className = 'muted field-help';
    origin.textContent = item.origin;
    const actions = document.createElement('div');
    actions.className = 'result-actions';
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.textContent = 'Baixar';
    yes.addEventListener('click', () => setupDecide(key, true));
    const no = document.createElement('button');
    no.type = 'button';
    no.textContent = 'Não baixar';
    no.addEventListener('click', () => setupDecide(key, false));
    const choice = document.createElement('span');
    choice.className = 'muted setup-choice';
    actions.append(yes, no, choice);
    li.append(row, origin, actions);
    list.append(li);
  }
  field('setup-downloads-wrap').hidden = items.length === 0;
}

function setSetupRunning(running: boolean): void {
  setupRunning = running;
  field<HTMLButtonElement>('setup-install').disabled = running;
  field<HTMLButtonElement>('setup-cancel').disabled = !running;
  field<HTMLProgressElement>('setup-progress').hidden = !running;
  document.querySelectorAll<HTMLInputElement>('#setup-engines input[data-engine]').forEach((input) => {
    if (running) input.disabled = true;
  });
}

async function refreshSetupState(): Promise<void> {
  const data = await invoke<{ engines: EngineInfo[]; venv: string | null }>('setup-state');
  renderSetupEngines(data.engines);
}

async function runSetup(): Promise<void> {
  const engines = setupChosen();
  if (!engines.length) {
    field('setup-step').textContent = 'Marque pelo menos um motor.';
    return;
  }
  setupAcceptAll = false;
  setupDecisions.clear();
  setupAsks.clear();
  field('setup-retry').hidden = true;
  field('setup-numpy').hidden = true;
  setSetupRunning(true);
  field('setup-step').textContent = 'Consultando os tamanhos…';
  try {
    renderSetupDownloads(await invoke<SetupItem[]>('setup-plan', { engines }));
    field('setup-step').textContent = 'Instalando…';
    const result = await invoke<SetupResult>('setup-install', { engines });
    if (result.numpyChanged) {
      const numpy = field('setup-numpy');
      numpy.textContent = 'O numpy mudou de ' + result.numpyChanged.before + ' para ' + result.numpyChanged.after + '. Teste os outros motores.';
      numpy.hidden = false;
    }
    const failed = engines.filter((id) => !result.tested[id]);
    field('setup-step').textContent = failed.length
      ? 'Teste falhou: ' + failed.join(', ') + '. Veja o log.'
      : result.switched
        ? 'Pronto. O Python dos motores agora é o do assistente.'
        : 'Pronto.';
    field('setup-retry').hidden = failed.length === 0;
  } catch (err) {
    field('setup-step').textContent = message(err);
    field('setup-retry').hidden = false;
  } finally {
    setSetupRunning(false);
    setupAsks.clear();
    await refreshSetupState().catch(() => undefined);
  }
}

function onSetupEvent(event: SetupEvent): void {
  if (event.type === 'log') {
    setupLog(event.line);
  } else if (event.type === 'progress') {
    const bar = field<HTMLProgressElement>('setup-progress');
    if (event.total && event.total > 0) {
      bar.max = event.total;
      bar.value = event.done;
    } else {
      bar.removeAttribute('value');
    }
    field('setup-step').textContent = 'Etapa: ' + event.step;
  } else if (event.type === 'confirm') {
    const key = setupKey(event.item);
    if (!document.querySelector('#setup-downloads li[data-key="' + CSS.escape(key) + '"]')) {
      // Item fora da lista mostrada: acrescenta, para sempre haver nome, origem e tamanho.
      const items = [event.item];
      const wrap = field('setup-downloads');
      const before = Array.from(wrap.children);
      renderSetupDownloads(items);
      wrap.prepend(...before);
    }
    setupAsks.set(key, event.id);
    const decided = setupDecisions.get(key);
    if (decided !== undefined) {
      setupDecisions.delete(key);
      setupDecide(key, decided);
    } else if (setupAcceptAll) {
      setupDecide(key, true);
    } else {
      field('setup-step').textContent = 'Confirme o download: ' + event.item.name + ' (' + formatBytes(event.item.bytes) + ').';
    }
  }
}

async function openSetup(): Promise<void> {
  const dialog = field<HTMLDialogElement>('setup-dialog');
  if (!dialog.open) dialog.showModal();
  field('setup-close').focus();
  try {
    await refreshSetupState();
    const help = await invoke<{ steps: string[]; links: string[] }>('setup-higgs-help');
    const steps = field('setup-higgs-steps');
    steps.replaceChildren(...help.steps.map((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }));
    const links = field('setup-higgs-links');
    links.replaceChildren(...help.links.map((url) => {
      const code = document.createElement('code');
      code.textContent = url;
      return code;
    }));
  } catch (err) {
    field('setup-step').textContent = message(err);
  }
}

/** Abre sozinho na primeira vez, se nenhum motor estiver disponível. */
function maybeAutoSetup(): void {
  if (!state || setupAutoTried || state.config.setupSeen) return;
  const engines = state.engines;
  if (!engines.length || engines.some((e) => e.reason === 'Verificando o Python…')) return;
  setupAutoTried = true;
  if (engines.some((e) => e.available)) return;
  void openSetup();
}

function showZoom(factor: number): void {
  const percent = Math.round(factor * 100) + '%';
  const reset = field('zoom-reset');
  reset.textContent = percent;
  reset.setAttribute('aria-label', 'Zoom ' + percent + '. Voltar a 100%');
  field<HTMLButtonElement>('zoom-out').disabled = factor <= 0.5;
  field<HTMLButtonElement>('zoom-in').disabled = factor >= 2;
}

/** O processo principal aplica e grava o zoom; a tela só pede e mostra. */
function wireZoom(): void {
  if (window.voz.isServer) return;
  for (const direction of ['out', 'reset', 'in']) {
    field('zoom-' + direction).addEventListener('click', () => {
      void invoke('zoom-step', { direction }).catch((err) => setStatus(message(err), true));
    });
  }
  window.voz.onZoom(showZoom);
  void invoke<number>('zoom-get').then(showZoom).catch(() => undefined);
}

/** Vídeo da lista de ajuda (ver src/videos.ts). */
interface HelpVideo {
  title: string;
  duration: number;
  version: string;
  url: string;
  newer: boolean;
}

/** Endereço do vídeo aberto no player. */
let videoUrlNow = '';
/** Identifica a busca mais recente: resposta de uma busca antiga é ignorada. */
let videosCall = 0;

function resetVideoPlayer(): void {
  const player = field<HTMLVideoElement>('videos-player');
  videoUrlNow = '';
  player.pause();
  player.removeAttribute('src');
  player.load();
  player.hidden = true;
  field('videos-download').hidden = true;
}

function showVideosError(text: string): void {
  field('videos-error-text').textContent = text;
  field('videos-error').hidden = !text;
}

function playVideo(video: HelpVideo, button: HTMLButtonElement): void {
  const player = field<HTMLVideoElement>('videos-player');
  document.querySelectorAll('#videos-list [aria-current]').forEach((el) => el.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'true');
  showVideosError('');
  videoUrlNow = video.url;
  player.setAttribute('aria-label', video.title);
  player.src = video.url;
  player.hidden = false;
  field('videos-download').hidden = false;
  // A falha ao carregar aparece pelo evento `error` do player.
  void player.play().catch(() => undefined);
}

function videoItem(video: HelpVideo): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'result';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'link-button';
  button.textContent = video.title;
  button.addEventListener('click', () => playVideo(video, button));
  const meta = document.createElement('span');
  meta.className = 'result-meta';
  meta.textContent = ' · v' + video.version + ' · ' + clock(video.duration);
  li.append(button, meta);
  if (video.newer) {
    const note = document.createElement('p');
    note.className = 'muted field-help';
    note.textContent = 'Mostra a v' + video.version + '. Atualize o Voz para ter o que aparece no vídeo.';
    li.append(note);
  }
  return li;
}

async function loadVideos(): Promise<void> {
  const call = ++videosCall;
  resetVideoPlayer();
  showVideosError('');
  field('videos-list').replaceChildren();
  field('videos-status').textContent = 'Carregando a lista de vídeos…';
  try {
    const videos = await invoke<HelpVideo[]>('help-videos');
    if (call !== videosCall) return;
    field('videos-status').textContent = videos.length ? '' : 'Nenhum vídeo publicado ainda.';
    field('videos-list').replaceChildren(...videos.map(videoItem));
  } catch (err) {
    if (call !== videosCall) return;
    field('videos-status').textContent = '';
    showVideosError(message(err));
  }
}

function wireVideos(): void {
  const dialog = field<HTMLDialogElement>('videos-dialog');
  field('open-videos').addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
    field('videos-close').focus();
    void loadVideos();
  });
  field('videos-close').addEventListener('click', () => dialog.close());
  field('videos-retry').addEventListener('click', () => void loadVideos());
  field('videos-download').addEventListener('click', () => {
    void invoke('open-help-video', { url: videoUrlNow }).catch((err) => showVideosError(message(err)));
  });
  field('videos-player').addEventListener('error', () => {
    if (videoUrlNow) showVideosError('Não foi possível tocar o vídeo. Verifique a internet.');
  });
  dialog.addEventListener('close', () => {
    videosCall++;
    resetVideoPlayer();
    field('open-videos').focus();
  });
}

function wireSetup(): void {
  const dialog = field<HTMLDialogElement>('setup-dialog');
  field('open-setup').addEventListener('click', () => {
    setSettingsOpen(false);
    void openSetup();
  });
  field('setup-close').addEventListener('click', () => dialog.close());
  field('setup-install').addEventListener('click', () => void runSetup());
  field('setup-retry').addEventListener('click', () => void runSetup());
  field('setup-cancel').addEventListener('click', () => void invoke('setup-cancel'));
  field('setup-accept-all').addEventListener('click', () => {
    setupAcceptAll = true;
    document.querySelectorAll<HTMLElement>('#setup-downloads li[data-key]').forEach((li) => {
      const yes = li.querySelector<HTMLButtonElement>('button');
      if (yes && !yes.disabled) setupDecide(li.dataset.key!, true);
    });
  });
  dialog.addEventListener('close', () => {
    // Fechar recusa as confirmações pendentes e interrompe a instalação.
    if (setupRunning || setupAsks.size) void invoke('setup-cancel').catch(() => undefined);
    setupDecisions.clear();
    setupAcceptAll = false;
    if (state && !state.config.setupSeen) {
      state.config.setupSeen = true;
      void invoke('setup-seen').catch(() => undefined);
    }
  });
  window.voz.onSetup(onSetupEvent);
}

function setSettingsOpen(open: boolean): void {
  const dialog = field<HTMLDialogElement>('settings-overlay');
  if (open) {
    if (!dialog.open) dialog.showModal();
    field('close-settings').focus();
  } else if (dialog.open) {
    dialog.close();
  }
}

function wire(): void {
  field<HTMLTextAreaElement>('text').addEventListener('input', updateEstimate);
  field('open-texts').addEventListener('click', () => void openTexts());
  wireTabs();
  field('open-audio').addEventListener('click', () => void openAudio());
  field('dictate-toggle').addEventListener('click', toggleDictation);
  field('dictate-copy').addEventListener('click', () =>
    void copyDictation(field<HTMLButtonElement>('dictate-copy')),
  );
  field('dictate-to-speak').addEventListener('click', dictateToSpeak);
  window.addEventListener('beforeunload', () => cancelDictation());
  field('transcribe').addEventListener('click', () => void runTranscription(audioQueue.slice()));
  field('transcribe-cancel').addEventListener('click', () => {
    field('transcribe-progress').textContent = 'Cancelando…';
    void invoke('transcribe-cancel').catch((err) => setStatus(message(err), true));
  });
  field('whisper-lang').addEventListener('change', () => void saveWhisperOptions());
  field('whisper-srt').addEventListener('change', () => void saveWhisperOptions());
  field('whisper-device').addEventListener('change', () => void saveWhisperOptions());
  field('open-settings').addEventListener('click', () => setSettingsOpen(true));
  field('close-settings').addEventListener('click', () => setSettingsOpen(false));
  // Esc e clique fora fecham pelo closedby="any"; o foco volta ao ⚙.
  field('settings-overlay').addEventListener('close', () => field('open-settings').focus());

  field('voice').addEventListener('change', updateVoiceOutroVisibility);
  field('pick-voice').addEventListener('click', async () => {
    try {
      const picked = await invoke<string | null>('choose-file', { kind: 'wav', target: 'voiceOutro' });
      if (picked) {
        field('voice-outro').textContent = picked;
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

  field('generate').addEventListener('click', () => void runGeneration());
  field('cancel').addEventListener('click', () => {
    setVoiceStatus('cancelling', 'Cancelando…');
    void invoke('cancel').catch((err) => setStatus(message(err), true));
  });
  field('save-config').addEventListener('click', () => void saveSettings());
  field('check-update').addEventListener('click', () => void checkUpdateNow());
  field('apply-update').addEventListener('click', () => void applyUpdate());
  field('download-whisper-server').addEventListener('click', () => void invoke('open-whisper-download', { item: 'server' }));
  field('download-whisper-model').addEventListener('click', () => void invoke('open-whisper-download', { item: 'model' }));
  for (const id of ['download-cv', 'cv-error-download']) {
    field(id).addEventListener('click', () => {
      void invoke('open-cv-download', { item: 'pt-BR' }).catch((err) => setStatus(message(err), true));
    });
  }
  // Atalho visível no topo: abre as Configurações (onde aparece o andamento) e atualiza.
  field('update-top').addEventListener('click', () => {
    setSettingsOpen(true);
    if (releaseOnTop) {
      void invoke('update-open-release').catch((err) => setStatus(message(err), true));
      return;
    }
    void applyUpdate();
  });
  field('release-site').addEventListener('click', () => {
    void invoke('update-open-release').catch((err) => setStatus(message(err), true));
  });
  field('update-check').addEventListener('change', async () => {
    try {
      await invoke('save-config', { updateCheck: field<HTMLInputElement>('update-check').checked });
    } catch (err) {
      setStatus(message(err), true);
    }
  });

  document.addEventListener('click', (event) => {
    const target = event.target as Node;
    const temaMenu = document.querySelector('.theme-menu');
    if (temaMenu && !temaMenu.contains(target)) setTemaPanel(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!field('theme-panel').hidden) {
      setTemaPanel(false);
      field('theme-toggle').focus();
    }
  });

  bindPick('pick-exe', 'exe', 'exe', 'cfg-exe');
  bindPick('pick-model', 'any', 'model', 'cfg-model');
  bindPick('pick-tokenizer', 'json', 'tokenizer', 'cfg-tokenizer');
  bindPick('pick-python', 'exe', 'python', 'cfg-python');
  bindPick('pick-whisper-exe', 'exe', 'whisperExe', 'cfg-whisper-exe');
  bindPick('pick-whisper-model', 'any', 'whisperModel', 'cfg-whisper-model');
  bindPick('pick-whisper-server', 'exe', 'whisperServer', 'cfg-whisper-server');
  bindPick('pick-cv-archive', 'tgz', 'commonVoiceArchive', 'cfg-cv-archive');
  wireCvBrowser();
  wireZoom();
  wireVideos();
  wireSetup();
}

window.voz.onProgress((progress) => {
  const wrap = field('progress-wrap');
  if (progress.phase === 'plan') {
    setRibbonPlan(progress);
    return;
  }
  wrap.hidden = false;
  if (progress.phase === 'loading') {
    updateRibbon(progress.doneChunks ?? 0, -1);
    const label = progress.engineLabel || progress.engine || '';
    setVoiceStatus('loading', 'Carregando ' + label + '…');
    field('progress-text').textContent = 'Carregando o modelo ' + label + '…';
    return;
  }
  const total = progress.totalChunks ?? progress.chunks ?? 0;
  const done = progress.doneChunks ?? 0;
  const current = progress.currentChunk ?? 0;
  updateRibbon(done, current - 1);
  const label = progress.engineLabel || progress.engine || '';
  const engineIndex = progress.engineIndex ?? 0;
  const engines = progress.engines ?? 0;
  setVoiceStatus('generating', 'Gerando: ' + label + ', ' + engineIndex + ' de ' + engines);
  field('progress-text').textContent =
    'Gerando com ' + label + ' (' + engineIndex + ' de ' + engines + '), trecho ' +
    current + ' de ' + total + '; ' + clock(progress.elapsedSec ?? 0);
});

window.voz.onTranscribeProgress((progress) => {
  field('transcribe-progress').textContent =
    'arquivo ' + progress.fileIndex + ' de ' + progress.files + ' · ' + progress.percent +
    '% · ' + clock(progress.elapsedSec);
});

/** O atalho global alterna gravar/parar pelo evento IPC `dictate-toggle`. */
window.voz.onDictateToggle(() => toggleDictation());

/** O principal informa se o atalho configurado está registrado (ou em uso). */
window.voz.onDictateShortcut((info) => {
  if (!state) return;
  state.dictate.shortcut = info.accelerator;
  state.dictate.registered = info.registered;
  state.dictate.warning = info.warning;
  renderDictateShortcut(state.dictate);
});

window.voz.onWarning((text) => showWarning(text));

window.voz.onEngines((engines) => {
  if (!state) {
    pendingEngines = engines;
    return;
  }
  state.engines = engines;
  renderEngines();
  renderVoices();
  maybeAutoSetup();
});

window.voz.onResources((resources) => {
  if (!state) return;
  state.resources = resources;
  renderResources();
});

window.voz.onUpdate((info) => renderUpdate(info));

/** Marca na tela os motores vindos de `--engine`, avisa e destaca os marcados. */
function applyArgsPayload(payload: {
  engines: string[] | null;
  warnings: string[];
  announcement?: string | null;
}): void {
  if (payload.engines) {
    const chosen = new Set(payload.engines);
    document.querySelectorAll<HTMLInputElement>('#engines input[data-engine]').forEach((input) => {
      input.checked = chosen.has(input.dataset.engine!);
    });
    renderVoices();
    highlightEngines(payload.engines);
    void updateEstimate();
    void updateResources();
  }
  if (payload.warnings.length) {
    showWarning(payload.warnings.join(' '));
  } else if (payload.announcement) {
    showNotice(payload.announcement, 'info', ARGS_NOTICE_MS);
  }
}

window.voz.onArgs((payload) => {
  if (!state) {
    pendingArgs = payload;
    return;
  }
  applyArgsPayload(payload);
});

/** No navegador (modo servidor) some o que só existe no desktop. */
function isServer(): boolean {
  return window.voz.isServer === true;
}

function hideDesktopOnly(): void {
  if (!isServer()) return;
  for (const el of document.querySelectorAll<HTMLElement>('[data-desktop-only]')) el.hidden = true;
  field('update-top').hidden = true;
}

async function init(): Promise<void> {
  hideDesktopOnly();
  wire();
  renderQueue();
  renderResults();
  renderAudioQueue();
  renderTranscripts();
  renderDictation();
  updateDictateButtons();
  updateEstimate();
  try {
    await loadState();
    if (pendingArgs) {
      applyArgsPayload(pendingArgs);
      pendingArgs = null;
    }
    setVoiceStatus('ready', 'Pronto');
    maybeAutoSetup();
    startResourceTimer();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !busy) void updateResources();
    });
    try {
      const last = await invoke<{ phase: string; reason?: string } | null>('update-last-install');
      if (last && last.phase === 'failed') {
        showWarning('A última atualização falhou' + (last.reason ? ' (' + last.reason + ')' : '') + '.');
      }
    } catch {
      /* sem registro de atualização */
    }
  } catch (err) {
    setVoiceStatus('error', 'Erro');
    setStatus(message(err), true);
  }
}

// --- Tema (Claro / Escuro / Automático) ------------------------------------
// Padrão da planta (Setor E): botão de ícone redondo no canto direito da barra,
// com o ícone do tema escolhido; abre um menu com o cabeçalho "Tema" e os três
// itens (Claro, Escuro, Automático). O item em uso fica destacado, escolher
// aplica na hora e fecha o menu. A escolha vai para o localStorage na chave
// `tema` (padrão `sistema`), que acompanha o `prefers-color-scheme` em tempo
// real pelo próprio CSS (sem `data-theme`, o par claro/escuro da media query vale).
type Tema = 'claro' | 'escuro' | 'sistema';

interface TemaOpcao {
  valor: Tema;
  titulo: string;
  icone: string;
}

const TEMA_KEY = 'tema';

const ICONE_SOL =
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">' +
  '<circle cx="12" cy="12" r="4" fill="currentColor"/>' +
  '<g stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
  '<path d="M12 2v3"/><path d="M12 19v3"/><path d="M2 12h3"/><path d="M19 12h3"/>' +
  '<path d="M4.9 4.9 7 7"/><path d="M17 17l2.1 2.1"/><path d="M4.9 19.1 7 17"/><path d="M17 7l2.1-2.1"/>' +
  '</g></svg>';

const ICONE_LUA =
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">' +
  '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" fill="currentColor"/></svg>';

const ICONE_CLARO_ESCURO =
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">' +
  '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg>';

const TEMAS: TemaOpcao[] = [
  { valor: 'claro', titulo: 'Claro', icone: ICONE_SOL },
  { valor: 'escuro', titulo: 'Escuro', icone: ICONE_LUA },
  { valor: 'sistema', titulo: 'Automático (sistema)', icone: ICONE_CLARO_ESCURO },
];

/** Tema salvo no computador; `sistema` quando ausente ou inválido. */
function lerTema(): Tema {
  try {
    const salvo = localStorage.getItem(TEMA_KEY);
    if (salvo === 'claro' || salvo === 'escuro' || salvo === 'sistema') return salvo;
  } catch {
    /* perfil sem armazenamento */
  }
  return 'sistema';
}

/** `sistema` não escreve `data-theme`: o CSS segue o `prefers-color-scheme`. */
function aplicarTema(tema: Tema): void {
  const raiz = document.documentElement;
  if (tema === 'claro') raiz.dataset.theme = 'light';
  else if (tema === 'escuro') raiz.dataset.theme = 'dark';
  else delete raiz.dataset.theme;
}

function setTemaPanel(open: boolean): void {
  field('theme-panel').hidden = !open;
  field('theme-toggle').setAttribute('aria-expanded', String(open));
}

/** Marca o ícone do botão e o item ativo do menu. */
function renderTema(tema: Tema): void {
  const opcao = TEMAS.find((item) => item.valor === tema) ?? TEMAS[2];
  const botao = field<HTMLButtonElement>('theme-toggle');
  botao.innerHTML = opcao.icone;
  for (const item of document.querySelectorAll<HTMLButtonElement>('#theme-panel .theme-item')) {
    const ativo = item.dataset.theme === tema;
    item.classList.toggle('active', ativo);
    item.setAttribute('aria-pressed', String(ativo));
  }
}

function definirTema(tema: Tema): void {
  try {
    localStorage.setItem(TEMA_KEY, tema);
  } catch {
    /* perfil sem armazenamento */
  }
  aplicarTema(tema);
  renderTema(tema);
  setTemaPanel(false);
}

/** Monta o menu "Tema" com os três itens (ícone, rótulo e marca do ativo). */
function montarTema(): void {
  const painel = field('theme-panel');
  painel.textContent = '';
  const titulo = document.createElement('p');
  titulo.className = 'theme-panel-title';
  titulo.textContent = 'Tema';
  painel.append(titulo);
  for (const opcao of TEMAS) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'theme-item';
    item.dataset.theme = opcao.valor;
    item.setAttribute('aria-pressed', 'false');
    const icone = document.createElement('span');
    icone.className = 'theme-item-icon';
    icone.innerHTML = opcao.icone;
    const rotulo = document.createElement('span');
    rotulo.className = 'theme-item-label';
    rotulo.textContent = opcao.titulo;
    const marca = document.createElement('span');
    marca.className = 'theme-item-check';
    marca.setAttribute('aria-hidden', 'true');
    marca.textContent = '✓';
    item.append(icone, rotulo, marca);
    item.addEventListener('click', () => definirTema(opcao.valor));
    painel.append(item);
  }
}

function initTema(): void {
  montarTema();
  const atual = lerTema();
  aplicarTema(atual);
  renderTema(atual);
  field('theme-toggle').addEventListener('click', () => {
    setTemaPanel(field('theme-panel').hidden !== false);
  });
}

initTema();

void init();
