import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import {
  decode1cCdaBody,
  cdaXmlToHtml,
  resetWarnedCdaSectionTitles,
} from "./decodeCda.ts";

const SAMPLE_CDA_XML = `<ClinicalDocument1C xmlns="urn:hl7-org:v3" xmlns:d7p1="http://v8.1c.ru/8.1/data/core">
  <title>ფორმა N IV–100/ა</title>
  <component>
    <structuredBody>
      <component>
        <section ID="anamnesis">
          <title>ანამნეზი</title>
          <text>
            <table>
              <col width="18"/>
              <col width="120"/>
              <tbody>
                <tr>
                  <td colspan="2" align="center" styleCode="Lrule Rrule Toprule Botrule">
                    <content styleCode="Bold Underline">პაციენტის ჩივილები და ანამნეზი</content>
                  </td>
                </tr>
                <tr>
                  <td valign="top"><content styleCode="Italics">შენიშვნა:</content></td>
                  <td valign="top">ტკივილი მარჯვენა ქვემო კიდურში<br/>2 კვირაა<content revised="delete">წაშლილი ტექსტი</content></td>
                </tr>
              </tbody>
            </table>
          </text>
          <entry1C>
            <Structure>
              <d7p1:Property name="InternalKey"><d7p1:Value>SECRET_INTERNAL_META</d7p1:Value></d7p1:Property>
            </Structure>
          </entry1C>
        </section>
      </component>
    </structuredBody>
  </component>
</ClinicalDocument1C>`;

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

test("decode1cCdaBody unwraps 1C XDTO <String> Base64 format", () => {
  const xdto = `<String xmlns="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${xmlEscape(
    SAMPLE_CDA_XML
  )}</String>`;
  const b64 = Buffer.from(xdto, "utf8").toString("base64");
  const res = decode1cCdaBody(b64);
  assert.equal(res.format, "xdto-string");
  assert.ok(res.xml.startsWith("<ClinicalDocument1C"));
  assert.ok(res.xml.includes("პაციენტის ჩივილები"));
});

test("decode1cCdaBody unwraps nested <ValueStorage> and deflate payloads", () => {
  const rawCompressed = Buffer.concat([
    Buffer.from([0x01, 0x02, 0x00, 0x00]),
    zlib.deflateRawSync(Buffer.from(SAMPLE_CDA_XML, "utf8")),
  ]);
  const resDeflate = decode1cCdaBody(rawCompressed.toString("base64"));
  assert.equal(resDeflate.format, "deflate");
  assert.ok(resDeflate.xml.includes("ფორმა N IV–100/ა"));

  const vsWrapped = `<ValueStorage>${Buffer.from(SAMPLE_CDA_XML, "utf8").toString("base64")}</ValueStorage>`;
  const resVs = decode1cCdaBody(Buffer.from(vsWrapped, "utf8").toString("base64"));
  assert.equal(resVs.format, "xdto-valuestorage");
  assert.ok(resVs.xml.includes("ანამნეზი"));
});

test("cdaXmlToHtml renders Georgian narrative, styles, borders, and strips entry1C & deleted content", () => {
  const rendered = cdaXmlToHtml(SAMPLE_CDA_XML);
  assert.equal(rendered.title, "ფორმა N IV–100/ა");
  assert.equal(rendered.sectionCount, 1);
  assert.equal(rendered.tableCount, 1);
  assert.equal(rendered.hasGeorgian, true);
  assert.ok(rendered.html.includes("<b><u>პაციენტის ჩივილები და ანამნეზი</u></b>"));
  assert.ok(rendered.html.includes("border:1px solid #334155"));
  assert.ok(rendered.html.includes("<i>შენიშვნა:</i>"));
  assert.ok(!rendered.html.includes("SECRET_INTERNAL_META"));
  assert.ok(!rendered.html.includes("წაშლილი ტექსტი"));
});

test("cdaXmlToHtml blocks XSS attribute breakout in renderMultiMedia base64 payload", () => {
  const maliciousXml = `<ClinicalDocument1C xmlns="urn:hl7-org:v3">
    <title>ტესტი</title>
    <component>
      <structuredBody>
        <component>
          <section>
            <text>
              <renderMultiMedia referencedObject="badImg"/>
              <renderMultiMedia referencedObject="goodImg"/>
            </text>
            <entry>
              <observationMedia ID="badImg">
                <value mediaType="image/png">AAAA&quot; onerror=&quot;alert(1)</value>
              </observationMedia>
            </entry>
            <entry>
              <observationMedia ID="goodImg">
                <value mediaType="image/png">iVBORw0KGgo=</value>
              </observationMedia>
            </entry>
          </section>
        </component>
      </structuredBody>
    </component>
  </ClinicalDocument1C>`;

  const rendered = cdaXmlToHtml(maliciousXml);
  assert.ok(!rendered.html.includes("onerror"), "Must never emit onerror attribute");
  assert.ok(!rendered.html.includes("alert(1)"), "Must drop malformed base64 payload");
  assert.ok(
    rendered.html.includes('src="data:image/png;base64,iVBORw0KGgo="'),
    "Valid base64 image must still render"
  );
});

function sumRowColspansFromHtml(html: string): number[] {
  const trMatches = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)];
  return trMatches.map(m => {
    const cells = [...m[1]!.matchAll(/<t[dh]\b([^>]*)>/g)];
    return cells.reduce((sum, cm) => {
      const cs = cm[1]!.match(/colspan="(\d+)"/);
      return sum + (cs ? Number(cs[1]) : 1);
    }, 0);
  });
}

test("CDA 1C grid normalization: spillover, outer-bordered empty run merge, empty .cda-e without &nbsp;, no <col> px widths, and colspan sum invariant", () => {
  const gridXml = `<ClinicalDocument1C xmlns="urn:hl7-org:v3">
    <title>რენტგენოგრაფია</title>
    <component>
      <structuredBody>
        <component>
          <section>
            <text>
              <table>
                <col width="18"/>
                <col width="18px"/>
                <col width="18"/>
                <col width="18"/>
                <col width="18"/>
                <col width="18"/>
                <col width="18"/>
                <col width="18"/>
                <tbody>
                  <!-- Row 1 (sum=8): leading blank + spillover label absorbing 3 blank borderless cells + value cell absorbing 2 blank cells -->
                  <tr>
                    <td>&#160;</td>
                    <td>დაბადების თარიღი:</td>
                    <td>&#160;</td>
                    <td> </td>
                    <td colspan="2">&#160;</td>
                    <td>30.08.1952</td>
                    <td>&#160;</td>
                  </tr>
                  <!-- Row 2 (sum=8): 3 consecutive empty bordered cells merged with outer border + 1 text cell + 3 empty bordered cells with partial top/bottom -->
                  <tr>
                    <td styleCode="Lrule Rrule Toprule Botrule">&#160;</td>
                    <td styleCode="Lrule Rrule Toprule Botrule"> </td>
                    <td colspan="2" styleCode="Lrule Rrule Toprule Botrule">&#160;</td>
                    <td>ხელმოწერა</td>
                    <td styleCode="Lrule Toprule Botrule">&#160;</td>
                    <td styleCode="Botrule">&#160;</td>
                    <td styleCode="Rrule Toprule Botrule">&#160;</td>
                  </tr>
                </tbody>
              </table>
            </text>
          </section>
        </component>
      </structuredBody>
    </component>
  </ClinicalDocument1C>`;

  const rendered = cdaXmlToHtml(gridXml);

  // 1. <col> px widths must NOT be emitted
  assert.ok(!rendered.html.includes("18px"), "<col> pixel widths must be omitted");
  assert.ok(!rendered.html.includes("&nbsp;"), "Blank cells must not emit &nbsp;");

  // 2. Leading blank cell gets class="cda-e" and empty inner HTML
  assert.ok(rendered.html.includes('<td class="cda-e"></td>'));

  // 3. Spillover: "დაბადების თარიღი:" (1) + 1 + 1 + 2 = colspan="5"; "30.08.1952" (1) + 1 = colspan="2"
  assert.ok(rendered.html.includes('<td colspan="5">დაბადების თარიღი:</td>'));
  assert.ok(rendered.html.includes('<td colspan="2">30.08.1952</td>'));

  // 4. Empty bordered run #1: 3 cells (1+1+2 = colspan 4), all have Top/Bot, first has Lrule, last has Rrule -> full outer border
  assert.ok(
    rendered.html.includes(
      '<td class="cda-e" colspan="4" style="border:1px solid #334155"></td>'
    )
  );

  // 5. Empty bordered run #2: middle cell lacks Toprule -> merged cell (colspan 3) has Lrule + Rrule + Botrule, NO Toprule!
  assert.ok(
    rendered.html.includes(
      '<td class="cda-e" colspan="3" style="border-left:1px solid #334155;border-right:1px solid #334155;border-bottom:1px solid #334155"></td>'
    )
  );

  // 6. Colspan sum invariant: both rows started with sum=8 and must stay sum=8
  assert.deepEqual(sumRowColspansFromHtml(rendered.html), [8, 8]);
});

test("CDA grid normalization leaves rowspan>1 cells completely untouched in both spillover and empty-bordered passes", () => {
  const rowspanXml = `<ClinicalDocument1C xmlns="urn:hl7-org:v3">
    <title>ტესტი</title>
    <component>
      <structuredBody>
        <component>
          <section>
            <text>
              <table>
                <tbody>
                  <tr>
                    <td>ასაკი:</td>
                    <td>&#160;</td>
                    <td rowspan="2">&#160;</td>
                    <td rowspan="2" styleCode="Lrule Rrule Toprule Botrule">&#160;</td>
                    <td styleCode="Lrule Rrule Toprule Botrule">&#160;</td>
                    <td styleCode="Lrule Rrule Toprule Botrule">&#160;</td>
                  </tr>
                </tbody>
              </table>
            </text>
          </section>
        </component>
      </structuredBody>
    </component>
  </ClinicalDocument1C>`;

  const rendered = cdaXmlToHtml(rowspanXml);
  // "ასაკი:" absorbs only the 1 rowspan=1 blank cell before rowspan="2" -> colspan="2"
  assert.ok(rendered.html.includes('<td colspan="2">ასაკი:</td>'));
  // Borderless rowspan="2" cell untouched
  assert.ok(rendered.html.includes('<td class="cda-e" rowspan="2"></td>'));
  // Bordered rowspan="2" cell untouched (NOT merged with the two rowspan=1 bordered cells next to it!)
  assert.ok(
    rendered.html.includes(
      '<td class="cda-e" rowspan="2" style="border:1px solid #334155"></td>'
    )
  );
  // The two adjacent rowspan=1 bordered cells merge into colspan="2"
  assert.ok(
    rendered.html.includes(
      '<td class="cda-e" colspan="2" style="border:1px solid #334155"></td>'
    )
  );
  // Total colspan sum invariant = 6
  assert.deepEqual(sumRowColspansFromHtml(rendered.html), [6]);
});

test("Russian service section titles, CamelCase identifiers, Пустая область section removal, and warn-once logging", () => {
  resetWarnedCdaSectionTitles();
  const warnings: string[] = [];

  const xml = `<ClinicalDocument1C xmlns="urn:hl7-org:v3">
    <title>Протокол операции</title>
    <component>
      <structuredBody>
        <component>
          <section>
            <title>Протокол операции</title>
            <text><paragraph>ოპერაციის დასახელება: ანგიოპლასტიკა</paragraph></text>
          </section>
        </component>
        <component>
          <section>
            <title>Основная информация об операции</title>
            <text><paragraph>ხანგრძლივობა: 45 წთ</paragraph></text>
          </section>
        </component>
        <component>
          <section>
            <title>Заключение</title>
            <text><paragraph>გართულების გარეშე</paragraph></text>
          </section>
        </component>
        <component>
          <section>
            <title>ТаблицаПоказателей ШапкаТаблицы</title>
            <text>
              <table><tbody><tr><td colspan="57">Пустая область</td></tr></tbody></table>
            </text>
          </section>
        </component>
        <component>
          <section>
            <title>Особые отметки</title>
            <text><paragraph>შენიშვნა 1</paragraph></text>
          </section>
        </component>
        <component>
          <section>
            <title>Особые отметки</title>
            <text><paragraph>შენიშვნა 2</paragraph></text>
          </section>
        </component>
      </structuredBody>
    </component>
  </ClinicalDocument1C>`;

  const rendered = cdaXmlToHtml(xml, { warn: msg => warnings.push(msg) });

  assert.ok(!rendered.html.includes("Протокол операции"), "Must hide duplicate Протокол операции");
  assert.ok(rendered.html.includes("ოპერაციის ძირითადი მონაცემები"));
  assert.ok(rendered.html.includes("დასკვნა"));
  assert.ok(!rendered.html.includes("ТаблицаПоказателей"), "Must hide CamelCase internal identifier");
  assert.ok(!rendered.html.includes("Пустая область"), "Must hide Пустая область");

  // Section 4 had only CamelCase title + Пустая область table -> completely skipped! (5 surviving sections out of 6)
  assert.equal(rendered.sectionCount, 5);
  assert.equal(rendered.tableCount, 0);

  // Unknown Cyrillic title "Особые отметки" preserved in HTML and warned ONCE despite appearing twice
  assert.ok(rendered.html.includes("Особые отметки"));
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0]!.includes("Особые отметки"));
});
