import type { ExecFileOptions } from 'child_process';

/**
 * Entrada da área de transferência (subconjunto do `ClipboardItem` do Electron).
 * `types` traz todos os formatos de uma vez (texto, HTML, imagem…), o que
 * permite restaurar tudo o que o usuário tinha antes do ditado.
 */
export interface ClipboardItemLike {
  readonly types: string[];
  getType?(type: string): Promise<unknown>;
}

/**
 * Subconjunto do `clipboard` do Electron usado por `pasteText`. No Electron 45 a
 * API é assíncrona e baseada em `ClipboardItem`: `read()` devolve os itens e
 * `write()` os grava de uma vez.
 */
export interface ClipboardLike {
  read(): Promise<ClipboardItemLike[]>;
  writeText(text: string): Promise<void>;
  write(data: ClipboardItemLike[]): Promise<void>;
}

/** `execFile` promissificado, injetável nos testes. */
export type ExecFileFn = (
  file: string,
  args: string[],
  options?: ExecFileOptions,
) => Promise<void>;

export interface PasteDeps {
  /** Sistema operacional (`process.platform`). */
  platform: string;
  /** Área de transferência do Electron (ou dublê). */
  clipboard: ClipboardLike;
  /** Executa um processo sem shell (o texto nunca vai na linha de comando). */
  execFile: ExecFileFn;
  /** Localiza uma ferramenta no PATH (Linux); devolve `null` quando ausente. */
  which: (command: string) => string | null;
  /** Espera antes de restaurar a área de transferência (padrão 500 ms). */
  delayMs?: number;
}

/** Espera antes de devolver a área de transferência original. */
export const PASTE_RESTORE_MS = 500;

/**
 * Script do PowerShell: pressiona Ctrl+V por `SendInput` (via `Add-Type`). O
 * texto ditado vai só pela área de transferência — nunca na linha de comando —,
 * e o script não lê nem imprime nada.
 */
export const WINDOWS_PASTE_SCRIPT = String.raw`$code = @'
using System;
using System.Runtime.InteropServices;

public static class VozPaste
{
    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public INPUTUNION u; }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    public static void Paste()
    {
        INPUT[] inputs = new INPUT[4];
        ushort[] keys = new ushort[] { 0x11, 0x56, 0x56, 0x11 };
        uint[] flags = new uint[] { 0, 0, 2, 2 };
        for (int i = 0; i < 4; i++)
        {
            inputs[i].type = 1;
            inputs[i].u.ki.wVk = keys[i];
            inputs[i].u.ki.wScan = 0;
            inputs[i].u.ki.dwFlags = flags[i];
            inputs[i].u.ki.time = 0;
            inputs[i].u.ki.dwExtraInfo = IntPtr.Zero;
        }
        SendInput(4, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
}
'@
Add-Type -TypeDefinition $code
[VozPaste]::Paste()
`;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Ferramenta de colagem do Linux, na ordem de preferência. */
function linuxTool(
  which: (command: string) => string | null,
): { file: string; args: string[] } | null {
  if (which('wtype')) return { file: 'wtype', args: ['-M', 'ctrl', 'v', '-m', 'ctrl'] };
  if (which('xdotool')) return { file: 'xdotool', args: ['key', 'ctrl+v'] };
  return null;
}

/**
 * Cola o texto ditado no app em foco: guarda a área de transferência atual
 * (texto, HTML e imagem vêm juntos nos itens do `read()`), escreve o texto, envia
 * Ctrl+V pelo app em foco e restaura o que havia depois de `delayMs`. Devolve
 * `'pasted'` quando o Ctrl+V foi enviado e `'copied'` quando não deu para colar
 * — aí o texto fica na área de transferência para o usuário colar à mão (Windows
 * sem PowerShell, Linux sem `wtype`/`xdotool`, ou falha do próprio processo).
 */
export async function pasteText(text: string, deps: PasteDeps): Promise<'pasted' | 'copied'> {
  const { clipboard, execFile, which, platform } = deps;
  const delayMs = deps.delayMs ?? PASTE_RESTORE_MS;

  // Sem os itens originais, nada a restaurar — mas a colagem ainda acontece.
  let saved: ClipboardItemLike[] = [];
  try {
    saved = await clipboard.read();
  } catch {
    saved = [];
  }
  try {
    await clipboard.writeText(text);
  } catch {
    return 'copied';
  }

  try {
    if (platform === 'win32') {
      await execFile('powershell', ['-NoProfile', '-Command', WINDOWS_PASTE_SCRIPT], {
        windowsHide: true,
      });
    } else {
      const tool = linuxTool(which);
      // Sem ferramenta instalada, não há como enviar o Ctrl+V: só copiar.
      if (!tool) return 'copied';
      await execFile(tool.file, tool.args);
    }
    await wait(delayMs);
    if (saved.length) {
      try {
        await clipboard.write(saved);
      } catch {
        /* não deu para restaurar: o texto colado segue disponível */
      }
    }
    return 'pasted';
  } catch {
    // A colagem falhou: o texto ditado continua na área de transferência.
    return 'copied';
  }
}
