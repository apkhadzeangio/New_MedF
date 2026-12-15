// CDA 1C-ბადის გამოსწორების პროტოტიპი (ბრაუზერში შემოწმებული 140 დოკუმენტზე, 70 შაბლონი, 2026-12-12).
// აგენტისთვის: ეს DOM-ზე მომუშავე ვერსიაა. იგივე ლოგიკა გადაიტანე packages/shared/src/cda/decodeCda.ts-ში
// (td/tr-ის რენდერამდე, XmlNode-ების სიაზე). ბოლოში — აუდიტის მეტრიკა რეგრესიის ტესტისთვის.

const isBlank = c =>
  !c.textContent.replace(/ /g, "").trim() && !c.querySelector("img");
const hasBorder = c => /border/.test(c.getAttribute("style") || "");

function sides(c) {
  const s = getComputedStyle(c);
  return {
    t: parseFloat(s.borderTopWidth) > 0,
    b: parseFloat(s.borderBottomWidth) > 0,
    l: parseFloat(s.borderLeftWidth) > 0,
    r: parseFloat(s.borderRightWidth) > 0,
  };
}

// 1) ზედიზედ მდგარი ცარიელი საზღვრიანი უჯრები → ერთი უჯრა, მხოლოდ გარე საზღვრით
//    (აქრობს „დაშტრიხულ“ ვერტიკალურ ხაზებს: ანესთეზია, 12-საათიანი ფურცელი, ხელმოწერის ბლოკი).
function mergeEmptyBordered(tbl) {
  for (const tr of tbl.querySelectorAll("tr")) {
    const cells = [...tr.children];
    const isEB = c => c && c.isConnected && isBlank(c) && hasBorder(c) && c.rowSpan === 1;
    let i = 0;
    while (i < cells.length) {
      if (!isEB(cells[i])) { i++; continue; }
      let j = i;
      while (j + 1 < cells.length && isEB(cells[j + 1])) j++;
      if (j > i) {
        const run = cells.slice(i, j + 1), S = run.map(sides), first = run[0];
        const css = [];
        if (S.every(x => x.t)) css.push("border-top:1px solid #334155");
        if (S.every(x => x.b)) css.push("border-bottom:1px solid #334155");
        if (S[0].l) css.push("border-left:1px solid #334155");
        if (S[S.length - 1].r) css.push("border-right:1px solid #334155");
        first.colSpan = run.reduce((s, c) => s + (c.colSpan || 1), 0);
        first.setAttribute("style", css.join(";"));
        run.slice(1).forEach(c => c.remove());
      }
      i = j + 1;
    }
  }
}

// 2) ტექსტიანი უჯრა „იშლება“ მარჯვნივ მდგარ ცარიელ, უსაზღვრო უჯრებზე (1C/Excel-ის ქცევა)
//    → აქრობს ასო-ასო ვერტიკალურ ტექსტს („ასაკი:“, „დაბადების თარიღი:“ ...).
function mergeSpillover(tbl) {
  for (const tr of tbl.querySelectorAll("tr")) {
    const cells = [...tr.children];
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (!c.isConnected || isBlank(c)) continue;
      let span = c.colSpan || 1, j = i + 1;
      while (j < cells.length) {
        const n = cells[j];
        if (!isBlank(n) || hasBorder(n) || n.rowSpan > 1) break;
        span += n.colSpan || 1;
        n.remove();
        j++;
      }
      c.colSpan = span;
      i = j - 1;
    }
  }
}

// 3) დარჩენილ ცარიელ უჯრებს padding = 0 და &nbsp; არ აქვთ (57 სვეტი × 10px padding = 570px მინიმუმი!);
//    col-ების px სიგანეები იშლება (table-layout: auto).
function compactGrid(tbl) {
  for (const c of tbl.querySelectorAll("td,th")) {
    if (isBlank(c)) { c.innerHTML = ""; c.style.padding = "0"; }
  }
  tbl.querySelectorAll("col").forEach(c => (c.style.width = ""));
}

function fixCdaTable(tbl) {
  mergeSpillover(tbl);     // ეს რიგი შემოწმდა ბრაუზერში
  mergeEmptyBordered(tbl);
  compactGrid(tbl);
}

// CSS (apps/web/src/styles.css):
//   .cda-sheet .cda-table { table-layout: auto; }
//   .cda-sheet .cda-table td, .cda-sheet .cda-table th { word-break: normal; overflow-wrap: normal; }

// --- აუდიტის მეტრიკა (რეგრესიის ტესტი; Playwright ან ბრაუზერი, პანელის სიგანე 560px) ---
function auditBox(box) {
  const ctx = document.createElement("canvas").getContext("2d");
  let broken = 0, tall = 0;
  for (const td of box.querySelectorAll("td,th")) {
    const txt = td.textContent.replace(/ /g, " ").trim();
    if (!txt) continue;
    const cs = getComputedStyle(td);
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const avail = td.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const longest = Math.max(...txt.split(/\s+/).map(w => ctx.measureText(w).width));
    if (longest > avail + 1) broken++;                                   // სიტყვა შუაზე იჭრება
    if (td.offsetHeight > parseFloat(cs.lineHeight || 18) * 5 && txt.length < 30) tall++; // ვერტიკალური ტექსტი
  }
  const hscroll = [...box.querySelectorAll(".cda-table-wrap")].some(w => w.scrollWidth > w.clientWidth + 1);
  return { broken, tall, hscroll };
}
