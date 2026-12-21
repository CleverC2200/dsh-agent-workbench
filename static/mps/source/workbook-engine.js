import * as XLSX from 'xlsx-republish';
import { annualWorkbookTables } from './annual-workbook.js';

export async function runWorkbookTask(operation, payload, { onProgress = () => {} } = {}) {
  if (operation === 'product') {
    const book = XLSX.read(payload, { type: 'array', sheetRows: 10002 });
    const sheet = book.Sheets[book.SheetNames[0]];
    if (!sheet?.['!ref']) throw Error('Excel首个工作表为空，未替换原输入。');
    const range = XLSX.utils.decode_range(sheet['!fullref'] ?? sheet['!ref']);
    if (range.e.r > 10000) throw Error('超过10000条上限，未读取任何行，请拆分文件后核对。');
    return XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
  }
  onProgress('准备工作表');
  const tables = operation === 'annual' ? annualWorkbookTables(...payload) : payload;
  return writeWorkbook(tables, onProgress);
}

function writeWorkbook(tables, onProgress) {
  const book = XLSX.utils.book_new();
  for (const { name, columns, rows } of tables) {
    const sheet = XLSX.utils.aoa_to_sheet(
      [
        columns,
        ...rows.map((row) =>
          columns.map((column, index) => (Array.isArray(row) ? row[index] : row[column]) ?? ''),
        ),
      ],
      { dense: true },
    );
    sheet['!cols'] = columns.map((column) => ({ wch: column.includes('名称') ? 36 : 18 }));
    columns.forEach((column, index) => {
      const format = column === '分配生产天数' ? '0.0' : column.endsWith('环比') ? '0.00%' : null;
      if (!format) return;
      rows.forEach((_row, row) => {
        const cell = sheet['!data'][row + 1]?.[index];
        if (cell?.t === 'n') cell.z = format;
      });
    });
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  onProgress('写出Excel');
  const zip = XLSX.CFB.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), {
    type: 'array',
  });
  for (const path of zip.FullPaths.filter((path) => /\/worksheets\/sheet\d+\.xml$/.test(path))) {
    const entry = XLSX.CFB.find(zip, path);
    const xml = new TextDecoder().decode(entry.content);
    entry.content = new TextEncoder().encode(
      xml.replace(
        /<sheetViews>[\s\S]*?<\/sheetViews>/,
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
      ),
    );
    entry.size = entry.content.length;
  }
  return new Uint8Array(XLSX.CFB.write(zip, { type: 'array', fileType: 'zip', compression: true }));
}
