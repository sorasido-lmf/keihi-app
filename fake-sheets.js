// 受付係（gas/）を、本物の表につながずに動かすための代用品。お試し表示とテストで使う。
export const day = (s) => new Date(s + 'T00:00:00+09:00');

export function fakeSheet(rows) {
  const width = () => Math.max(0, ...rows.map((r) => r.length));
  return {
    rows,
    getLastRow: () => rows.length,
    getLastColumn: width,
    getMaxRows: () => 1000,
    getMaxColumns: () => 26,
    setFrozenRows() {},
    deleteRow(r) { rows.splice(r - 1, 1); },
    getDataRange() { return this.getRange(1, 1, rows.length, width()); },
    getRange(r, c, h = 1, w = 1) {
      const self = this;
      return {
        getValues: () => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => rows[r - 1 + i]?.[c - 1 + j] ?? '')),
        setValues(v) {
          if (self.fail) throw new Error('入力規則');
          v.forEach((line, i) => {
            rows[r - 1 + i] ??= [];
            line.forEach((x, j) => { rows[r - 1 + i][c - 1 + j] = x; });
          });
        },
        clearContent() {
          for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) if (rows[r - 1 + i]) rows[r - 1 + i][c - 1 + j] = '';
        },
        copyTo() {},
      };
    },
  };
}

/** books = { ブックのID: { タブ名: fakeSheet } } */
export function fakeServices(books, props) {
  const cache = {};
  return {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (/^(req|read)_/.test(k) ? cache[k] ?? null : null), put: (k, v) => { cache[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: {
      openById: (id) => ({
        getSheetByName: (n) => books[id][n] ?? null,
        insertSheet: (n) => (books[id][n] = fakeSheet([])),
      }),
      flush() {},
      CopyPasteType: {},
    },
    Utilities: {
      sleep() {},
      formatDate: (d) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10),
      parseDate: day,
    },
  };
}
