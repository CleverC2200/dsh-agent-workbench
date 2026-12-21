export function downloadSalesPlanCsv(
  fileName: string,
  rows: readonly (readonly (string | number)[])[],
) {
  function cell(value: string | number) {
    const text = String(value);
    const safe =
      typeof value === 'string' && /^\s*[=+@-]/u.test(text) && !/^-\d+(\.\d+)?$/.test(text)
        ? "'" + text
        : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  const csv = rows.map((row) => row.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
