const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {app, BrowserWindow, dialog} = require("electron");

// Perfil isolado: nada do perfil real do usuário é lido ou gravado.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "voz-smoke-"));
for (const name of ["appData", "userData", "documents"]) {
  const target = path.join(directory, name);
  fs.mkdirSync(target, {recursive: true});
  app.setPath(name, target);
}
delete process.env.DEPTRIAGEM_LAUNCHER_TOKEN;

const consoleErrors = [];
app.on("web-contents-created", (_event, contents) => {
  contents.on("console-message", event => {
    if (event.level === "error") consoleErrors.push(String(event.message));
  });
});

require("../build/main.js");

(async () => {
  try {
    const deadline = Date.now() + 20_000;
    let window;
    while (Date.now() < deadline) {
      window = BrowserWindow.getAllWindows()[0];
      if (window && !window.webContents.isLoading()) {
        try {
          if (await window.webContents.executeJavaScript(
            "typeof window.voz === 'object' && document.querySelector('#status')?.textContent === 'Pronto.'")) break;
        } catch { /* navegação em andamento: tenta de novo */ }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(window, "A janela não abriu.");
    assert.deepEqual(consoleErrors, [], "Erros de console: " + consoleErrors.join(" | "));
    const execute = script => window.webContents.executeJavaScript(script);
    const waitFor = async (script, attempts = 120) => {
      for (let index = 0; index < attempts; index++) {
        if (await execute(script)) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail("Timed out: " + script);
    };

    // Isolamento do renderizador e API exposta.
    assert.equal(await execute("typeof window.require"), "undefined");
    assert.equal(await execute("typeof window.voz"), "object");
    assert.equal(await execute("window.voz.invoke('canal-inexistente').then(() => false, () => true)"), true);

    // Sem token e sem launcher no perfil isolado: a tela explica o card 08.
    assert.equal(await execute("document.querySelector('#launcher-status').textContent"), "Launcher indisponível");
    assert.ok(await execute("document.querySelector('#launcher-detail').textContent.includes('card 08')"));
    assert.equal(await execute("document.querySelector('#server-start').disabled"), true);

    // Contador, estimativa e limite de 10.000 caracteres.
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = 'Olá, isto é um teste.';
      text.dispatchEvent(new Event('input')); })()`);
    assert.ok(await execute("document.querySelector('#char-count').textContent.includes('10.000')"));
    assert.ok(await execute("document.querySelector('#estimate').textContent.includes('de áudio')"));
    assert.equal(await execute("document.querySelector('#generate').disabled"), false);
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = 'a'.repeat(10001);
      text.dispatchEvent(new Event('input')); })()`);
    assert.equal(await execute("document.querySelector('#char-count').dataset.error"), "true");
    assert.equal(await execute("document.querySelector('#generate').disabled"), true);
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = '';
      text.dispatchEvent(new Event('input')); })()`);

    // Fila de .txt com BOM e CRLF, via diálogo substituído.
    const textFile = path.join(directory, "Roteiro_Teste.txt");
    fs.writeFileSync(textFile, "\uFEFFPrimeiro parágrafo.\r\n\r\nSegundo parágrafo.\r\n");
    dialog.showOpenDialog = async () => ({canceled: false, filePaths: [textFile]});
    await execute("document.querySelector('#open-texts').click()");
    await waitFor("document.querySelector('#queue').children.length === 1 && document.querySelector('#queue').textContent.includes('Roteiro_Teste.wav')");
    assert.ok(await execute("document.querySelector('#status').textContent.includes('adicionado')"));
    await execute("document.querySelector('#clear-queue').click()");
    assert.ok(await execute("document.querySelector('#queue').textContent.includes('Nenhum arquivo na fila.')"));

    // Leitura de áudio restrita ao cache e à pasta de saída.
    const outside = await execute(`window.voz.invoke('read-audio', {path: ${JSON.stringify(path.join(directory, "fora.wav"))}})`);
    assert.equal(outside.ok, false);
    assert.ok(outside.message.includes("fora das pastas permitidas"));

    // Configurações gravadas apenas no perfil isolado.
    await execute("document.querySelector('#save-config').click()");
    await waitFor("document.querySelector('#status').textContent === 'Configurações salvas.'");
    const saved = JSON.parse(fs.readFileSync(path.join(directory, "userData", "config.json"), "utf8"));
    assert.equal(saved.apiUrl, "http://127.0.0.1:8787");
    assert.equal(saved.after.mode, "stop");

    // Modo 'other' sem modelo: Gerar bloqueado com aviso.
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = 'Texto para o modo other.';
      text.dispatchEvent(new Event('input')); })()`);
    await waitFor("document.querySelector('#generate').disabled === false");
    await execute(`(() => { const radio = document.querySelector('input[name="after-mode"][value="other"]');
      radio.checked = true; radio.dispatchEvent(new Event('change')); })()`);
    assert.equal(await execute("document.querySelector('#generate').disabled"), true);
    assert.equal(await execute("document.querySelector('#after-warning').hidden"), false);
    assert.ok(await execute("document.querySelector('#after-warning').textContent.includes('Escolha o modelo para carregar no fim.')"));

    // Gerar usa e persiste a escolha atual dos rádios (mesmo antes de a geração falhar).
    await execute(`(() => { const radio = document.querySelector('input[name="after-mode"][value="same"]');
      radio.checked = true; radio.dispatchEvent(new Event('change')); })()`);
    assert.equal(await execute("document.querySelector('#generate').disabled"), false);
    await execute("document.querySelector('#generate').click()");
    await waitFor("document.querySelector('#status').dataset.error === 'true'");
    const persisted = JSON.parse(fs.readFileSync(path.join(directory, "userData", "config.json"), "utf8"));
    assert.equal(persisted.after.mode, "same");

    assert.deepEqual(consoleErrors, [], "Erros de console: " + consoleErrors.join(" | "));
    console.log("Electron", process.versions.electron, "— janela, tela, fila, limite e isolamento verificados sem erros de console.");
    app.exit(0);
  } catch (error) {
    console.error(error);
    if (consoleErrors.length) console.error("Console do renderizador:", consoleErrors.join(" | "));
    app.exit(1);
  }
})();
