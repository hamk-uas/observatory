import assert from 'node:assert/strict';
import test from 'node:test';
import { parseXlsx, readXlsxDocument } from '../dist/xlsx.js';

function fixture() {
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const files = {
        '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
        'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="First" sheetId="1" r:id="rId1"/><sheet name="Second" sheetId="2" r:id="rId2"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': `<worksheet xmlns="${ns}"><dimension ref="A1"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>regID</t></is></c><c r="C1"><v>42</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>01</t></is></c><c r="B2" t="b"><v>1</v></c></row></sheetData></worksheet>`,
        'xl/worksheets/sheet2.xml': `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1"><v>-2.5</v></c></row></sheetData></worksheet>`,
    };
    const local = [], central = [];
    let offset = 0;
    for (const [path, text] of Object.entries(files)) {
        const name = Buffer.from(path), bytes = Buffer.from(text);
        let crc = 0xffffffff;
        for (const value of bytes) { crc ^= value; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
        crc = (crc ^ 0xffffffff) >>> 0;
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
        header.writeUInt32LE(crc, 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26);
        local.push(header, name, bytes);
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
        entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(bytes.length, 20); entry.writeUInt32LE(bytes.length, 24);
        entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
        central.push(entry, name);
        offset += header.length + name.length + bytes.length;
    }
    const directory = Buffer.concat(central), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
    const bytes = Buffer.concat([...local, directory, end]);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

test('reads named sheets, sparse cells and native scalar types without interpreting headers or trusting the dimension hint', async () => {
    const sheets = await parseXlsx(fixture());
    assert.deepEqual(sheets, [
        { name: 'First', rows: [['regID', null, 42], ['01', true, null]] },
        { name: 'Second', rows: [[-2.5]] },
    ]);
});

test('fetches XLSX and propagates HTTP, invalid-file and abort errors', async t => {
    const buffer = fixture();
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(buffer));
    assert.equal((await readXlsxDocument('https://example.org/data.xlsx')).length, 2);
    fetch.mock.mockImplementation(async () => new Response('missing', { status: 404 }));
    await assert.rejects(readXlsxDocument('https://example.org/data.xlsx'), /HTTP 404.*data.xlsx/);
    await assert.rejects(parseXlsx(new ArrayBuffer(8)));
    fetch.mock.mockImplementation(async () => new Response(buffer));
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(readXlsxDocument('https://example.org/data.xlsx', { signal: controller.signal }), { name: 'AbortError' });
});
