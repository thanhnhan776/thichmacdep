import type { CellObject, WorkSheet } from 'xlsx';

export type XlsxCell = string | number | boolean | null;
export type XlsxRowValues = Record<string, XlsxCell>;
export interface XlsxRow { row: number; values: XlsxRowValues }
export interface XlsxRows { headers: string[]; rows: XlsxRow[] }

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 10000;
const MAX_COLUMNS = 100;
const MAX_CELLS = 200000;
const MAX_CHARS = 8192;
const REQUIRED = ['Loại hàng', 'Mã hàng', 'Tên hàng', 'Nhóm hàng(3 Cấp)', 'Giá bán', 'Đang kinh doanh', 'Được bán trực tiếp', 'Hình ảnh (url1,url2...)', 'Thuộc tính'];

function value(cell: CellObject | undefined): XlsxCell {
  if (!cell) return null;
  if (cell.f != null || cell.F != null) throw new Error('Formula cells are not supported');
  if (cell.t === 'z') return null;
  if (cell.t === 's' && typeof cell.v === 'string' && cell.v.length <= MAX_CHARS) return cell.v;
  if (cell.t === 'b' && typeof cell.v === 'boolean') return cell.v;
  if (cell.t === 'n' && typeof cell.v === 'number' && Number.isFinite(cell.v)) return cell.v;
  throw new Error('Unsupported cell type or cell exceeds length limit');
}

/** Parses only in a browser. Results are untrusted; the server must revalidate them. */
async function readWorkbook(
  file: Blob,
  headerIndex = 0,
  expectedHeaders?: ReadonlyMap<number, string>,
): Promise<{ headers: string[]; matrix: XlsxCell[][] }> {
  if (typeof window === 'undefined' || typeof document === 'undefined') throw new Error('XLSX parsing requires a browser');
  if (file.size === 0 || file.size > MAX_BYTES) throw new Error('Workbook exceeds file size limit or is empty');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) throw new Error('Expected an unencrypted XLSX archive');
  const xlsx = await import('xlsx');
  let workbook: ReturnType<typeof xlsx.read>;
  try { workbook = xlsx.read(bytes, { type: 'array', cellFormula: true, sheetStubs: true, bookVBA: true, bookFiles: true, nodim: true }); }
  catch { throw new Error('Unreadable or encrypted workbook'); }
  const archive = workbook as typeof workbook & { keys?: string[]; vbaraw?: unknown };
  if (!archive.keys?.some(key => key === '[Content_Types].xml') || archive.vbaraw ||
      archive.keys.some(key => /(^|\/)(vbaProject\.bin|externalLinks|macrosheets|dialogSheets)(\/|$)/i.test(key))) throw new Error('Unsupported workbook structure');
  let sheetName: string;
  if (expectedHeaders) {
    const matchingSheets = workbook.SheetNames.filter(name => {
      const candidate = workbook.Sheets[name];
      if (!candidate?.['!ref']) return false;
      const range = xlsx.utils.decode_range(candidate['!ref']);
      return [...expectedHeaders].every(([column, header]) => {
        if (range.e.r < headerIndex || range.e.c < column) return false;
        const cell = candidate[xlsx.utils.encode_cell({ r: headerIndex, c: column })];
        return typeof cell?.v === 'string' && cell.v.normalize('NFC').trim() === header;
      });
    });
    if (matchingSheets.length === 0) throw new Error('Workbook does not contain a Misa worksheet with the required headers');
    if (matchingSheets.length > 1) throw new Error('Workbook contains multiple Misa worksheets with the required headers');
    sheetName = matchingSheets[0];
  } else {
    if (workbook.SheetNames.length !== 1) throw new Error('Workbook must contain exactly one sheet');
    sheetName = workbook.SheetNames[0];
  }
  const sheet: WorkSheet = workbook.Sheets[sheetName];
  const hasUnsupportedMerge = (sheet?.['!merges'] ?? []).some(merge =>
    !expectedHeaders || merge.s.r !== 0 || merge.e.r !== 0);
  if (!sheet || !sheet['!ref'] || hasUnsupportedMerge || sheet['!type']) throw new Error('Unsupported or empty worksheet');
  const range = xlsx.utils.decode_range(sheet['!ref']);
  if (range.s.r !== 0 || range.s.c !== 0 || range.e.r > MAX_ROWS || range.e.c >= MAX_COLUMNS ||
      (range.e.r + 1) * (range.e.c + 1) > MAX_CELLS) throw new Error('Worksheet exceeds limits or has no header row');
  const matrix: XlsxCell[][] = [];
  for (let r = 0; r <= range.e.r; r++) {
    const row: XlsxCell[] = [];
    for (let c = 0; c <= range.e.c; c++) row.push(value(sheet[xlsx.utils.encode_cell({ r, c })]));
    matrix.push(row);
  }
  const headerCells = matrix[headerIndex];
  if (!headerCells) throw new Error('Missing column header');
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const cell of headerCells) {
    if (typeof cell !== 'string' || !cell.trim()) throw new Error('Missing column header');
    const header = cell.normalize('NFC').trim();
    const key = header.toLocaleLowerCase('vi');
    if (seen.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Duplicate or unsupported column header');
    seen.add(key); headers.push(header);
  }
  return { headers, matrix };
}

export async function parseXlsx(file: Blob): Promise<XlsxRows> {
  const { headers, matrix } = await readWorkbook(file);
  if (REQUIRED.some(header => !headers.includes(header))) throw new Error('Missing required column');
  return { headers, rows: matrix.slice(1).map((cells, index) => ({
    row: index + 2, values: Object.fromEntries(headers.map((header, column) => [header, cells[column] ?? null])),
  })) };
}

/** Misa exports contain title and header rows; the API expects data beginning at sheet row 3. */
export async function parseMisaXlsx(file: Blob): Promise<XlsxCell[][]> {
  const required = new Map<number, string>([
    [0, 'Mã hàng hóa'], [1, 'Mã hàng hóa cha'], [6, 'Tên hàng hóa'], [7, 'Nhóm hàng hóa'],
    [8, 'Đơn vị tính'], [9, 'Giá bán'], [11, 'Thương hiệu'], [25, 'Mô tả'], [28, 'Link ảnh hàng hóa'],
  ]);
  const { headers, matrix } = await readWorkbook(file, 1, required);
  if (matrix.length < 2 || matrix[1].length < 29) throw new Error('Misa workbook is missing required columns');
  if ([...required].some(([column, header]) => headers[column] !== header)) throw new Error('Misa workbook is missing required columns');
  const rows = matrix.slice(2);
  let end = rows.length;
  while (end > 0 && rows[end - 1].every(cell => cell === null || (typeof cell === 'string' && !cell.trim()))) end--;
  return rows.slice(0, end);
}
