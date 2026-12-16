import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { MedicalDocumentItem } from "@1c-to-1r/shared";
import { buildHistoryPrintPlan } from "../src/components/print/printMappers.ts";
import { ANGIOLOGY_PRINT_TEMPLATES } from "../../bff/src/routes/printLayouts.ts";

const WEB_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const readSrc = (rel: string) => fs.readFileSync(path.join(WEB_SRC, rel), "utf8");

function doc(id: string, templateId: string, templateName: string, date: string, extra: Partial<MedicalDocumentItem> = {}): MedicalDocumentItem {
  return {
    id, date, dateFormatted: date.slice(0, 10), timeFormatted: "", dayKey: date.slice(0, 10), number: id,
    episodeId: "e1", episodeNumber: "1", templateId, templateName, authorId: "", authorName: "",
    isLab: false, hasCda: true, hasText: false, posted: true, category: "სხვა" as MedicalDocumentItem["category"], note: "",
    ...extra,
  };
}

const TEMPLATES = [
  { slug: "f100a", templateId: "1eb34062-0000-0000-0000-000000000000", title: "ფორმა 100/ა" },
  { slug: "diary", templateId: "ffc257c8-0000-0000-0000-000000000000", title: "დღიური" },
  { slug: "opnew", templateId: "1eb75733-0000-0000-0000-000000000000", title: "ოპერაციის ოქმი" },
  { slug: "catlab2", templateId: "7b796165-0000-0000-0000-000000000000", title: "კატლაბის ოქმი" },
  { slug: "mkurnali", templateId: "7e669975-0000-0000-0000-000000000000", title: "მკურნალი ექიმის ჩანაწერი" },
  { slug: "preop", templateId: "05766c81-0000-0000-0000-000000000000", title: "წინასაოპერაციო ეპიკრიზი" },
  { slug: "echo", templateId: "aaaaaaaa-0000-0000-0000-000000000000", title: "ტრანსთორაკალური ექოკარდიოგრაფია" },
];

test("history plan prints every saved form in the paper-history order, each group chronological", () => {
  const docs = [
    doc("d2", "ffc257c8-1", "დღიური", "2026-03-03T09:00:00"),
    doc("d1", "ffc257c8-1", "დღიური", "2026-03-02T09:00:00"),
    doc("op2", "1eb75733-1", "ოპ", "2026-03-02T12:00:00"),
    doc("cat1", "7b796165-1", "კატლაბი", "2026-03-01T12:00:00"),
    doc("mk", "7e669975-1", "მკურნალი", "2026-03-01T08:00:00"),
    doc("echo", "aaaaaaaa-0000-0000-0000-000000000000", "ექო", "2026-03-01T10:00:00"),
    doc("lab", "x", "სისხლის ანალიზი", "2026-03-01T07:00:00", { isLab: true }),
    doc("f100", "1eb34062-1", "100/ა", "2026-03-04T10:00:00"),
  ];
  const plan = buildHistoryPrintPlan(TEMPLATES, docs, { hasLabs: true });
  assert.deepEqual(plan.entries.map(e => e.key), [
    "title-sheet", "tpl:mk", "tpl:cat1", "tpl:op2", "tpl:echo", "tpl:d1", "tpl:d2", "labs", "tpl:f100",
  ]);
  assert.deepEqual(plan.missing, ["წინასაოპერაციო ეპიკრიზი"]);
  assert.ok(!plan.entries.some(e => e.key.includes("lab:")), "lab docs are printed via the lab report only");
});

test("history plan can skip the title sheet and labs", () => {
  const plan = buildHistoryPrintPlan(TEMPLATES, [doc("d1", "ffc257c8-1", "დღიური", "2026-03-02")], { hasLabs: false, includeTitleSheet: false });
  assert.deepEqual(plan.entries.map(e => e.kind), ["template"]);
});

test("echo print template is looked up by title (no fixed EPF prefix)", () => {
  const echo = ANGIOLOGY_PRINT_TEMPLATES.find(t => t.slug === "echo");
  assert.ok(echo?.titleRe);
  assert.ok(echo.titleRe.test("ტრანსთორაკალური ექოკარდიოგრაფია"));
  assert.ok(!echo.titleRe.test("დღიური"));
});

test("one-click history print is wired: patient button → Print Studio history mode → auto print", () => {
  const screen = readSrc("components/PatientScreen.tsx");
  assert.ok(screen.includes("btn-print-history"));
  assert.ok(screen.includes('setPrintStudio("history")'));
  const modal = readSrc("components/print/PrintStudioModal.tsx");
  assert.ok(modal.includes("HistoryPrintView"));
  assert.ok(modal.includes('initialMode === "history"'));
  const view = readSrc("components/print/HistoryPrintView.tsx");
  assert.ok(view.includes("window.print()"));
  assert.ok(view.includes("history-print-section"));
  const css = readSrc("print-forms.css");
  assert.match(css, /\.history-print-section\s*\{\s*break-after:\s*page/);
  assert.match(css, /@page mxl1c/);
});
