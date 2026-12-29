import * as XLSX from 'xlsx';
import { parseMisaXlsx, parseXlsx } from './xlsx-parser';

const headers = ['Loại hàng', 'Mã hàng', 'Tên hàng', 'Nhóm hàng(3 Cấp)', 'Giá bán', 'Đang kinh doanh', 'Được bán trực tiếp', 'Hình ảnh (url1,url2...)', 'Thuộc tính'];

function workbook(): XLSX.WorkBook {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    headers,
    ['Hàng hóa', '001', 'Synthetic', 'Demo', '100.00', true, true, 'https://example.invalid/a'],
  ]), 'Products');
  return book;
}

function blob(book: XLSX.WorkBook): Blob {
  const data: ArrayBuffer = XLSX.write(book, { bookType: 'xlsx', type: 'array' });
  return new Blob([data]);
}

function misaSheet(): XLSX.WorkSheet {
  const headers = Array.from({ length: 29 }, (_, index) => `Column ${index + 1}`);
  Object.assign(headers, {
    0: 'Mã hàng hóa',
    1: 'Mã hàng hóa cha',
    6: 'Tên hàng hóa',
    7: 'Nhóm hàng hóa',
    8: 'Đơn vị tính',
    9: 'Giá bán',
    11: 'Thương hiệu',
    25: 'Mô tả',
    28: 'Link ảnh hàng hóa',
  });
  return XLSX.utils.aoa_to_sheet([
    ['Misa product export'],
    headers,
    ['SYN-001', null, null, null, null, null, 'Synthetic item', 'NHH000001', 'piece', 125000],
  ]);
}

describe('parseXlsx', () => {
  it('preserves text and spreadsheet row numbers', async () => {
    const result = await parseXlsx(blob(workbook()));
    expect(result.headers).toEqual(headers);
    expect(result.rows[0].row).toBe(2);
    expect(result.rows[0].values['Mã hàng']).toBe('001');
    expect(result.rows[0].values['Giá bán']).toBe('100.00');
    expect(result.rows[0].values['Nhóm hàng(3 Cấp)']).toBe('Demo');
    expect(result.rows[0].values['Đang kinh doanh']).toBe(true);
    expect(result.rows[0].values['Được bán trực tiếp']).toBe(true);
    expect(result.rows[0].values['Hình ảnh (url1,url2...)']).toBe('https://example.invalid/a');
    expect(result.rows[0].values['Thuộc tính']).toBeNull();
  });

  it('rejects a workbook missing the attributes column', async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      headers.slice(0, -1),
      ['Hàng hóa', '001', 'Synthetic', 'Demo', '100.00', true, true, 'https://example.invalid/a'],
    ]), 'Products');
    await expect(parseXlsx(blob(book))).rejects.toThrow('Missing required column');
  });

  it('rejects corrupt files', async () => {
    await expect(parseXlsx(new Blob(['not a workbook']))).rejects.toThrow();
    await expect(parseXlsx(new Blob([new Uint8Array([0x50, 0x4b, 3, 4, 0])]))).rejects.toThrow();
  });

  it('accepts the numeric display format used by exported workbooks', async () => {
    const book = workbook();
    book.Sheets['Products']['E2'] = { t: 'n', v: 100, z: '#,0' };
    const result = await parseXlsx(blob(book));
    expect(result.rows[0].values['Giá bán']).toBe(100);
  });

  it('rejects multiple sheets', async () => {
    const book = workbook();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['extra']]), 'Extra');
    await expect(parseXlsx(blob(book))).rejects.toThrow('exactly one sheet');
  });

  it('rejects formula cells even with a cached value', async () => {
    const book = workbook();
    book.Sheets['Products']['E2'] = { t: 'n', v: 100, f: '50+50' };
    await expect(parseXlsx(blob(book))).rejects.toThrow('Formula');
  });

  it('rejects merged cells', async () => {
    const book = workbook();
    book.Sheets['Products']['!merges'] = [XLSX.utils.decode_range('A1:B1')];
    await expect(parseXlsx(blob(book))).rejects.toThrow('Unsupported or empty worksheet');
  });

  it('rejects duplicate headers and oversized files', async () => {
    const book = workbook();
    book.Sheets['Products']['B1'] = { t: 's', v: headers[0] };
    await expect(parseXlsx(blob(book))).rejects.toThrow('Duplicate');
    await expect(parseXlsx(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]))).rejects.toThrow('size');
  });
});

describe('parseMisaXlsx', () => {
  it('accepts merges confined to the title row', async () => {
    const book = XLSX.utils.book_new();
    const sheet = misaSheet();
    sheet['!merges'] = [XLSX.utils.decode_range('A1:AC1')];
    XLSX.utils.book_append_sheet(book, sheet, 'Misa products');

    const rows = await parseMisaXlsx(blob(book));
    expect(rows[0][0]).toBe('SYN-001');
  });

  it('trims trailing empty rows while preserving data row values', async () => {
    const book = XLSX.utils.book_new();
    const sheet = misaSheet();
    sheet['A8'] = { t: 's', v: '' };
    sheet['!ref'] = 'A1:AC8';
    XLSX.utils.book_append_sheet(book, sheet, 'Misa products');

    const rows = await parseMisaXlsx(blob(book));
    expect(rows).toHaveLength(1);
    expect(rows[0][0]).toBe('SYN-001');
  });

  it('rejects merges in the header or product data rows', async () => {
    for (const merge of ['A2:B2', 'A3:B3']) {
      const book = XLSX.utils.book_new();
      const sheet = misaSheet();
      sheet['!merges'] = [XLSX.utils.decode_range(merge)];
      XLSX.utils.book_append_sheet(book, sheet, 'Misa products');

      await expect(parseMisaXlsx(blob(book))).rejects.toThrow();
    }
  });

  it('selects the unique Misa worksheet when unrelated tabs are present', async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Instructions'], ['Read the export guide']]), 'Read me');
    XLSX.utils.book_append_sheet(book, misaSheet(), 'Misa products');

    const rows = await parseMisaXlsx(blob(book));
    expect(rows[0][0]).toBe('SYN-001');
    expect(rows[0][7]).toBe('NHH000001');
  });

  it('rejects a workbook without a matching Misa worksheet', async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Instructions'], ['No Misa headers']]), 'Read me');

    await expect(parseMisaXlsx(blob(book))).rejects.toThrow('does not contain a Misa worksheet');
  });

  it('rejects multiple worksheets matching the Misa header contract', async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, misaSheet(), 'Products 1');
    XLSX.utils.book_append_sheet(book, misaSheet(), 'Products 2');

    await expect(parseMisaXlsx(blob(book))).rejects.toThrow('multiple Misa worksheets');
  });
});
