/**
 * Canais que a tela pode chamar (`window.voz.invoke`). O preload do Electron e
 * o servidor usam esta mesma lista.
 */
export const CHANNELS: readonly string[] = [
  'state',
  'resources',
  'save-config',
  'estimate',
  'choose-file',
  'choose-texts',
  'choose-out-dir',
  'choose-audio',
  'generate',
  'cancel',
  'transcribe',
  'transcribe-prepare',
  'transcribe-cancel',
  'dictate-check',
  'open-whisper-download',
  'open-cv-download',
  'dictate-transcribe',
  'dictate-state',
  'dictate-result',
  'open-out-dir',
  'read-audio',
  'save-wav',
  'cv-index',
  'cv-clip',
  'cv-add-voice',
  'cv-rename-voice',
  'cv-remove-voice',
  'show-item',
  'update-check',
  'update-download',
  'update-install',
  'update-last-install',
  'update-open-release',
  'setup-state',
  'setup-plan',
  'setup-confirm',
  'setup-install',
  'setup-cancel',
  'setup-seen',
  'setup-higgs-help',
];

/**
 * Canais que só existem no desktop (diálogos nativos, ditado, atualização). O
 * núcleo atende o resto; no servidor estes respondem com erro.
 */
export const DESKTOP_ONLY_CHANNELS: readonly string[] = [
  'choose-texts',
  'choose-out-dir',
  'choose-audio',
  'open-whisper-download',
  'open-cv-download',
  'dictate-state',
  'dictate-result',
  'save-wav',
  'update-check',
  'update-download',
  'update-install',
  'update-last-install',
  'update-open-release',
];
