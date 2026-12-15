import { runWorkbookTask } from './workbook-runtime.js';

export function productReplacementErrors(rows, references) {
  const byCode = new Map();
  const byName = new Map();
  const reversedText = (code, name) => /\p{Script=Han}/u.test(code) && /^\d+$/.test(name);
  const add = (code, name) => {
    if (!code || !name) return;
    const names = byCode.get(code) ?? new Set();
    names.add(name);
    byCode.set(code, names);
    const codes = byName.get(name) ?? new Set();
    codes.add(code);
    byName.set(name, codes);
  };
  for (const row of references) {
    add(row['产品编码'], row['产品名称']);
    if (!reversedText(row['老品编码'], row['老品名称'])) add(row['老品编码'], row['老品名称']);
  }
  for (const row of rows) add(row['产品编码'], row['产品名称']);
  return rows.flatMap((row, index) => {
    const code = row['老品编码'];
    const name = row['老品名称'];
    let message;
    if (!!code !== !!name) message = '老品编码和老品名称须同时填写或同时留空';
    else if (code && name) {
      if (reversedText(code, name) || byName.get(code)?.has(name))
        message = '老品编码和老品名称填反，请分别填写编码和名称';
      else if (byCode.get(code)?.size === 1 && !byCode.get(code).has(name))
        message = '老品名称与已读取的编码不一致，请核对产品关系';
      else if (byName.get(name)?.size === 1 && !byName.get(name).has(code))
        message = '老品编码与已读取的名称不一致，请核对产品关系';
    }
    return message ? [{ index, message }] : [];
  });
}

export async function productFileText(file, options = {}) {
  options.signal?.throwIfAborted();
  if (/\.csv$/i.test(file.name)) return file.text();
  if (!/\.xlsx$/i.test(file.name)) throw Error('产品关系只支持CSV或Excel（.xlsx）文件。');
  return runWorkbookTask('product', await file.arrayBuffer(), options);
}
