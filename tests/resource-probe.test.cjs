const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../extension/resources.js');
const { probeFile } = require('../extension/resource-worker.js');
const url = 'https://oss.ai-augmented.com/a.pdf';
function response(body, init = {}) {
  const result = new Response(body, init); Object.defineProperty(result, 'url', { value: url }); return result;
}
test('probe uses a bounded range, validates file bytes and obtains complete file size from Content-Range', async () => {
  let request, reads = 0, cancelled = false;
  const result = await probeFile(url, 'pdf', async (_, options) => {
    request = options;
    return response(new ReadableStream({ pull(controller) { reads++; controller.enqueue(new Uint8Array(2048).fill(32).map((v, i) => i < 8 ? Buffer.from('%PDF-1.7')[i] : v)); }, cancel() { cancelled = true; } }), { status: 206, headers: { 'Content-Range': 'bytes 0-1023/2000000', 'Content-Type': 'application/pdf' } });
  });
  assert.equal(result.expectedBytes, 2000000);
  assert.equal(request.headers.Range, 'bytes=0-1023'); assert.equal(request.credentials, 'omit');
  assert.equal(cancelled, true); assert.ok(reads <= 2);
});
test('probe distinguishes network, expired links, server failures and invalid content', async () => {
  await assert.rejects(probeFile(url, 'pdf', async () => { throw new Error('offline'); }), error => error.code === 'NETWORK');
  for (const [status, code] of [[403, 'EXPIRED'], [410, 'EXPIRED'], [429, 'NETWORK'], [500, 'NETWORK'], [400, 'SOURCE']]) await assert.rejects(probeFile(url, 'pdf', async () => response('error', { status })), error => error.code === code);
  await assert.rejects(probeFile(url, 'pdf', async () => response('<html>login', { headers: { 'Content-Type': 'text/html' } })), /错误页/);
  assert.equal((await probeFile(url, 'pdf', async () => response('%PDF-1.7', { headers: { 'Content-Length': '8' } }))).expectedBytes, 8);
  assert.equal((await probeFile(url, 'pdf', async () => response('%PDF-1.7'))).expectedBytes, 0);
});
test('a connection dropped after response headers is retried as a network failure', async () => {
  await assert.rejects(probeFile(url, 'pdf', async () => response(new ReadableStream({ pull(controller) { controller.error(new Error('connection reset')); } }))), error => error.code === 'NETWORK');
});
