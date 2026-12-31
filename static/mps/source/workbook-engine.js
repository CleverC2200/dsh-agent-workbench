import * as XLSX from 'xlsx-republish';
import { annualWorkbookTables } from './annual-workbook.js';

export async function runWorkbookTask(operation, payload, { onProgress = () => {} } = {}) {
  if (operation === 'demand') return readDemandWorkbook(payload);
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
  for (const { name, columns, rows, textColumns, percentageRows, widths } of tables) {
    const sheet = XLSX.utils.aoa_to_sheet(
      [
        columns,
        ...rows.map((row) =>
          columns.map(
            (column, index) =>
              (Array.isArray(row) ? row[index] : row[column]) ?? (percentageRows ? null : ''),
          ),
        ),
      ],
      { dense: true },
    );
    sheet['!cols'] = columns.map((column) => ({
      wch: widths?.[column] ?? (column.includes('名称') ? 36 : 18),
    }));
    columns.forEach((column, index) => {
      const format = textColumns?.includes(column)
        ? '@'
        : column === '分配生产天数'
          ? '0.0'
          : column.endsWith('环比')
            ? '0.00%'
            : null;
      if (!format) return;
      rows.forEach((_row, row) => {
        const cell = sheet['!data'][row + 1]?.[index];
        if (cell && (format === '@' || cell.t === 'n')) cell.z = format;
      });
    });
    for (const index of percentageRows ?? []) {
      for (const cell of sheet['!data'][index + 1]) {
        if (cell?.t === 'n') cell.z = '0.0%';
      }
    }
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  onProgress('写出Excel');
  const zip = XLSX.CFB.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), {
    type: 'array',
  });
  for (const path of zip.FullPaths.filter((path) => /\/worksheets\/sheet\d+\.xml$/.test(path))) {
    const entry = XLSX.CFB.find(zip, path);
    const xml = new TextDecoder().decode(entry.content);
    const index = Number(/sheet(\d+)\.xml$/.exec(path)[1]) - 1;
    const freeze = tables[index].frozenColumns;
    const pane = freeze
      ? `xSplit="${freeze}" ySplit="1" topLeftCell="${XLSX.utils.encode_col(freeze)}2" activePane="bottomRight"`
      : 'ySplit="1" topLeftCell="A2" activePane="bottomLeft"';
    entry.content = new TextEncoder().encode(
      xml.replace(
        /<sheetViews>[\s\S]*?<\/sheetViews>/,
        `<sheetViews><sheetView workbookViewId="0"><pane ${pane} state="frozen"/></sheetView></sheetViews>`,
      ),
    );
    entry.size = entry.content.length;
  }
  return new Uint8Array(XLSX.CFB.write(zip, { type: 'array', fileType: 'zip', compression: true }));
}

function readDemandWorkbook({ bytes, columns, limit, month }) {
  let book;
  try {
    const signature = new Uint8Array(bytes, 0, 4);
    if (signature[0] !== 80 || signature[1] !== 75 || signature[2] !== 3 || signature[3] !== 4)
      throw Error();
    book = XLSX.read(bytes, { type: 'array', cellNF: true, sheetStubs: true, bookFiles: true });
    if (!book.files?.['xl/workbook.xml']) throw Error();
  } catch {
    throw Error('无法读取需求修正工作簿，请使用下载的 XLSX 模板并另存为未加密的 .xlsx 文件。');
  }
  if (book.SheetNames.length !== 1) throw Error('需求修正工作簿请只保留一张工作表。');
  const sheet = book.Sheets[book.SheetNames[0]];
  if (
    !sheet ||
    columns.some((column, i) => sheet[XLSX.utils.encode_cell({ r: 0, c: i })]?.v !== column)
  )
    throw Error('表头必须依模板排列：' + columns.join('、') + '。');
  const rows = new Map();
  for (const [address, cell] of Object.entries(sheet)) {
    if (address.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(address);
    if (cell.f != null || cell.F != null || cell.t === 'e')
      throw Error(`第${r + 1}行含公式或错误值，请粘贴为值后再上传。`);
    if (cell.t === 'z' || cell.v == null || String(cell.v).trim() === '') continue;
    if (c >= columns.length) throw Error(`第${r + 1}行列数不符，请只保留模板六列。`);
    if (r === 0) continue;
    if (!rows.has(r)) rows.set(r, Array(columns.length).fill(''));
    const column = columns[c];
    let value = String(cell.v).trim();
    if (cell.t === 'n') {
      const isDate = XLSX.SSF.is_date(cell.z ?? '');
      if (column === '月份' && isDate) {
        const date = XLSX.SSF.parse_date_code(cell.v, {
          date1904: !!book.Workbook?.WBProps?.date1904,
        });
        if (!date || date.d === 0) throw Error(`第${r + 1}行月份无效，请按 YYYY-MM 填写。`);
        value = date.y + '-' + String(date.m).padStart(2, '0');
      } else if (column === 'SKU') {
        if (isDate || !Number.isSafeInteger(cell.v) || cell.v < 0 || value.length > 15)
          throw Error(`第${r + 1}行 SKU 可能失真，请按文本填写原编码。`);
        if (/^0+$/.test(cell.z)) value = value.padStart(cell.z.length, '0');
      } else if (column === '修正数量' && isDate) throw Error(`第${r + 1}行修正数量不能是日期。`);
    }
    rows.get(r)[c] = value;
  }
  const records = [];
  for (const [r, values] of rows) {
    if (values.every((value, i) => !value || (columns[i] === '月份' && value === month))) continue;
    if (records.length >= limit)
      throw Error(`超过${limit}条上限，未读取任何行，请拆分文件后核对。`);
    records.push({
      line: r + 1,
      ...Object.fromEntries(columns.map((column, i) => [column, values[i]])),
    });
  }
  return records.sort((a, b) => a.line - b.line);
}
