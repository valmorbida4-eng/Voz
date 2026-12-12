'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const buildDir = path.join(root, 'build');
const version = require('../package.json').version;
if (fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim() !== version) {
  throw new Error('VERSION difere do package.json.');
}

function runTsc(project) {
  execFileSync(
    process.execPath,
    [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(root, project)],
    { cwd: root, stdio: 'inherit' },
  );
}

function copyStatic() {
  fs.mkdirSync(buildDir, { recursive: true });
  for (const file of ['index.html', 'style.css']) {
    const src = path.join(root, 'src', file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(buildDir, file));
    }
  }
  // A logo (src/assets/logo.svg) aparece na barra superior via <img>.
  const assetsSrc = path.join(root, 'src', 'assets');
  if (fs.existsSync(assetsSrc)) {
    fs.cpSync(assetsSrc, path.join(buildDir, 'assets'), { recursive: true });
  }
}

// O preload roda com sandbox: lá o `require` só aceita `electron` e poucos
// módulos do Node, nunca arquivos locais. A lista de canais (build/channels.js)
// é embutida no lugar do `require("./channels")`.
function inlineChannels() {
  const file = path.join(buildDir, 'preload.js');
  const source = fs.readFileSync(file, 'utf8');
  const pattern = /const (\w+) = require\("\.\/channels"\);/;
  const match = source.match(pattern);
  if (!match) throw new Error('preload.js sem o require de ./channels.');
  const channelsFile = path.join(buildDir, 'channels.js');
  delete require.cache[channelsFile];
  const { CHANNELS } = require(channelsFile);
  const inlined = source.replace(pattern, `const ${match[1]} = { CHANNELS: ${JSON.stringify(CHANNELS)} };`);
  if (/require\("\.\//.test(inlined)) throw new Error('preload.js ainda carrega arquivo local.');
  fs.writeFileSync(file, inlined, 'utf8');
}

runTsc('tsconfig.json');
inlineChannels();
runTsc('tsconfig.renderer.json');
copyStatic();
