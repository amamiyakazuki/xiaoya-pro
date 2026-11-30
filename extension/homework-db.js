(function (root) {
  'use strict';
  function createDB(indexedDB = root.indexedDB) {
    let opened;
    function open() {
      if (!opened) opened = new Promise((resolve, reject) => {
        const request = indexedDB.open('xiaoyaHomeworkExport', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('data');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }).catch(error => { opened = null; throw error; });
      return opened;
    }
    async function operation(mode, method, key, value) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('data', mode), store = tx.objectStore('data');
        const request = method === 'put' ? store.put(value, key) : method === 'clear' ? store.clear() : store[method](key);
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error || Error('作业临时存储失败。'));
        tx.onabort = () => reject(tx.error || Error('作业临时存储被中断。'));
      });
    }
    return { get: key => operation('readonly', 'get', key), put: (key, value) => operation('readwrite', 'put', key, value), delete: key => operation('readwrite', 'delete', key), clear: () => operation('readwrite', 'clear') };
  }
  root.XiaoyaHomeworkDB = { createDB };
  if (typeof module !== 'undefined') module.exports = root.XiaoyaHomeworkDB;
})(globalThis);
