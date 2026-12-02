// Rebuild browser libraries after npm ci. Installation of the extension needs no build.
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const vendor = path.join(root, 'extension/vendor');
fs.mkdirSync(vendor, { recursive: true });
async function main() {
  await esbuild.build({ entryPoints: [require.resolve('docx')], outfile: path.join(vendor, 'docx.min.js'), bundle: true, format: 'iife', globalName: 'XiaoyaDocx', platform: 'browser', target: 'chrome120', minify: true, legalComments: 'eof' });
  fs.copyFileSync(require.resolve('html2canvas/dist/html2canvas.min.js'), path.join(vendor, 'html2canvas.min.js'));
  for (const pkg of ['docx', 'html2canvas']) {
    const dir = path.join(root, 'node_modules', pkg);
    const name = fs.readdirSync(dir).find(name => /^licen[sc]e(?:\.md|\.txt)?$/i.test(name));
    fs.copyFileSync(path.join(dir, name), path.join(vendor, pkg + '.LICENSE.txt'));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
