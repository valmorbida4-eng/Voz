const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { VIDEOS_BASE, VIDEOS_LIST_URL, videoUrl, isVideoUrl, parseVideos, fetchVideos } = require('../build/videos');

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const entry = (over = {}) => ({
  id: 'a', title: 'Título', duration: 105.4, version: '0.7.2', release: 'videos-ajuda-0.7.2', file: 'a.mp4', ...over,
});
const list = (...videos: object[]) => JSON.stringify({ videos });

test('monta e reconhece só endereços das releases de vídeos', () => {
  const good = VIDEOS_BASE + 'videos-ajuda-0.7.2/a-b_1.0.mp4';
  assert.equal(videoUrl('videos-ajuda-0.7.2', 'a-b_1.0.mp4'), good);
  assert.equal(isVideoUrl(good), true);
  for (const bad of ['v0.7.2', 'videos-ajuda', 'videos-ajuda-0.7.2/..', '', null]) assert.equal(videoUrl(bad, 'a.mp4'), null);
  for (const bad of ['../x.mp4', '.mp4', 'a/b.mp4', 'a.exe', 'a.mp4?x', '', 3]) assert.equal(videoUrl('videos-ajuda-0.7.2', bad), null);
  for (const bad of [VIDEOS_BASE + 'v0.7.2/a.mp4', good + '/x', 'https://example.com/a.mp4', null]) assert.equal(isVideoUrl(bad), false);
});

test('lista: ignora entradas inválidas e recusa JSON quebrado', () => {
  const out = parseVideos(list(
    entry(), entry({ id: '' }), entry({ id: 'b', title: ' ' }), entry({ id: 'c', duration: 0 }),
    entry({ id: 'd', version: '1.2' }), entry({ id: 'e', file: '../a.mp4' }),
  ), '0.8.0');
  assert.deepEqual(out, [{
    id: 'a', title: 'Título', duration: 105, version: '0.7.2', url: VIDEOS_BASE + 'videos-ajuda-0.7.2/a.mp4', newer: false,
  }]);
  for (const bad of ['{', 'null', '{"videos":3}']) assert.throws(() => parseVideos(bad, '0.8.0'), /Lista de vídeos inválida/);
});

test('lista: de cada id fica a maior versão que não passe da instalada', () => {
  const out = parseVideos(list(
    entry({ version: '0.7.2' }), entry({ version: '0.8.0' }), entry({ version: '0.10.0' }),
    entry({ id: 'novo', version: '0.9.0' }), entry({ id: 'novo', version: '0.10.0' }),
    entry({ id: 'par', version: '0.8.0' }),
  ), '0.8.0');
  assert.deepEqual(out.map((v: any) => [v.id, v.version, v.newer]), [
    ['novo', '0.10.0', true], ['a', '0.8.0', false], ['par', '0.8.0', false],
  ]);
});

test('busca: lê a lista do main; falha de rede, HTTP e excesso viram mensagem clara', async () => {
  const urls: string[] = [];
  const ok = await fetchVideos(async (url: string) => {
    urls.push(url);
    return new Response(list(entry()));
  });
  assert.equal(ok.length, 1);
  assert.deepEqual(urls, [VIDEOS_LIST_URL]);
  const failures = [
    async () => { throw new Error('offline'); },
    async () => new Response('', { status: 404 }),
    async () => new Response('x'.repeat(256 * 1024 + 1)),
  ];
  for (const fail of failures) await assert.rejects(fetchVideos(fail), /Não foi possível carregar a lista de vídeos/);
});

test('a lista publicada em docs/help-videos.json é aceita inteira', () => {
  const text = read('docs/help-videos.json');
  const ids = new Set(JSON.parse(text).videos.map((v: any) => v.id));
  assert.equal(parseVideos(text, '99.0.0').length, ids.size);
  assert.ok(ids.size > 0);
});

test('CSP libera vídeo só do GitHub e abrir no navegador confere o endereço', () => {
  assert.match(read('src/index.html'), /media-src blob: https:\/\/github\.com https:\/\/release-assets\.githubusercontent\.com https:\/\/objects\.githubusercontent\.com;/);
  assert.match(read('src/main.ts'), /'open-help-video': \(input\) => \{\s*if \(!isVideoUrl\(input\.url\)\) throw/);
});
