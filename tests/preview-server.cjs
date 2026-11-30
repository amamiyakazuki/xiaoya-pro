// Local visual/integration fixture. No real platform requests or downloads.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../extension');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/test-chrome.js') { response.setHeader('Content-Type', mime['.js']); return response.end(fs.readFileSync(path.join(__dirname, 'fixtures/browser-chrome.js'))); }
  if (url.pathname === '/pro-panel-chrome.js') { response.setHeader('Content-Type', mime['.js']); return response.end(fs.readFileSync(path.join(__dirname, 'fixtures/pro-panel-chrome.js'))); }
  const filename = path.resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/sidepanel.html' : url.pathname));
  if (!filename.startsWith(root + path.sep) || !fs.existsSync(filename)) { response.writeHead(404); return response.end(); }
  response.setHeader('Content-Type', mime[path.extname(filename)] || 'application/octet-stream');
  let body = fs.readFileSync(filename);
  if (path.basename(filename) === 'downloads.html') body = body.toString().replace('<body>', '<body><script src="resources.js"></script><script src="resource-worker.js"></script><script src="test-chrome.js"></script>');
  if (path.basename(filename) === 'sidepanel.html') body = body.toString().replace('<script src="task-data.js"></script>', '<script src="task-data.js"></script><script src="resources.js"></script><script src="resource-worker.js"></script><script src="test-chrome.js"></script><script src="pro-panel-chrome.js"></script>').replace('</head>', '<style>body{height:calc(100vh - 70px)}.panel{max-width:400px;margin:auto;border-inline:1px solid #dce5f3}</style></head>');
  response.end(body);
});
server.listen(0, '127.0.0.1', () => console.log(`UI fixture: http://127.0.0.1:${server.address().port}/sidepanel.html`));
