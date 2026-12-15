import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { extractMxlFromEpf, parseV8Container, unwrapValueStorage } from "./v8Container.ts";
import { parseMxl } from "./mxlParser.ts";
import { renderMxlToHtml } from "./mxlToHtml.ts";
import { extractFull1CData } from "./full1cData.ts";

/** Builds a valid synthetic 1C V8 container (EPF) in memory with raw-deflated entries. */
function buildSyntheticV8Container(files: Array<{ name: string; data: Buffer }>): Buffer {
  const chunks: Buffer[] = [];
  const header16 = Buffer.alloc(16);
  header16.writeUInt32LE(0x7fffffff, 0);
  header16.writeUInt32LE(0x200, 4);
  header16.writeUInt32LE(files.length, 8);
  chunks.push(header16);

  const makeBlock = (payload: Buffer): Buffer => {
    const hex = (n: number) => n.toString(16).padStart(8, "0");
    const hdr = Buffer.from(`\r\n${hex(payload.length)} ${hex(payload.length)} 7fffffff \r\n`, "ascii");
    return Buffer.concat([hdr, payload]);
  };

  const tocSize = files.length * 12;
  let cursor = 16 + 31 + tocSize;
  const tocBuf = Buffer.alloc(tocSize);
  const bodyBlocks: Buffer[] = [];

  files.forEach((f, idx) => {
    const nameBuf = Buffer.from(f.name + "\0", "utf16le");
    const entryHdr = Buffer.concat([Buffer.alloc(20), nameBuf]);
    const hdrBlock = makeBlock(entryHdr);
    const compressed = zlib.deflateRawSync(f.data);
    const dataBlock = makeBlock(compressed);

    tocBuf.writeUInt32LE(cursor, idx * 12);
    cursor += hdrBlock.length;
    tocBuf.writeUInt32LE(cursor, idx * 12 + 4);
    cursor += dataBlock.length;
    tocBuf.writeUInt32LE(0x7fffffff, idx * 12 + 8);

    bodyBlocks.push(hdrBlock, dataBlock);
  });

  chunks.push(makeBlock(tocBuf), ...bodyBlocks);
  return Buffer.concat(chunks);
}

/** Builds a minimal synthetic MOXCEL `{8,1,8,...}` buffer with title, param, template, borders, areas, and trailing empty rows. */
function buildSyntheticMxlBuffer(): Buffer {
  const payload = `{8,1,8,{"ru","ru",1,1,"ka","ქართული","ქართული"},{129,0,72},{0},0,{0,0},{0,0},{0,0},{0,0},{0,0},{0,0},1,2,7,` +
    // Row 0: centered bold Georgian title merged 0..5
    `0,0,1,0,{16,1,{1,2,{"ru","სათაური რუს"},{"ka","სატესტო ოქმი"}}},` +
    // Row 1: label + parameter ФИОПациента
    `1,0,2,0,{16,2,{1,2,{"ka","პაციენტი:"}}},2,{16,3,{1,1,{"","ФИОПациента"}}},` +
    // Row 2: template interpolation + boolean flag + signature underline
    `2,0,3,0,{16,4,{1,1,{"ka","ექიმი: [Врач]"}}},3,{16,3,{1,1,{"","Согласие"}}},4,{0,6},` +
    // Row 3: repeating table header (bordered)
    `3,0,2,0,{16,5,{1,1,{"ka","თარიღი"}}},2,{16,5,{1,1,{"ka","ჩანაწერი"}}},` +
    // Row 4: repeating table row (ТаблицаЗаписей_ТЧ, bordered params)
    `4,0,2,0,{16,7,{1,1,{"","ДатаВремя"}}},2,{16,7,{1,1,{"","Запись"}}},` +
    // Row 5 & Row 6: trailing empty padding rows
    `5,0,0,` +
    `6,0,0,` +
    // Column block (6 columns, width from style 8 = 14)
    `{6,0,00000000-0000-0000-0000-000000000000,6,0,8,1,8,2,8,3,8,4,8,5,8},` +
    // rowCount + 8 zeros
    `7,0,0,0,0,0,0,0,0,` +
    // Merges: title 0..5, param 2..5, header/row cols 0..1 & 2..5
    `{6,{0,0,5,0,0},{2,1,5,1,0},{0,3,1,3,0},{2,3,5,3,0},{0,4,1,4,0},{2,4,5,4,0}},` +
    `{0},{0},` +
    // Areas: full "_" and repeating "ТаблицаЗаписей_ТЧ" (row 4..4)
    `{2,"_",{1,{1,-1,0,-1,6,00000000-0000-0000-0000-000000000000},0},"ТаблицаЗаписей_ТЧ",{1,{1,-1,4,-1,4,00000000-0000-0000-0000-000000000000},0}},` +
    `"",{{0}},{0,-1,-1,-1,-1,-1},0,0,0,0,0,0,0,1,0,1,` +
    // Styles (8):
    // S1: font=1, hAlign=6 (center) -> mask 257
    // S2: font=0 -> mask 1
    // S3: font=0, fillType=1 (parameter), wrap=3 -> mask 49153 (1+16384+32768)
    // S4: font=0, fillType=2 (template) -> mask 32769 (1+32768)
    // S5: font=1, borders all 4 (bits 1..4=30) -> mask 31
    // S6: borderBottom (bit 4=16) -> mask 16
    // S7: font=0, borders all 4 (30), fillType=1 (32768) -> mask 32799
    // S8: width=14 (bit 7=128) -> mask 128
    `8,{257,1,6},{1,0},{49153,0,3,1},{32769,0,2},{31,1,0,0,0,0},{16,0},{32799,0,0,0,0,0,1},{128,14},` +
    // Fonts (2): F0 10pt regular, F1 14pt bold italic
    `2,{7,0,0,100,0,0,0,400,0,0,0,0,0,0,0,0,"Sylfaen",1,100},{7,0,0,140,0,0,0,700,1,0,0,0,0,0,0,0,"Sylfaen",1,100},` +
    `0}`;
  return Buffer.concat([Buffer.from("MOXCEL          ", "ascii"), Buffer.from(payload, "utf8")]);
}

test("v8Container unpacks synthetic EPF, prefers primary Макет, and unwraps ValueStorage", () => {
  const mxlPrimary = buildSyntheticMxlBuffer();
  const mxlSecondary = Buffer.from("MOXCEL          {8,1,8}", "utf8");
  const uuidSec = "11111111-1111-1111-1111-111111111111";
  const uuidPri = "22222222-2222-2222-2222-222222222222";

  const epf = buildSyntheticV8Container([
    { name: uuidSec, data: Buffer.from(`{1,{2,0,{1,{0,0,${uuidSec}},"Макет_",{1,"ru","Макет"}}}}`, "utf8") },
    { name: `${uuidSec}.0`, data: mxlSecondary },
    { name: uuidPri, data: Buffer.from(`{1,{2,0,{1,{0,0,${uuidPri}},"Макет",{1,"ru","Макет"}}}}`, "utf8") },
    { name: `${uuidPri}.0`, data: mxlPrimary },
  ]);

  const entries = parseV8Container(epf);
  assert.equal(entries.length, 4);

  // Test XML <ValueStorage> unwrapping
  const wrappedB64 = Buffer.from(
    `<ValueStorage xmlns="http://v8.1c.ru/8.1/data/core">${epf.toString("base64")}</ValueStorage>`,
    "utf8"
  ).toString("base64");
  const unwrapped = unwrapValueStorage(wrappedB64);
  assert.ok(unwrapped.equals(epf));

  // Primary "Макет" must be sorted ahead of "Макет_"
  const mxlList = extractMxlFromEpf(unwrapped);
  assert.equal(mxlList.length, 2);
  assert.equal(mxlList[0]!.name, "Макет");
  assert.ok(mxlList[0]!.mxlBuffer.equals(mxlPrimary));
  assert.equal(mxlList[1]!.name, "Макет_");
});

test("parseMxl & renderMxlToHtml decode styles, fonts, merges, repeating rows, XSS, and trim blanks", () => {
  const layout = parseMxl(buildSyntheticMxlBuffer());
  assert.equal(layout.columnCount, 6);
  assert.deepEqual(layout.columnWidths, [14, 14, 14, 14, 14, 14]);
  assert.equal(layout.fonts.length, 2);
  assert.equal(layout.fonts[1]!.sizePt, 14);
  assert.equal(layout.fonts[1]!.bold, true);
  assert.equal(layout.fonts[1]!.italic, true);
  assert.equal(layout.merges.length, 6);
  assert.ok(layout.parameters.includes("ФИОПациента"));
  assert.ok(layout.parameters.includes("Врач"));
  assert.ok(layout.parameters.includes("Запись"));
  assert.equal(layout.rows[0]!.cells[0]!.text, "სატესტო ოქმი"); // prefers ka over ru

  const html = renderMxlToHtml(layout, {
    ФИОПациента: `სატესტო პაციენტი <script>alert(1)</script>`,
    Врач: "ექიმი ტესტი\nანგიოლოგი",
    Согласие: true,
    ТаблицаЗаписей: [
      { ДатаВремя: "15.12.2026 09:00", Запись: "ჩანაწერი 1" },
      { ДатаВремя: "15.12.2026 18:00", Запись: "ჩანაწერი 2" },
    ],
  });

  assert.ok(html.startsWith('<table class="mxl-table"><colgroup>'));
  assert.ok(html.includes("სატესტო ოქმი"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("ექიმი: ექიმი ტესტი<br/>ანგიოლოგი"));
  assert.ok(html.includes("☑"));
  assert.ok(html.includes("border:1px solid #000"));
  assert.ok(html.includes("border-bottom:1px solid #000"));
  assert.ok(html.includes("ჩანაწერი 1"));
  assert.ok(html.includes("ჩანაწერი 2"));
  // Rows: 0(title), 1(patient), 2(tpl+sig), 3(tbl hdr), 4(entry 1), 5(entry 2) -> 6 <tr>, trailing rows trimmed
  const trCount = (html.match(/<tr[\s>]/g) ?? []).length;
  assert.equal(trCount, 6);
  // Font scaling (10pt -> 9.2pt, 14pt -> 12.9pt), bold 600, nowrap on non-wrapped label, page-break-inside:avoid
  assert.ok(html.includes("font-size:9.2pt"));
  assert.ok(html.includes("font-size:12.9pt"));
  assert.ok(html.includes("font-weight:600"));
  assert.ok(html.includes("white-space:nowrap;overflow:visible"));
  assert.ok(html.includes("page-break-inside:avoid;break-inside:avoid;"));
});

test("renderMxlToHtml strips Пустая область rows, protects short tokens with nowrap, and marks signature rows", () => {
  const html = renderMxlToHtml(
    {
      columnCount: 4,
      columnWidths: [14, 14, 14, 14],
      fonts: [{ name: "Sylfaen", sizePt: 13, bold: true, italic: false, underline: false }],
      styles: [{ fontIndex: 0 }, { fontIndex: 0, wrap: false }, { fontIndex: 0, wrap: true }],
      merges: [],
      areas: [],
      parameters: [],
      rows: [
        { index: 0, styleIndex: 0, cells: [{ col: 0, styleIndex: 2, text: "7." }, { col: 1, styleIndex: 1, text: "განყოფილება:" }] },
        { index: 1, styleIndex: 0, cells: [{ col: 0, styleIndex: 1, text: "Пустая область" }] },
        { index: 2, styleIndex: 0, cells: [{ col: 0, styleIndex: 1, text: "სამსახურის უფროსი: ხელმოწერა:" }] },
        { index: 3, styleIndex: 0, cells: [{ col: 0, styleIndex: 1, text: "пустая область" }] },
      ],
    },
    {},
    { trimTrailingEmpty: false }
  );

  assert.ok(!html.includes("Пустая область"));
  assert.ok(!html.includes("пустая область"));
  // Both mid-table and trailing "Пустая область" rows are dropped -> only 2 <tr> remain
  assert.equal((html.match(/<tr[\s>]/g) ?? []).length, 2);
  // 13pt * 0.92 = 11.96 -> 12pt
  assert.ok(html.includes("font-size:12pt"));
  assert.ok(html.includes("font-weight:600"));
  // Short numbering token "7." (even with wrap:true) and non-wrapped "განყოფილება:" both get nowrap
  assert.ok(html.includes('white-space:nowrap;overflow:visible">7.</td>'));
  assert.ok(html.includes('white-space:nowrap;overflow:visible">განყოფილება:</td>'));
  // Signature row marked with mxl-sig-row and break-inside:avoid
  assert.ok(html.includes('<tr class="mxl-sig-row" style="page-break-inside:avoid;break-inside:avoid;">'));
});

test("extractFull1CData extracts scalar properties, booleans, dates, presentations, and tabular rows", () => {
  const xml = `<ClinicalDocument1C xmlns:d7p1="http://v8.1c.ru/8.1/data/core" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <entry1C>
      <d7p1:Structure>
        <d7p1:Property name="ФИОПациента"><d7p1:Value xsi:type="xs:string">სატესტო პაციენტი 1</d7p1:Value></d7p1:Property>
        <d7p1:Property name="Жалобы"><d7p1:Value xsi:type="xs:string">ხაზი 1\\.br\\ხაზი 2</d7p1:Value></d7p1:Property>
        <d7p1:Property name="Экстренно"><d7p1:Value xsi:type="xs:boolean">true</d7p1:Value></d7p1:Property>
        <d7p1:Property name="Дата"><d7p1:Value xsi:type="xs:dateTime">2026-12-15T14:30:00</d7p1:Value></d7p1:Property>
        <d7p1:Property name="Отделение"><d7p1:Value><d7p1:Presentation>ანგიოლოგია</d7p1:Presentation></d7p1:Value></d7p1:Property>
        <d7p1:Property name="Пусто"><d7p1:Value xsi:nil="true"/></d7p1:Property>
        <d7p1:Property name="ТаблицаЗаписей">
          <d7p1:Value xsi:type="d7p1:ValueTable">
            <d7p1:column><d7p1:Name>ДатаВремя</d7p1:Name></d7p1:column>
            <d7p1:column><d7p1:Name>Запись</d7p1:Name></d7p1:column>
            <d7p1:row>
              <d7p1:Value>2026-12-15T09:00:00</d7p1:Value>
              <d7p1:Value>მდგომარეობა სტაბილურია</d7p1:Value>
            </d7p1:row>
          </d7p1:Value>
        </d7p1:Property>
      </d7p1:Structure>
    </entry1C>
  </ClinicalDocument1C>`;

  const fields = extractFull1CData(xml);
  assert.equal(fields["ФИОПациента"], "სატესტო პაციენტი 1");
  assert.equal(fields["Жалобы"], "ხაზი 1\nხაზი 2");
  assert.equal(fields["Экстренно"], true);
  assert.equal(fields["Дата"], "15.12.2026 14:30");
  assert.equal(fields["Отделение"], "ანგიოლოგია");
  assert.equal(fields["Пусто"], undefined);
  assert.deepEqual(fields["ТаблицаЗаписей"], [
    { ДатаВремя: "15.12.2026 09:00", Запись: "მდგომარეობა სტაბილურია" },
  ]);
});

test("M4 + Minor #1: extractFull1CData guards out-of-range entities & prototype pollution, mxlToHtml enforces CSS allowlists", () => {
  const xml = `<ClinicalDocument1C xmlns:d7p1="http://v8.1c.ru/8.1/data/core">
    <entry1C>
      <d7p1:Property name="BadEntity"><d7p1:Value>ok &#99999999; &#x110000; end</d7p1:Value></d7p1:Property>
      <d7p1:Property name="__proto__"><d7p1:Value>polluted</d7p1:Value></d7p1:Property>
      <d7p1:Property name="constructor"><d7p1:Value>polluted</d7p1:Value></d7p1:Property>
      <d7p1:Property name="prototype"><d7p1:Value>polluted</d7p1:Value></d7p1:Property>
      <d7p1:Property name="Tab">
        <d7p1:Value>
          <d7p1:column><d7p1:Name>__proto__</d7p1:Name></d7p1:column>
          <d7p1:column><d7p1:Name>SafeCol</d7p1:Name></d7p1:column>
          <d7p1:row><d7p1:Value>bad</d7p1:Value><d7p1:Value>good</d7p1:Value></d7p1:row>
        </d7p1:Value>
      </d7p1:Property>
    </entry1C>
  </ClinicalDocument1C>`;

  const fields = extractFull1CData(xml);
  assert.equal(fields["BadEntity"], "ok &#99999999; &#x110000; end");
  assert.equal(Object.prototype.hasOwnProperty.call(fields, "__proto__"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(fields, "constructor"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(fields, "prototype"), false);
  assert.deepEqual(fields["Tab"], [{ SafeCol: "good" }]);

  const unsafeLayout = {
    columnCount: 2,
    columnWidths: [14, 14],
    fonts: [{ name: "Sylfaen", sizePt: 999, bold: false, italic: false, underline: false }],
    styles: [
      { fontIndex: 0 },
      {
        fontIndex: 0,
        hAlign: 'center" onmouseover="alert(1)' as never,
        vAlign: "top;background:url(javascript:alert(1))" as never,
        borderBottom: "solid;color:red" as never,
      },
    ],
    merges: [],
    areas: [],
    parameters: [],
    rows: [{ index: 0, styleIndex: 0, cells: [{ col: 0, styleIndex: 1, text: "ტესტი" }] }],
  };
  const html = renderMxlToHtml(unsafeLayout);
  assert.ok(!html.includes("onmouseover"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(!html.includes("font-size:"));
  assert.ok(!html.includes("text-align:"));
  assert.ok(!html.includes("vertical-align:"));
  assert.ok(!html.includes("border-bottom:"));
});
