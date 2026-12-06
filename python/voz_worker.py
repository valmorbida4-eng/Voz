"""Worker Python do Voz: motores de fala em processo persistente.

Protocolo: uma linha JSON por comando em stdin, uma linha JSON por resposta
em stdout; logs e traceback só em stderr. Comandos: probe, load, say, quit.
As bibliotecas pesadas (torch, chatterbox, qwen_tts, kokoro) só são importadas
no load; o probe usa importlib.util.find_spec e é rápido.
"""

import contextlib
import importlib.util
import json
import os
import sys
import time
import traceback

PACKAGES = {"chatterbox": "chatterbox", "qwen": "qwen_tts", "kokoro": "kokoro"}
QWEN_MODEL = "Qwen/Qwen3-TTS-12Hz-0.6B-Base"
KOKORO_VOICE = "pf_dora"
KOKORO_SR = 24000


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def respond(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def probe():
    """Quais motores estão instalados, sem importar os pacotes."""
    found = {}
    for engine, package in PACKAGES.items():
        try:
            found[engine] = importlib.util.find_spec(package) is not None
        except Exception:
            found[engine] = False
    return found


def to_numpy(audio):
    if hasattr(audio, "detach"):
        audio = audio.detach().cpu().numpy()
    elif hasattr(audio, "numpy"):
        audio = audio.numpy()
    return audio


class Worker:
    def __init__(self):
        self.engine = None
        self.model = None
        self.pipeline = None
        self.np = None
        self.sf = None

    def load(self, engine):
        if engine not in PACKAGES:
            raise ValueError("Motor desconhecido: %r" % (engine,))
        # Bibliotecas pesadas só aqui; prints delas vão para stderr para não
        # sujar o protocolo JSON em stdout.
        with contextlib.redirect_stdout(sys.stderr):
            import torch

            torch.set_num_threads(os.cpu_count() or 1)
            import numpy as np
            import soundfile as sf

            self.np = np
            self.sf = sf
            if engine == "chatterbox":
                from chatterbox.mtl_tts import ChatterboxMultilingualTTS

                self.model = ChatterboxMultilingualTTS.from_pretrained(device="cpu")
            elif engine == "qwen":
                from qwen_tts import Qwen3TTSModel

                self.model = Qwen3TTSModel.from_pretrained(
                    QWEN_MODEL, device_map="cpu", dtype=torch.float32
                )
            else:
                try:
                    # O português usa o espeak-ng; o pacote espeakng-loader traz a
                    # biblioteca, então não é preciso instalar o espeak no sistema.
                    import espeakng_loader
                    from phonemizer.backend.espeak.wrapper import EspeakWrapper

                    EspeakWrapper.set_library(espeakng_loader.get_library_path())
                    os.environ.setdefault("ESPEAK_DATA_PATH", espeakng_loader.get_data_path())
                except ImportError:
                    pass
                from kokoro import KPipeline

                self.pipeline = KPipeline(lang_code="p")
        self.engine = engine
        log("motor carregado: %s" % engine)

    def say(self, text, ref, ref_text, out):
        if not text or not text.strip():
            raise ValueError("Texto vazio.")
        if not out:
            raise ValueError("Caminho de saída ausente.")
        started = time.time()
        if self.engine == "chatterbox":
            wav = self.model.generate(text, language_id="pt", audio_prompt_path=ref)
            audio = to_numpy(wav).squeeze()
            sr = int(self.model.sr)
        elif self.engine == "qwen":
            if not ref:
                raise ValueError("Qwen precisa de um WAV de referência.")
            extra = {"ref_text": ref_text} if ref_text else {"x_vector_only_mode": True}
            wav, sr = self.model.generate_voice_clone(
                text=text, language="Portuguese", ref_audio=ref, **extra
            )
            if isinstance(wav, (list, tuple)):
                wav = wav[0]
            audio = to_numpy(wav).squeeze()
            sr = int(sr)
        else:  # kokoro
            parts = []
            for result in self.pipeline(text, voice=KOKORO_VOICE):
                chunk = getattr(result, "audio", None)
                if chunk is None:
                    chunk = result[2]
                parts.append(to_numpy(chunk))
            if not parts:
                raise ValueError("Kokoro não gerou áudio.")
            audio = self.np.concatenate(parts).squeeze()
            sr = KOKORO_SR
        parent = os.path.dirname(out)
        if parent:
            os.makedirs(parent, exist_ok=True)
        self.sf.write(out, audio, sr)
        audio_sec = len(audio) / float(sr)
        return {
            "audio_sec": round(audio_sec, 3),
            "elapsed_sec": round(time.time() - started, 3),
        }


def main():
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    worker = Worker()
    log("voz_worker pronto")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            respond({"ok": False, "error": "JSON inválido."})
            continue
        cmd = req.get("cmd") if isinstance(req, dict) else None
        try:
            if cmd == "probe":
                respond({"ok": True, "engines": probe()})
            elif cmd == "load":
                worker.load(req.get("engine"))
                respond({"ok": True})
            elif cmd == "say":
                if worker.engine is None:
                    raise RuntimeError("Nenhum motor carregado; envie load antes de say.")
                result = worker.say(
                    req.get("text"), req.get("ref"), req.get("ref_text"), req.get("out")
                )
                respond(dict({"ok": True}, **result))
            elif cmd == "quit":
                respond({"ok": True})
                return
            else:
                respond({"ok": False, "error": "Comando desconhecido: %r" % (cmd,)})
        except Exception as err:
            log(traceback.format_exc())
            respond({"ok": False, "error": str(err) or type(err).__name__})


if __name__ == "__main__":
    main()
