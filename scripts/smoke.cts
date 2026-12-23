const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain} = require("electron");

// Perfil isolado: nada do perfil real do usuário é lido ou gravado.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "voz-smoke-"));
for (const name of ["appData", "userData", "documents"]) {
  const target = path.join(directory, name);
  fs.mkdirSync(target, {recursive: true});
  app.setPath(name, target);
}

// O assistente "Preparar motores" não abre sozinho no smoke: é aberto pelo botão.
fs.writeFileSync(path.join(directory, "userData", "config.json"), JSON.stringify({setupSeen: true}), "utf8");

// `app.getAppPath()` aponta para a pasta do script (scripts/) quando o smoke é
// chamado direto; o worker Python mora em python/voz_worker.py na raiz.
app.getAppPath = () => path.join(__dirname, "..");

// Valor em bytes usado nos avisos de memória simulados (GiB).
const GIB = 1024 ** 3;

const consoleErrors: any[] = [];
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
          // Espera o estado carregar (o texto "Pronto" já existe no HTML): sem
          // isto, o `state` ainda não chegou (a leitura de VRAM é assíncrona).
          if (await window.webContents.executeJavaScript(
            "typeof window.voz === 'object' && typeof state === 'object' && state !== null && document.querySelector('#voice-status')?.textContent === 'Pronto'")) break;
        } catch { /* navegação em andamento: tenta de novo */ }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(window, "A janela não abriu.");
    assert.deepEqual(consoleErrors, [], "Erros de console: " + consoleErrors.join(" | "));
    const execute = script => window.webContents.executeJavaScript(script);
    const send = payload => window.webContents.send("progress", payload);
    const sendResources = payload => window.webContents.send("resources", payload);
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

    // Barra do topo: selo da voz pronto; o painel do launcher não existe mais.
    assert.equal(await execute("document.querySelector('#voice-status').textContent"), "Pronto");
    assert.equal(await execute("document.querySelector('#voice-status').dataset.state"), "ready");
    assert.equal(await execute("document.querySelector('#launcher-toggle') === null"), true);
    assert.equal(await execute("document.querySelector('#launcher-panel') === null"), true);

    // Versão instalada visível no topo.
    assert.equal(await execute("document.querySelector('#app-version').textContent"), 'v' + require('../package.json').version);
    // Atualização disponível aparece no topo, fora das Configurações.
    assert.equal(await execute("document.querySelector('#update-top').hidden"), true);
    window.webContents.send('update', { status: 'available', current: '0.0.1', version: '9.9.9', tag: 'v9.9.9', url: 'https://github.com/valmorbida4-eng/Voz/releases/tag/v9.9.9' });
    await waitFor("document.querySelector('#update-top').hidden === false && document.querySelector('#update-top').textContent === 'Atualizar para 9.9.9'");
    window.webContents.send('update', { status: 'current', current: '0.0.1', url: '' });
    await waitFor("document.querySelector('#update-top').hidden === true");
    // Versão nova cujo instalador não pode ser baixado pelo app: o topo também
    // avisa (e leva à página da release), em vez de ficar calado.
    window.webContents.send('update', { status: 'asset_unavailable', current: '0.0.1', version: '9.9.9', tag: 'v9.9.9', url: 'https://github.com/valmorbida4-eng/Voz/releases/tag/v9.9.9' });
    await waitFor("document.querySelector('#update-top').hidden === false && document.querySelector('#update-top').textContent === 'Baixar versão 9.9.9'");
    assert.equal(await execute("document.querySelector('#update-badge').hidden"), false);
    assert.equal(await execute("document.querySelector('#apply-update').disabled"), true);
    assert.ok(await execute("document.querySelector('#update-status').textContent.includes('página da release')"));
    window.webContents.send('update', { status: 'current', current: '0.0.1', url: '' });
    await waitFor("document.querySelector('#update-top').hidden === true");

    // Seção 2: a linha de memória existe e é mostrada mesmo sem VRAM medida.
    assert.ok(await execute("document.querySelector('#memory-line').textContent.startsWith('Memória:')"));

    // Tela de configurações: abre por ⚙, mostra os campos e volta.
    assert.equal(await execute("document.querySelector('#settings-overlay').open"), false);
    await execute("document.querySelector('#open-settings').click()");
    await waitFor("document.querySelector('#settings-overlay').open === true");
    for (const id of ["cfg-exe", "cfg-model", "cfg-tokenizer", "cfg-python", "out-dir"]) {
      assert.equal(await execute(`document.querySelector('#${id}') !== null`), true, `campo ${id}`);
    }
    assert.equal(await execute("document.querySelector('#update-check').checked"), true);
    assert.equal(await execute("document.querySelector('#check-update') !== null && document.querySelector('#release-site') !== null"), true);
    await execute("document.querySelector('#close-settings').click()");
    await waitFor("document.querySelector('#settings-overlay').open === false");

    // Zoom: botões do topo e atalhos de teclado mudam, mostram e gravam o valor.
    const zoomIs = async percent => {
      await waitFor(`document.querySelector('#zoom-reset').textContent === '${percent}%'`);
      assert.equal(Math.round(window.webContents.getZoomFactor() * 100), percent);
      const saved = JSON.parse(fs.readFileSync(path.join(directory, "userData", "config.json"), "utf8"));
      assert.equal(Math.round(saved.zoom * 100), percent);
    };
    const press = keyCode => window.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers: ["control"] });
    await execute("document.querySelector('#zoom-in').click()");
    await zoomIs(110);
    press("-");
    await zoomIs(100);
    press("-");
    await zoomIs(90);
    press("0");
    await zoomIs(100);

    // Vídeos de ajuda: lista, vazio e erro com respostas simuladas (sem rede).
    const videoReplies: any[] = [];
    ipcMain.removeHandler("help-videos");
    ipcMain.handle("help-videos", () => videoReplies.shift());
    const demo = { id: "a", title: "Apresentação", duration: 105, version: "0.7.2", url: "https://github.com/valmorbida4-eng/Voz/releases/download/videos-ajuda-0.7.2/a.mp4", newer: false };
    videoReplies.push(
      { ok: false, message: "Sem internet." },
      { ok: true, data: [] },
      { ok: true, data: [demo, { ...demo, id: "b", version: "9.9.9", newer: true }] },
    );
    await execute("document.querySelector('#open-videos').click()");
    await waitFor("document.querySelector('#videos-dialog').open && !document.querySelector('#videos-error').hidden");
    assert.equal(await execute("document.querySelector('#videos-error-text').textContent"), "Sem internet.");
    assert.equal(await execute("document.activeElement.id"), "videos-close");
    await execute("document.querySelector('#videos-retry').click()");
    await waitFor("document.querySelector('#videos-status').textContent === 'Nenhum vídeo publicado ainda.'");
    assert.equal(await execute("document.querySelector('#videos-error').hidden"), true);
    await execute("document.querySelector('#videos-close').click()");
    await waitFor("document.querySelector('#videos-dialog').open === false");
    await waitFor("document.activeElement.id === 'open-videos'");
    await execute("document.querySelector('#open-videos').click()");
    await waitFor("document.querySelectorAll('#videos-list li').length === 2");
    assert.equal(await execute("document.querySelector('#videos-list li').textContent"), "Apresentação · v0.7.2 · 1:45");
    assert.ok(await execute("document.querySelectorAll('#videos-list li')[1].textContent.includes('Atualize o Voz')"));
    assert.equal(await execute("document.querySelector('#videos-player').hidden && document.querySelector('#videos-download').hidden"), true);
    await execute("document.querySelector('#videos-close').click()");
    await waitFor("document.querySelector('#videos-dialog').open === false");

    // Mais vozes: canais cv-* aceitos; sem arquivo configurado o índice responde ok:false com mensagem.
    for (const channel of ["cv-index", "cv-clip", "cv-add-voice", "cv-rename-voice", "cv-remove-voice"]) {
      assert.equal(
        await execute(`window.voz.invoke('${channel}', {}).then(() => true, () => false)`),
        true,
        `canal ${channel} na allowlist`,
      );
    }
    const cvIndex = await execute("window.voz.invoke('cv-index')");
    assert.equal(cvIndex.ok, true);
    // O padrão pode achar um arquivo real nesta máquina; sem ele, a resposta traz a mensagem.
    const cvHasArchive = cvIndex.data.ok === true;
    if (cvHasArchive) assert.ok(Array.isArray(cvIndex.data.speakers));
    else assert.ok(String(cvIndex.data.error).includes("Common Voice"), "erro do cv-index: " + cvIndex.data.error);
    assert.equal(await execute("document.querySelector('#cfg-cv-archive') !== null && document.querySelector('#pick-cv-archive') !== null"), true);
    assert.ok(await execute("document.querySelector('#download-cv').closest('p').textContent.includes('Brazilian Portuguese')"));
    assert.equal(await execute("document.querySelector('#voice-rename').hidden && document.querySelector('#voice-remove').hidden"), true);
    await execute("document.querySelector('#cv-open').click()");
    await waitFor("document.querySelector('#cv-browser').open === true");
    if (cvHasArchive) {
      await waitFor("document.querySelector('#cv-gender').options.length > 0");
      assert.equal(await execute("document.querySelector('#cv-gender').options[0].textContent"), "Todos");
    } else {
      await waitFor("document.querySelector('#cv-error').hidden === false");
      assert.ok(await execute("document.querySelector('#cv-error-text').textContent.includes('Common Voice')"));
      // Sem o arquivo, a tela diz onde baixar (página da Mozilla).
      assert.equal(await execute("document.querySelector('#cv-error-download').hidden"), false);
    }
    await execute("document.querySelector('#cv-close').click()");
    await waitFor("document.querySelector('#cv-browser').open === false");

    // Assistente "Preparar motores": abre pelo botão, lista os 4 motores e fecha.
    assert.equal(await execute("document.querySelector('#setup-dialog').open"), false);
    await execute("document.querySelector('#open-setup').click()");
    await waitFor("document.querySelector('#setup-dialog').open === true");
    await waitFor("document.querySelectorAll('#setup-engines input[data-engine]').length === 4");
    assert.deepEqual(
      await execute("[...document.querySelectorAll('#setup-engines input[data-engine]')].map(i => i.dataset.engine)"),
      ["chatterbox", "higgs", "qwen", "kokoro"],
    );
    await waitFor("document.querySelector('#setup-higgs-steps').children.length > 0");
    await execute("document.querySelector('#setup-close').click()");
    await waitFor("document.querySelector('#setup-dialog').open === false");

    // Contador, estimativa e limite de 10.000 caracteres.
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = 'Olá, isto é um teste.';
      text.dispatchEvent(new Event('input')); })()`);
    assert.ok(await execute("document.querySelector('#char-count').textContent.includes('10.000')"));
    const estimateText = await execute("document.querySelector('#estimate').textContent");
    assert.ok(estimateText.startsWith('Cerca de '), "estimativa: " + estimateText);
    assert.ok(estimateText.includes(' de áudio; leva de '), "estimativa: " + estimateText);
    assert.equal(estimateText.includes('·'), false, "estimativa sem '·': " + estimateText);
    assert.equal(await execute("document.querySelector('#generate').disabled"), false);
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = 'a'.repeat(10001);
      text.dispatchEvent(new Event('input')); })()`);
    assert.equal(await execute("document.querySelector('#char-count').dataset.error"), "true");
    assert.equal(await execute("document.querySelector('#generate').disabled"), true);
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = '';
      text.dispatchEvent(new Event('input')); })()`);

    // Fila de .txt com BOM e CRLF, via diálogo substituído (etiquetas removíveis).
    const textFile = path.join(directory, "Roteiro_Teste.txt");
    fs.writeFileSync(textFile, "\uFEFFPrimeiro parágrafo.\r\n\r\nSegundo parágrafo.\r\n");
    dialog.showOpenDialog = async () => ({canceled: false, filePaths: [textFile]});
    await execute("document.querySelector('#open-texts').click()");
    await waitFor("document.querySelector('#queue').children.length === 1 && document.querySelector('#queue').textContent.includes('Roteiro_Teste.wav')");
    assert.equal(await execute("document.querySelectorAll('#queue .tag button').length"), 1);
    assert.ok(await execute("document.querySelector('#notice').textContent.includes('adicionado')"));
    await execute("document.querySelector('#queue .tag button').click()");
    assert.ok(await execute("document.querySelector('#queue').textContent.includes('Nenhum arquivo na fila.')"));

    // Motores: as quatro caixas de marcar existem; ao menos uma disponível.
    assert.equal(await execute("document.querySelectorAll('#engines input[data-engine]').length"), 4);
    for (const id of ["chatterbox", "higgs", "qwen", "kokoro"]) {
      assert.equal(await execute(`document.querySelector('#engines input[data-engine="${id}"]') !== null`), true);
    }
    assert.equal(await execute("[...document.querySelectorAll('#engines input[data-engine]')].some(i => !i.disabled)"), true);
    // Desmarcar tudo bloqueia o Gerar; marcar o Higgs libera.
    await execute("document.querySelectorAll('#engines input[data-engine]').forEach(i => { i.checked = false; i.dispatchEvent(new Event('change')); })");
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = 'Motor escolhido à mão.'; text.dispatchEvent(new Event('input')); })()`);
    await waitFor("document.querySelector('#generate').disabled === true");
    await execute("document.querySelector('#engines input[data-engine=\"higgs\"]').click()");
    await waitFor("document.querySelector('#generate').disabled === false");

    // Motores em uma linha horizontal, sem fieldset; a Voz fica à direita.
    assert.equal(await execute("document.querySelector('.voz-row fieldset') === null"), true);
    assert.equal(await execute("document.querySelectorAll('.voz-row > *').length"), 2);
    assert.equal(
      await execute("document.querySelector('.voz-row #engines') !== null && document.querySelector('.voz-row #voice') !== null"),
      true,
    );
    // Razão indisponível é curta e de uma linha: nada de stderr na tela.
    assert.ok(
      await execute("[...document.querySelectorAll('#engines .engine-reason')].every(n => !n.textContent.includes('\\n') && n.textContent.length <= 60)"),
      'razão de motor longa/técnica na tela',
    );

    // Argumentos do launcher (second-instance): marca o motor, avisa por ~6 s
    // que o Voz veio do launcher e destaca brevemente a caixa marcada.
    app.emit("second-instance", {}, ["--engine=higgs"], process.cwd());
    await waitFor("document.querySelector('#notice').textContent.startsWith('Aberto pelo launcher')");
    assert.equal(await execute("document.querySelector('#notice').hidden"), false);
    assert.equal(await execute("document.querySelector('#notice').dataset.kind"), "info");
    assert.ok(await execute("document.querySelector('#notice').textContent.includes('Higgs')"));
    assert.equal(await execute("document.querySelector('#engines input[data-engine=\"higgs\"]').checked"), true);
    assert.equal(
      await execute("document.querySelector('#engines .engine-option.highlight input[data-engine=\"higgs\"]') !== null"),
      true,
      'a caixa do motor marcado deve ser destacada',
    );
    // O destaque é breve (~2 s) e some sozinho.
    await waitFor("document.querySelectorAll('#engines .engine-option.highlight').length === 0", 160);

    // Argumento inválido continua com aviso claro, sem destacar motor.
    app.emit("second-instance", {}, ["--engine=banana"], process.cwd());
    await waitFor("document.querySelector('#notice').dataset.kind === 'warning'");
    assert.ok(await execute("document.querySelector('#notice').textContent.includes('banana')"));

    // Barra de progresso: fita de trechos com um segmento por trecho da sequência.
    send({phase: "plan", engineList: ["chatterbox", "higgs"], engineChunks: [3, 2], totalChunks: 5});
    await waitFor("document.querySelectorAll('#ribbon .seg').length === 5");
    assert.equal(await execute("document.querySelectorAll('#ribbon .seg[data-engine=\"chatterbox\"]').length"), 3);
    assert.equal(await execute("document.querySelectorAll('#ribbon .seg[data-engine=\"higgs\"]').length"), 2);
    send({
      phase: "generating", file: 1, files: 1, chunk: 2, chunks: 5, elapsedSec: 70, rtf: 6.1,
      engine: "chatterbox", engineLabel: "Chatterbox", engineIndex: 1, engines: 2,
      engineList: ["chatterbox", "higgs"], engineChunks: [3, 2], totalChunks: 5,
      doneChunks: 1, currentChunk: 2,
    });
    await waitFor("document.querySelector('#voice-status').textContent.includes('Gerando')");
    assert.equal(await execute("document.querySelector('#voice-status').dataset.state"), "generating");
    assert.equal(await execute("document.querySelector('#voice-status').textContent"), "Gerando: Chatterbox, 1 de 2");
    assert.equal(await execute("document.querySelectorAll('#ribbon .seg.done').length"), 1);
    assert.equal(await execute("document.querySelectorAll('#ribbon .seg.active').length"), 1);
    assert.ok(await execute("document.querySelector('#progress-text').textContent.includes('Gerando com Chatterbox (1 de 2), trecho 2 de 5')"));
    assert.ok(await execute("document.querySelector('#progress-text').textContent.includes('1:10')"));
    assert.equal(await execute("document.querySelector('#ribbon').getAttribute('aria-valuemax')"), "5");

    // O main também emite progresso na fase de carregamento do modelo.
    send({phase: "loading", engine: "higgs", engineLabel: "Higgs", engineIndex: 2, engines: 2});
    await waitFor("document.querySelector('#voice-status').dataset.state === 'loading'");
    assert.equal(await execute("document.querySelector('#voice-status').textContent"), "Carregando Higgs…");

    // Screenshot da janela: topo com o selo ativo e a fita de trechos em uso.
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = 'Olá! Este é um texto curto para mostrar a nova tela do Voz.';
      text.dispatchEvent(new Event('input')); })()`);
    await execute("document.querySelector('#notice').hidden = true");
    // Espera a sondagem do Python assentar para a tela mostrar as razões curtas
    // reais (ex.: "Pacote não instalado no Python") em vez de "Verificando…".
    for (let index = 0; index < 320; index++) {
      if (await execute("![...document.querySelectorAll('#engines .engine-reason')].some(n => n.textContent === 'Verificando o Python…')")) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    send({
      phase: "generating", file: 1, files: 1, chunk: 3, chunks: 5, elapsedSec: 130, rtf: 6.1,
      engine: "chatterbox", engineLabel: "Chatterbox", engineIndex: 1, engines: 2,
      engineList: ["chatterbox", "higgs"], engineChunks: [3, 2], totalChunks: 5,
      doneChunks: 2, currentChunk: 3,
    });
    await waitFor("document.querySelector('#voice-status').textContent.includes('Gerando')");
    // Simula VRAM baixa: a faixa de atenção aparece na seção Voz (só aviso; o
    // Gerar continua liberado) e a linha de memória mostra o valor simulado.
    sendResources({
      ram: { free: 16 * GIB, total: 32 * GIB },
      vram: { free: 0.6 * GIB, total: 8 * GIB },
      engines: ["higgs"],
      check: {
        level: "insuficiente",
        mensagens: ["A GPU tem 0,6 GB livres e o Higgs precisa de cerca de 3,5 GB. Feche o que usa a GPU ou desmarque o Higgs."],
      },
    });
    await waitFor("document.querySelector('#resource-band').hidden === false");
    const bandText = await execute("document.querySelector('#resource-band-text').textContent");
    assert.ok(bandText.includes("Higgs") && bandText.includes("0,6 GB"), "faixa de atenção: " + bandText);
    assert.ok(await execute("document.querySelector('#memory-line').textContent.includes('VRAM livre 0,6 GB')"));
    assert.equal(await execute("document.querySelector('#generate').disabled"), false, "a faixa é aviso; Gerar segue liberado");
    // O screenshot mostra o caso comum (memória suficiente): a faixa some e
    // fica só a linha discreta. A faixa em si já foi conferida acima.
    sendResources({
      ram: { free: 16 * GIB, total: 32 * GIB },
      vram: { free: 8 * GIB, total: 8 * GIB },
      engines: ["higgs"],
      check: { level: "ok", mensagens: [] },
    });
    await waitFor("document.querySelector('#resource-band').hidden === true");
    await execute("window.scrollTo(0, 0)");
    await new Promise(resolve => setTimeout(resolve, 250));
    // Caso comum: a tela cabe em 960x1000 sem rolagem.
    assert.equal(
      // A tela do runner do CI pode ser menor que 1000 px e limitar a janela;
      // o critério é o conteúdo caber em 1000 px de altura.
      await execute("Math.ceil(document.documentElement.scrollHeight) <= Math.max(window.innerHeight, 1000)"),
      true,
      "a tela comum precisa caber em 960x1000 sem rolagem: " + await execute("JSON.stringify({sh: document.documentElement.scrollHeight, ih: innerHeight, blocos: [...document.querySelectorAll('#panel-falar > *, .tabs, .topbar')].map(e => (e.id || e.className) + ':' + Math.round(e.getBoundingClientRect().height))})"),
    );
    const image = await window.webContents.capturePage();
    fs.writeFileSync(path.join(__dirname, "..", "docs", "tela-0.2.0.png"), image.toPNG());

    // Tema no topo (Setor E): botão de ícone redondo no canto direito que abre o
    // menu "Tema" com Claro / Escuro / Automático (sistema); o item em uso fica
    // destacado e a escolha vai para o localStorage na chave 'tema' (padrão sistema).
    assert.equal(await execute("document.querySelector('#theme-toggle').getAttribute('aria-label')"), "Tema");
    assert.equal(await execute("document.querySelector('#theme-toggle').getAttribute('title')"), "Tema");
    assert.equal(await execute("document.querySelector('#theme-toggle svg') !== null"), true);
    assert.equal(await execute("document.querySelector('#theme-panel').hidden"), true);
    assert.equal(await execute("document.documentElement.dataset.theme === undefined"), true);
    assert.equal(await execute("localStorage.getItem('tema') === null"), true);

    // Abre o menu: cabeçalho "Tema" e os três itens, cada um com ícone.
    await execute("document.querySelector('#theme-toggle').click()");
    await waitFor("document.querySelector('#theme-panel').hidden === false");
    assert.equal(await execute("document.querySelector('#theme-panel .theme-panel-title').textContent"), "Tema");
    assert.deepEqual(
      await execute("[...document.querySelectorAll('#theme-panel .theme-item')].map(i => i.dataset.theme)"),
      ["claro", "escuro", "sistema"],
    );
    assert.deepEqual(
      await execute("[...document.querySelectorAll('#theme-panel .theme-item-label')].map(n => n.textContent)"),
      ["Claro", "Escuro", "Automático (sistema)"],
    );
    assert.equal(await execute("document.querySelectorAll('#theme-panel .theme-item svg').length"), 3);
    assert.equal(await execute("document.querySelector('#theme-panel .theme-item.active').dataset.theme"), "sistema");

    // Escolhe Escuro: aplica na hora, fecha o menu e salva em 'tema'.
    await execute("document.querySelector('#theme-panel .theme-item[data-theme=escuro]').click()");
    assert.equal(await execute("document.querySelector('#theme-panel').hidden"), true);
    assert.equal(await execute("document.documentElement.dataset.theme"), "dark");
    assert.equal(await execute("localStorage.getItem('tema')"), "escuro");

    // Escolhe Claro (reabrindo o menu) e confere o destaque do item ativo.
    await execute("document.querySelector('#theme-toggle').click()");
    await waitFor("document.querySelector('#theme-panel').hidden === false");
    assert.equal(await execute("document.querySelector('#theme-panel .theme-item.active').dataset.theme"), "escuro");
    await execute("document.querySelector('#theme-panel .theme-item[data-theme=claro]').click()");
    assert.equal(await execute("document.documentElement.dataset.theme"), "light");
    assert.equal(await execute("localStorage.getItem('tema')"), "claro");
    // Screenshot no tema claro, com a mesma cena do escuro.
    await new Promise(resolve => setTimeout(resolve, 200));
    const lightImage = await window.webContents.capturePage();
    fs.writeFileSync(path.join(__dirname, "..", "docs", "tela-0.2.0-claro.png"), lightImage.toPNG());

    // Volta para Automático (sistema): sem data-theme, seguindo o prefers-color-scheme.
    await execute("document.querySelector('#theme-toggle').click()");
    await waitFor("document.querySelector('#theme-panel').hidden === false");
    await execute("document.querySelector('#theme-panel .theme-item[data-theme=sistema]').click()");
    assert.equal(await execute("document.documentElement.dataset.theme === undefined"), true);
    assert.equal(await execute("localStorage.getItem('tema')"), "sistema");
    assert.equal(await execute("document.querySelector('#theme-panel .theme-item.active').dataset.theme"), "sistema");

    // Leitura de áudio restrita ao cache e à pasta de saída.
    const outside = await execute(`window.voz.invoke('read-audio', {path: ${JSON.stringify(path.join(directory, "fora.wav"))}})`);
    assert.equal(outside.ok, false);
    assert.ok(outside.message.includes("fora das pastas permitidas"));

    // Mostrar na pasta também recusa caminho fora das pastas permitidas.
    const reveal = await execute(`window.voz.invoke('show-item', {path: ${JSON.stringify(path.join(directory, "fora.wav"))}})`);
    assert.equal(reveal.ok, false);
    assert.ok(reveal.message.includes("fora das pastas permitidas"));

    // Configurações gravadas apenas no perfil isolado; nada de campos antigos
    // do launcher (a integração de controle foi removida).
    await execute("document.querySelector('#save-config').click()");
    await waitFor("document.querySelector('#notice').textContent === 'Configurações salvas.'");
    const configFile = path.join(directory, "userData", "config.json");
    const saved = JSON.parse(fs.readFileSync(configFile, "utf8"));
    assert.equal(
      saved.apiUrl === undefined && saved.token === undefined && saved.launcherExe === undefined && saved.tokenFile === undefined,
      true,
      "não pode gravar campos do launcher",
    );
    assert.equal(saved.after === undefined && saved.stopRoles === undefined, true);

    // Gerar: o clique fica "ocupado" na hora (Gerar desabilita com "Gerando…",
    // Cancelar habilita) e grava os motores marcados antes de a geração começar.
    // Cancelamos em seguida para não gerar de verdade neste teste.
    await execute(`(() => { const text = document.querySelector('#text');
      text.value = 'Texto para gerar.';
      text.dispatchEvent(new Event('input')); })()`);
    await waitFor("document.querySelector('#generate').disabled === false");
    const busy = await execute(`(() => { document.querySelector('#generate').click();
      return { generateDisabled: document.querySelector('#generate').disabled,
        generateText: document.querySelector('#generate').textContent,
        cancelDisabled: document.querySelector('#cancel').disabled }; })()`);
    assert.deepEqual(busy, { generateDisabled: true, generateText: 'Gerando…', cancelDisabled: false });
    let persisted = null;
    for (let index = 0; index < 120 && !persisted; index++) {
      try {
        const data = JSON.parse(fs.readFileSync(configFile, "utf8"));
        if (Array.isArray(data.engines) && data.engines.includes("higgs")) persisted = data;
      } catch { /* arquivo ainda não gravado */ }
      if (!persisted) await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(persisted, "os motores marcados devem ser gravados ao gerar");
    await execute("document.querySelector('#cancel').click()");
    await waitFor("document.querySelector('#notice').dataset.kind === 'error'");

    // Motor indisponível: só a razão curta na tela; o stderr vai em "Ver detalhes".
    const stack = "STACKTRACE_NAO_DEVE_APARECER";
    window.webContents.send("engines", [{
      id: "kokoro", label: "Kokoro", resource: "cpu", ownVoice: true, available: false,
      reason: "Pacote não instalado no Python",
      detail: "Worker Python terminou inesperadamente (código 2).\n" + stack,
    }]);
    await waitFor("document.querySelector('#engines .engine-reason')?.textContent === 'Pacote não instalado no Python'");
    assert.equal(await execute(`document.body.innerText.includes(${JSON.stringify(stack)})`), false, "stderr não pode aparecer na tela");
    assert.equal(await execute("document.querySelector('#engines details.engine-details summary')?.textContent"), "Ver detalhes");
    assert.ok(await execute(`document.querySelector('#engines details.engine-details pre')?.textContent.includes(${JSON.stringify(stack)})`));

    // Seção 3: a caixa "Gerar de novo, sem reaproveitar" existe, começa
    // desmarcada e não vai para o config.json.
    assert.equal(await execute("document.querySelector('#regen') !== null"), true);
    assert.equal(await execute("document.querySelector('#regen').checked"), false);
    const savedNow = JSON.parse(fs.readFileSync(path.join(directory, "userData", "config.json"), "utf8"));
    assert.equal(savedNow.regen === undefined, true, "a caixa de regerar não pode ser salva");

    // Resultados: o reaproveitamento do cache aparece no texto da linha — tudo
    // do cache mostra "Reaproveitado de uma geração anterior" e RTF "—"; o
    // parcial mostra "N de T trechos reaproveitados".
    await execute(`(() => {
      results = [
        { name: 'reuso', out: 'C:/cache/reuso.wav', ok: true, audioSec: 2, elapsedSec: 2, cachedChunks: 3, totalChunks: 3 },
        { name: 'parcial', out: 'C:/cache/parcial.wav', ok: true, audioSec: 2, elapsedSec: 4, cachedChunks: 1, totalChunks: 3 },
      ];
      renderResults();
      return true;
    })()`);
    const metas = await execute("[...document.querySelectorAll('#results .result .result-meta')].map(n => n.textContent)");
    assert.equal(metas.length, 2);
    assert.ok(metas[0].includes('Reaproveitado de uma geração anterior'), metas[0]);
    assert.ok(metas[0].includes('RTF —'), metas[0]);
    assert.ok(metas[1].includes('1 de 3 trechos reaproveitados'), metas[1]);

    // --- Aba Transcrever ----------------------------------------------------
    // As duas abas existem com role=tab/tabpanel; a aba Falar começa selecionada
    // e o painel Transcrever escondido. A aba Falar mantém todos os ids de antes.
    assert.equal(await execute("document.querySelector('#tab-falar').getAttribute('role')"), "tab");
    assert.equal(await execute("document.querySelector('#tab-transcrever').getAttribute('role')"), "tab");
    assert.equal(await execute("document.querySelector('#panel-falar').getAttribute('role')"), "tabpanel");
    assert.equal(await execute("document.querySelector('#panel-transcrever').getAttribute('role')"), "tabpanel");
    assert.equal(await execute("document.querySelector('#tab-falar').getAttribute('aria-selected')"), "true");
    assert.equal(await execute("document.querySelector('#tab-transcrever').getAttribute('aria-selected')"), "false");
    assert.equal(await execute("document.querySelector('#panel-falar').hidden"), false);
    assert.equal(await execute("document.querySelector('#panel-transcrever').hidden"), true);
    for (const id of ["text", "voice", "engines", "generate", "cancel", "results", "queue", "out-dir"]) {
      assert.equal(await execute(`document.querySelector('#${id}') !== null`), true, `aba Falar perdeu #${id}`);
    }

    // Troca de aba por clique e por setas ←/→ (tablist com foco móvel).
    await execute("document.querySelector('#tab-transcrever').click()");
    await waitFor("document.querySelector('#panel-transcrever').hidden === false");
    assert.equal(await execute("document.querySelector('#tab-transcrever').getAttribute('aria-selected')"), "true");
    assert.equal(await execute("document.querySelector('#panel-falar').hidden"), true);
    await execute("document.querySelector('#tab-transcrever').dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true}))");
    await waitFor("document.querySelector('#panel-falar').hidden === false");
    assert.equal(await execute("document.querySelector('#tab-falar').getAttribute('aria-selected')"), "true");
    await execute("document.querySelector('#tab-falar').dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}))");
    await waitFor("document.querySelector('#panel-transcrever').hidden === false");
    assert.equal(await execute("document.activeElement.id"), "tab-transcrever");

    // Fila: sem áudios o Transcrever fica desabilitado com a razão.
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), true);
    assert.ok(await execute("document.querySelector('#transcribe-note').textContent.includes('Escolha')"));

    // O diagnóstico de memória (faixa compartilhada) aparece na aba Transcrever,
    // sem depender dos controles da aba Falar (issue 2). A visibilidade é
    // aferida de fato (getClientRects), não só o atributo `hidden`: uma faixa
    // dentro do painel Falar oculto teria `hidden === false` mesmo invisível.
    const bandVisivel = "(() => { const b = document.querySelector('#resource-band'); return !!b && b.getClientRects().length > 0; })()";
    const bandOculta = "(() => { const b = document.querySelector('#resource-band'); return !b || b.getClientRects().length === 0; })()";
    sendResources({
      ram: { free: 16 * GIB, total: 32 * GIB },
      vram: { free: 1 * GIB, total: 8 * GIB },
      engines: [],
      check: {
        level: "insuficiente",
        mensagens: ["A GPU tem 1 GB livres e o Whisper precisa de cerca de 2 GB. Feche o que usa a GPU."],
      },
    });
    await waitFor(bandVisivel);
    assert.ok(await execute("document.querySelector('#resource-band-text').textContent.includes('Whisper')"));
    // A faixa é compartilhada: continua efetivamente visível ao voltar para a aba Falar.
    await execute("document.querySelector('#tab-falar').click()");
    await waitFor("document.querySelector('#panel-falar').hidden === false");
    assert.equal(await execute(bandVisivel), true, "a faixa precisa estar visível de fato na aba Falar");
    sendResources({
      ram: { free: 16 * GIB, total: 32 * GIB },
      vram: { free: 8 * GIB, total: 8 * GIB },
      engines: [],
      check: { level: "ok", mensagens: [] },
    });
    await waitFor(bandOculta);
    await execute("document.querySelector('#tab-transcrever').click()");
    await waitFor("document.querySelector('#panel-transcrever').hidden === false");

    // Abrir arquivos adiciona à fila; cada item tem × removível.
    const audioA = path.join(directory, "reuniao.m4a");
    const audioB = path.join(directory, "saida-voz.wav");
    fs.writeFileSync(audioA, Buffer.alloc(0));
    fs.writeFileSync(audioB, Buffer.alloc(0));
    let audioPick = [audioA, audioB];
    dialog.showOpenDialog = async () => ({canceled: false, filePaths: audioPick});
    await execute("document.querySelector('#open-audio').click()");
    await waitFor("document.querySelectorAll('#audio-queue .tag').length === 2");
    assert.ok(await execute("document.querySelector('#audio-queue').textContent.includes('reuniao.m4a')"));
    assert.ok(await execute("document.querySelector('#audio-queue').textContent.includes('saida-voz.wav')"));
    assert.equal(await execute("document.querySelectorAll('#audio-queue .tag button').length"), 2);
    // Caminhos preenchidos, mas inexistentes (state.whisper), mantêm o
    // Transcrever desabilitado com a razão visível — mesmo com áudio na fila;
    // quando o motor está disponível, libera (issue 1).
    await execute("state.whisper = { available: false, reason: 'whisper-cli não encontrado no caminho configurado.' }; updateTranscribeButtons(); true");
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), true);
    assert.ok(await execute("document.querySelector('#transcribe-note').textContent.includes('não encontrado')"));
    await execute("state.whisper = { available: true, reason: null }; updateTranscribeButtons(); true");
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), false);
    await execute("document.querySelector('#audio-queue .tag button').click()");
    await waitFor("document.querySelectorAll('#audio-queue .tag').length === 1");
    assert.ok(await execute("document.querySelector('#audio-queue').textContent.includes('saida-voz.wav')"));
    audioPick = [audioA];
    await execute("document.querySelector('#open-audio').click()");
    await waitFor("document.querySelectorAll('#audio-queue .tag').length === 2");

    // Progresso simulado: "arquivo 1 de 2 · 43% · 0:52".
    window.webContents.send("transcribe-progress", {fileIndex: 1, files: 2, percent: 43, elapsedSec: 52, name: "reuniao.m4a"});
    await waitFor("document.querySelector('#transcribe-progress').textContent.includes('arquivo 1 de 2')");
    assert.ok(await execute("document.querySelector('#transcribe-progress').textContent.includes('arquivo 1 de 2 · 43%')"));
    assert.ok(await execute("document.querySelector('#transcribe-progress').textContent.includes('0:52')"));

    // Resultado na tela: o texto transcrito com Copiar e Abrir pasta.
    await execute(`(() => {
      transcripts = [
        { file: ${JSON.stringify(audioB)}, txt: ${JSON.stringify(audioB)}, text: 'Olá, este é o texto transcrito.', elapsedSec: 3 },
        { file: ${JSON.stringify(audioA)}, txt: ${JSON.stringify(audioA)}, empty: true, elapsedSec: 1 },
      ];
      renderTranscripts();
      return true;
    })()`);
    assert.ok(await execute("document.querySelector('#transcripts .transcript-text').textContent.includes('Olá, este é o texto transcrito.')"));
    assert.ok(await execute("[...document.querySelectorAll('#transcripts .transcript-text')].some(n => n.textContent === 'Sem fala detectada')"));
    assert.deepEqual(
      await execute("[...document.querySelectorAll('#transcripts .result-actions button')].map(b => b.textContent)"),
      ["Copiar", "Abrir pasta", "Copiar", "Abrir pasta"],
    );

    // Configurar o Whisper pela tela reavalia a disponibilidade no processo
    // principal e recalcula os botões: com áudio na fila, escolher o executável
    // e o modelo (arquivos de teste) e salvar libera o Transcrever; apagar o
    // modelo e salvar de novo volta a bloquear com a razão (issue 1).
    const fakeWhisper = path.join(directory, "whisper-cli.exe");
    const fakeModel = path.join(directory, "ggml-teste.bin");
    fs.writeFileSync(fakeWhisper, Buffer.alloc(0));
    fs.writeFileSync(fakeModel, Buffer.alloc(0));
    await execute("document.querySelector('#open-settings').click()");
    await waitFor("document.querySelector('#settings-overlay').open === true");
    dialog.showOpenDialog = async () => ({canceled: false, filePaths: [fakeWhisper]});
    await execute("document.querySelector('#pick-whisper-exe').click()");
    await waitFor(`document.querySelector('#cfg-whisper-exe').value === ${JSON.stringify(fakeWhisper)}`);
    dialog.showOpenDialog = async () => ({canceled: false, filePaths: [fakeModel]});
    await execute("document.querySelector('#pick-whisper-model').click()");
    await waitFor(`document.querySelector('#cfg-whisper-model').value === ${JSON.stringify(fakeModel)}`);
    await execute("document.querySelector('#save-config').click()");
    await waitFor(`state.config.whisperModel === ${JSON.stringify(fakeModel)} && state.whisper.available === true`);
    assert.equal(await execute("state.config.whisperExe"), fakeWhisper, "salvar precisa sincronizar state.config");
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), false, "salvar precisa recalcular os botões");

    // Caminho preenchido, mas inexistente: some o modelo e salvar de novo.
    fs.rmSync(fakeModel);
    await execute("document.querySelector('#save-config').click()");
    await waitFor("state.whisper.available === false");
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), true);
    assert.ok(await execute("document.querySelector('#transcribe-note').textContent.includes('Modelo do Whisper não encontrado')"));
    // Recria o modelo e salva; o atalho adiante exige o motor disponível.
    fs.writeFileSync(fakeModel, Buffer.alloc(0));
    await execute("document.querySelector('#save-config').click()");
    await waitFor("state.whisper.available === true");
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), false);
    await execute("document.querySelector('#close-settings').click()");
    await waitFor("document.querySelector('#settings-overlay').open === false");

    // Atalho "Transcrever este áudio": transcreve só aquele WAV e não mexe na
    // fila. O `invoke` é espionado só para não executar o whisper-cli de verdade.
    await waitFor("busy === false");
    await execute("document.querySelector('#tab-falar').click()");
    await waitFor("document.querySelector('#panel-falar').hidden === false");
    await execute(`(() => {
      results = [{ name: 'gerado', out: ${JSON.stringify(audioB)}, ok: true, audioSec: 2, elapsedSec: 2 }];
      renderResults();
      return true;
    })()`);
    await execute(`(() => {
      const original = invoke;
      window.__transcribeCalls = [];
      invoke = async function (channel, input) {
        if (channel === 'transcribe') {
          window.__transcribeCalls.push(input && input.files);
          return (input.files || []).map(function (f) {
            return { file: f, txt: f, text: 'Texto do atalho.', elapsedSec: 1 };
          });
        }
        return original(channel, input);
      };
      return true;
    })()`);
    await execute("document.querySelector('#results .result-actions button:last-child').click()");
    await waitFor("document.querySelector('#panel-transcrever').hidden === false");
    await waitFor("document.querySelectorAll('#transcripts .result').length === 1");
    assert.deepEqual(await execute("window.__transcribeCalls"), [[audioB]]);
    assert.equal(await execute("audioQueue.length"), 2, "o atalho não pode mexer na fila");
    assert.ok(await execute("document.querySelector('#transcripts').textContent.includes('Texto do atalho')"));

    // Resultado de erro longo: a meta quebra em vez de esticar a linha (issue 2).
    await execute(`(() => {
      transcripts = [{
        file: ${JSON.stringify(audioA)},
        error: 'whisper-cli falhou (código 3): ' + 'não foi possível ler o modelo; verifique o caminho configurado. '.repeat(6),
        elapsedSec: 12,
      }];
      renderTranscripts();
      return true;
    })()`);
    assert.equal(await execute("document.querySelector('#transcripts .result-meta').dataset.error"), "true");

    // Sem rolagem horizontal com a janela estreita (600 px).
    window.setMinimumSize(360, 480);
    window.setSize(600, 900);
    await waitFor("window.innerWidth <= 600");
    await execute("document.querySelector('#tab-transcrever').click()");
    await waitFor("document.querySelector('#panel-transcrever').hidden === false");
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(
      await execute("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"),
      true,
      "rolagem horizontal na aba Transcrever em 600 px",
    );
    // A meta de erro fica dentro do próprio resultado, sem estourar a largura.
    assert.equal(
      await execute("(() => { const m = document.querySelector('#transcripts .result-meta'); return m.scrollWidth <= m.clientWidth + 1; })()"),
      true,
      "a meta de erro não pode estourar a largura do resultado",
    );

    // Temas claro e escuro na aba Transcrever.
    await execute("definirTema('claro')");
    const corClaro = await execute("getComputedStyle(document.body).backgroundColor");
    await execute("definirTema('escuro')");
    const corEscuro = await execute("getComputedStyle(document.body).backgroundColor");
    assert.notEqual(corClaro, corEscuro, "temas claro e escuro precisam diferir");
    await execute("definirTema('sistema')");

    // --- Ditado -------------------------------------------------------------
    // Microfone simulado: Gravar vira Parar com relógio; ao parar, o WAV 16 kHz
    // vai por `dictate-transcribe` e o texto aparece no bloco Ditado.
    // Mantém o Voz em foco: com a janela em foco, o ditado não cola em outro app.
    window.focus();
    for (let index = 0; index < 40 && !window.isFocused(); index++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await execute(`(() => {
      window.__dictateCalls = [];
      dictateGetUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
      dictateNewRecorder = () => ({
        stop: async () => ({ samples: new Float32Array(16000), sampleRate: 16000 }),
        cancel() {},
      });
      const original = invoke;
      invoke = async function (channel, input) {
        if (channel === 'dictate-check') return window.__dictateMissing ?? null;
        if (channel === 'dictate-transcribe') {
          const view = new DataView(input.wav.buffer, input.wav.byteOffset, input.wav.byteLength);
          window.__dictateCalls.push({
            length: input.wav.length,
            channels: view.getUint16(22, true),
            sampleRate: view.getUint32(24, true),
            bits: view.getUint16(34, true),
          });
          return { text: 'texto ditado no Voz', elapsedSec: 1.2 };
        }
        return original(channel, input);
      };
      return true;
    })()`);

    // O canal real da checagem passa pelo preload (sem dublê).
    assert.equal(await execute("window.voz.invoke('dictate-check', {}).then(() => 'ok', (e) => e.message)"), 'ok');
    // Falta o whisper-server ou o modelo: não grava, abre as Configurações e diz qual arquivo.
    for (const [item, file, label] of [['server', 'C:/falta/whisper-server.exe', 'whisper-server'], ['model', 'C:/falta/ggml.bin', 'Modelo do Whisper']]) {
      await execute(`window.__dictateMissing = ${JSON.stringify({item, path: file, message: (item === 'server' ? 'whisper-server não encontrado: ' : 'Modelo do Whisper não encontrado: ') + file})}; true`);
      await execute("document.querySelector('#dictate-toggle').click()");
      await waitFor("document.querySelector('#settings-overlay').open === true && document.querySelector('#whisper-missing').hidden === false");
      assert.match(await execute("document.querySelector('#whisper-missing').textContent"), new RegExp(label));
      assert.equal(await execute("document.querySelector('#dictate-toggle').textContent"), "● Gravar", "não pode começar a gravar");
      await execute("document.querySelector('#close-settings').click()");
      await waitFor("document.querySelector('#settings-overlay').open === false");
    }
    await execute("window.__dictateMissing = null; true");

    assert.equal(await execute("document.querySelector('#dictate-toggle').textContent"), "● Gravar");
    assert.equal(await execute("document.querySelector('#dictate-toggle').getAttribute('aria-pressed')"), "false");
    assert.equal(await execute("document.querySelector('#dictate-copy').disabled"), true);
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-toggle').textContent.includes('Parar')");
    assert.equal(await execute("document.querySelector('#dictate-toggle').getAttribute('aria-pressed')"), "true");
    assert.ok(await execute("/^\\d+:\\d\\d$/.test(document.querySelector('#dictate-timer').textContent)"), "o relógio do ditado precisa mostrar o tempo");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-text').value === 'texto ditado no Voz'");
    assert.equal(await execute("document.querySelector('#dictate-toggle').textContent"), "● Gravar");
    assert.equal(await execute("window.__dictateCalls.length"), 1, "parar precisa transcrever o ditado");
    assert.deepEqual(
      await execute("window.__dictateCalls[0]"),
      { length: 44 + 16000 * 2, channels: 1, sampleRate: 16000, bits: 16 },
      "o WAV enviado precisa ser 16 kHz, mono e 16 bits",
    );

    // Copiar usa a área de transferência REAL: a escrita precisa passar pelo
    // handler de permissão (clipboard-read/clipboard-sanitized-write) do main.
    window.focus();
    await clipboard.writeText("");
    await execute("document.querySelector('#dictate-copy').click()");
    await waitFor("document.querySelector('#dictate-copy').textContent === 'Copiado'");
    assert.equal(await clipboard.readText(), 'texto ditado no Voz', "a área de transferência precisa receber o texto ditado");

    // Enviar para Falar: preenche a caixa da aba Falar e troca de aba.
    await execute("document.querySelector('#dictate-to-speak').click()");
    await waitFor("document.querySelector('#panel-falar').hidden === false");
    assert.equal(await execute("document.querySelector('#text').value"), 'texto ditado no Voz');
    await execute("document.querySelector('#tab-transcrever').click()");
    await waitFor("document.querySelector('#panel-transcrever').hidden === false");

    // Texto vazio: "Não ouvi nada".
    await execute(`(() => {
      dictateNewRecorder = () => ({
        stop: async () => ({ samples: new Float32Array(0), sampleRate: 16000 }),
        cancel() {},
      });
      const original = invoke;
      invoke = async function (channel, input) {
        if (channel === 'dictate-transcribe') return { text: '', elapsedSec: 0.4 };
        return original(channel, input);
      };
      return true;
    })()`);
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-toggle').textContent.includes('Parar')");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#notice').textContent === 'Não ouvi nada'");

    // Limite de 5 min: com o relógio injetado, o ditado para sozinho e transcreve.
    await execute(`(() => {
      window.__clock = 1000000;
      dictateNow = () => window.__clock;
      dictateNewRecorder = () => ({
        stop: async () => ({ samples: new Float32Array(16000), sampleRate: 16000 }),
        cancel() {},
      });
      const original = invoke;
      invoke = async function (channel, input) {
        if (channel === 'dictate-transcribe') return { text: 'limite atingido', elapsedSec: 1 };
        return original(channel, input);
      };
      return true;
    })()`);
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-toggle').textContent.includes('Parar')");
    await execute("window.__clock = 1000000 + 5 * 60 * 1000 + 1");
    await waitFor("document.querySelector('#dictate-text').value === 'limite atingido'", 240);
    await waitFor("document.querySelector('#dictate-toggle').textContent === '● Gravar'", 240);

    // Permissão atrasada: uma segunda pressão enquanto o microfone não chega
    // cancela; o stream atrasado é descartado, sem gravação órfã nem transcrição,
    // e o gerar fica reservado no intervalo.
    window.webContents.send("engines", [{
      id: "higgs", label: "Higgs", resource: "gpu", ownVoice: false, available: true,
      reason: null, detail: null,
    }]);
    await waitFor("document.querySelector('#engines input[data-engine=\"higgs\"]:not([disabled])') !== null");
    await execute(`(() => {
      window.__micResolvers = [];
      window.__micStops = 0;
      window.__dictateCallsBefore = window.__dictateCalls.length;
      const t = document.querySelector('#text');
      t.value = 'bloqueio no intervalo do microfone';
      t.dispatchEvent(new Event('input'));
      const higgs = document.querySelector('#engines input[data-engine="higgs"]');
      if (higgs && !higgs.checked) higgs.click();
      dictateGetUserMedia = () => new Promise((resolve) => { window.__micResolvers.push(resolve); });
      return true;
    })()`);
    await waitFor("document.querySelector('#generate').disabled === false");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("dictateStarting === true");
    assert.equal(await execute("document.querySelector('#generate').disabled"), true, "gerar precisa ficar bloqueado enquanto o microfone não chega");
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), true, "transcrever precisa ficar bloqueado enquanto o microfone não chega");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("dictateStarting === false");
    assert.equal(await execute("document.querySelector('#generate').disabled"), false, "cancelar o ditado precisa liberar o gerar");
    // O microfone atrasado chega depois do cancelamento: precisa ser liberado.
    await execute("window.__micResolvers[0]({ getTracks: () => [{ stop: () => { window.__micStops += 1; } }] })");
    await waitFor("window.__micStops === 1");
    assert.equal(await execute("dictating"), false, "o ditado cancelado não pode deixar gravação ativa");
    assert.equal(await execute("window.__dictateCalls.length"), await execute("window.__dictateCallsBefore"), "o ditado cancelado não pode transcrever");

    // Permissão atrasada, um único toque: ao chegar o microfone, grava normalmente.
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("dictateStarting === true");
    await execute("window.__micResolvers[1]({ getTracks: () => [{ stop() {} }] })");
    await waitFor("document.querySelector('#dictate-toggle').textContent.includes('Parar')");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-toggle').textContent === '● Gravar'");

    // Parada e IPC pendentes: gerar/transcrever seguem bloqueados e o botão
    // indica "Transcrevendo…" até o `finally` liberar.
    await execute(`(() => {
      window.__stopResolvers = [];
      window.__ipcResolvers = [];
      dictateGetUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
      dictateNewRecorder = () => ({
        stop: () => new Promise((resolve) => { window.__stopResolvers.push(resolve); }),
        cancel() {},
      });
      const original = invoke;
      invoke = async function (channel, input) {
        if (channel === 'dictate-check') return window.__dictateMissing ?? null;
        if (channel === 'dictate-transcribe') {
          return new Promise((resolve) => { window.__ipcResolvers.push(() => resolve({ text: 'com parada pendente', elapsedSec: 2 })); });
        }
        return original(channel, input);
      };
      return true;
    })()`);
    await waitFor("document.querySelector('#generate').disabled === false && document.querySelector('#transcribe').disabled === false");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-toggle').textContent.includes('Parar')");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("dictateStopping === true");
    assert.equal(await execute("document.querySelector('#dictate-toggle').textContent"), "Transcrevendo…", "parar precisa indicar a transcrição em andamento");
    assert.equal(await execute("document.querySelector('#generate').disabled"), true, "gerar precisa seguir bloqueado durante a parada");
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), true, "transcrever precisa seguir bloqueado durante a parada");
    // Libera o gravador: o WAV segue para o IPC, que fica pendente.
    await execute("window.__stopResolvers[0]({ samples: new Float32Array(16000), sampleRate: 16000 })");
    await waitFor("window.__ipcResolvers.length === 1");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(await execute("document.querySelector('#generate').disabled"), true, "gerar precisa seguir bloqueado com o IPC pendente");
    assert.equal(await execute("document.querySelector('#transcribe').disabled"), true, "transcrever precisa seguir bloqueado com o IPC pendente");
    assert.equal(await execute("document.querySelector('#dictate-toggle').textContent"), "Transcrevendo…");
    // Libera o IPC: o ditado conclui e libera o bloqueio.
    await execute("window.__ipcResolvers[0]()");
    await waitFor("document.querySelector('#dictate-text').value === 'com parada pendente'");
    await waitFor("document.querySelector('#dictate-toggle').textContent === '● Gravar'");
    assert.equal(await execute("document.querySelector('#generate').disabled"), false, "concluir o ditado precisa liberar o gerar");

    // --- Atalho global, janelinha e colar (Task 3) --------------------------
    // O atalho configurado (padrão Ctrl+Alt+Espaço) veio para o estado e o
    // registro do principal bate com o que o Electron reporta.
    assert.equal(await execute("state.dictate.shortcut"), "Control+Alt+Space");
    assert.equal(await execute("state.dictate.paste"), true);
    assert.equal(
      await execute("state.dictate.registered"),
      globalShortcut.isRegistered("Control+Alt+Space"),
      "o estado precisa refletir o registro real do atalho",
    );

    // Configurações › Transcrição: campo do atalho (padrão) e opção de colar.
    await execute("document.querySelector('#open-settings').click()");
    await waitFor("document.querySelector('#settings-overlay').open === true");
    assert.equal(await execute("document.querySelector('#dictate-shortcut').value"), "Control+Alt+Space");
    assert.equal(await execute("document.querySelector('#dictate-paste').checked"), true);

    // Atalho em uso por outro programa: aviso nas Configurações (evento do main).
    window.webContents.send("dictate-shortcut", {
      accelerator: "Control+Alt+Space",
      registered: false,
      warning: "O atalho Ctrl+Alt+Espaço está em uso por outro programa. Use o botão Gravar.",
    });
    await waitFor("document.querySelector('#dictate-shortcut-note').hidden === false");
    assert.ok(await execute("document.querySelector('#dictate-shortcut-note').textContent.includes('em uso')"));
    // Registrado de novo: o aviso some.
    window.webContents.send("dictate-shortcut", { accelerator: "Control+Alt+Space", registered: true, warning: null });
    await waitFor("document.querySelector('#dictate-shortcut-note').hidden === true");
    assert.equal(await execute("document.querySelector('#dictate-shortcut-note').textContent"), "");

    // Salvar grava o atalho e a opção de colar no config.json.
    await execute("document.querySelector('#save-config').click()");
    await waitFor("document.querySelector('#notice').textContent === 'Configurações salvas.'");
    await execute("document.querySelector('#close-settings').click()");
    await waitFor("document.querySelector('#settings-overlay').open === false");
    const dictateConfig = JSON.parse(fs.readFileSync(path.join(directory, "userData", "config.json"), "utf8"));
    assert.equal(dictateConfig.dictateShortcut, "Control+Alt+Space", "o atalho precisa ser gravado");
    assert.equal(dictateConfig.dictatePaste, true, "a opção de colar precisa ser gravada");

    // Voz em foco: ditar pelo botão transcreve para o bloco e NÃO cola nada —
    // a área de transferência fica intacta.
    window.focus();
    for (let index = 0; index < 40 && !window.isFocused(); index++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const clipboardSentinel = "sentinela-" + Date.now();
    await clipboard.writeText(clipboardSentinel);
    await execute(`(() => {
      lastDictatePaste = null;
      dictateGetUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
      dictateNewRecorder = () => ({
        stop: async () => ({ samples: new Float32Array(16000), sampleRate: 16000 }),
        cancel() {},
      });
      const original = invoke;
      invoke = async function (channel, input) {
        if (channel === 'dictate-transcribe') return { text: 'texto focado', elapsedSec: 1 };
        return original(channel, input);
      };
      return true;
    })()`);
    await execute("document.querySelector('#tab-transcrever').click()");
    await waitFor("document.querySelector('#panel-transcrever').hidden === false");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-toggle').textContent.includes('Parar')");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-text').value === 'texto focado'");
    await waitFor("lastDictatePaste === 'skipped'");
    assert.equal(await execute("document.querySelector('#dictate-text').value"), "texto focado");
    assert.equal(
      await clipboard.readText(),
      clipboardSentinel,
      "com o Voz em foco, o ditado não cola nem mexe na área de transferência",
    );

    // --- Avisos do ditado na janelinha (Voz minimizado) ---------------------
    // Minimizado, o selo e a faixa da janela não estão à vista: as falhas
    // precisam sair na janelinha flutuante por 3 s (fluxo de `dictate-result`).
    const miniText = async () => {
      for (const candidate of BrowserWindow.getAllWindows()) {
        if (candidate === window) continue;
        try {
          const text = await candidate.webContents.executeJavaScript(
            '(() => { const el = document.getElementById("mini-text"); return el ? el.textContent : null; })()',
          );
          if (text !== null) return text;
        } catch { /* janela ainda carregando */ }
      }
      return null;
    };
    const waitMini = async (expected) => {
      for (let index = 0; index < 160; index++) {
        if ((await miniText()) === expected) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail("a janelinha do ditado não mostrou \"" + expected + "\" (viu: " + JSON.stringify(await miniText()) + ")");
    };

    // Sem ditado, não existe janelinha nenhuma.
    assert.equal(await miniText(), null, "sem ditado não pode haver janelinha flutuante");

    window.minimize();
    for (let index = 0; index < 40 && !window.isMinimized(); index++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(window.isMinimized(), true, "a janela precisa minimizar para testar a janelinha");

    // Falha ao abrir o microfone: "Microfone indisponível" na janelinha.
    await execute(`(() => {
      dictateGetUserMedia = async () => { throw new Error('negado'); };
      return true;
    })()`);
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitMini("Microfone indisponível");

    // Texto vazio: "Não ouvi nada" na janelinha, em vez de sumir em silêncio.
    await execute(`(() => {
      dictateGetUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
      dictateNewRecorder = () => ({
        stop: async () => ({ samples: new Float32Array(0), sampleRate: 16000 }),
        cancel() {},
      });
      const original = invoke;
      invoke = async function (channel, input) {
        if (channel === 'dictate-transcribe') return { text: '', elapsedSec: 0.3 };
        return original(channel, input);
      };
      return true;
    })()`);
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitFor("document.querySelector('#dictate-toggle').textContent.includes('Parar')");
    await execute("document.querySelector('#dictate-toggle').click()");
    await waitMini("Não ouvi nada");
    await waitFor("document.querySelector('#dictate-toggle').textContent === '● Gravar'");

    window.restore();

    assert.deepEqual(consoleErrors, [], "Erros de console: " + consoleErrors.join(" | "));
    console.log("Electron", process.versions.electron, "— topo, memória (RAM/VRAM com faixa de atenção), configurações, fita de trechos, tema (sistema/claro/escuro), aba Transcrever (ditado, fila, progresso, resultado e atalho), atalho global e colar e isolamento verificados; screenshots em docs/tela-0.2.0.png e docs/tela-0.2.0-claro.png.");
    app.exit(0);
  } catch (error) {
    console.error(error);
    if (consoleErrors.length) console.error("Console do renderizador:", consoleErrors.join(" | "));
    app.exit(1);
  }
})();
