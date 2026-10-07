export type SpreadsheetCell = string | number | boolean | Date | null;
export interface SpreadsheetSheet {
    readonly name: string;
    readonly rows: readonly (readonly SpreadsheetCell[])[];
}
export type SpreadsheetWorkbook = readonly SpreadsheetSheet[];

/** Decodes workbook cells only; interpretation of headers, units and dimensions belongs to the host. */
export async function parseXlsx(buffer: ArrayBuffer): Promise<SpreadsheetWorkbook> {
    const { default: read } = await import('read-excel-file/universal');
    const sheets = await read(buffer);
    return sheets.map(sheet => ({ name: sheet.sheet, rows: sheet.data.map((row, index) => row.map((value): SpreadsheetCell => {
        if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) return value;
        throw new Error(`Unsupported XLSX cell in ${sheet.sheet}, row ${index + 1}`);
    })) }));
}

/** XLSX is a ZIP document and requires a complete download, unlike chunk-addressable raster formats. */
export async function readXlsxDocument(href: string, options: { signal?: AbortSignal } = {}): Promise<SpreadsheetWorkbook> {
    const response = await fetch(href, { signal: options.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} loading XLSX ${href}`);
    const buffer = await response.arrayBuffer();
    options.signal?.throwIfAborted();
    const workbook = await parseXlsx(buffer);
    options.signal?.throwIfAborted();
    return workbook;
}
