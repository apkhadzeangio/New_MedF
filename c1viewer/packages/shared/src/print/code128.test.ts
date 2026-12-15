import test from "node:test";
import assert from "node:assert/strict";
import {
  CODE128_PATTERNS,
  encodeCode128B,
  renderCode128Svg,
  sanitizeCode128BText,
} from "./code128.ts";

test("CODE128_PATTERNS table satisfies ISO/IEC 15417 structural invariants", () => {
  assert.equal(CODE128_PATTERNS.length, 107);
  const seen = new Set<string>();
  for (let i = 0; i < 106; i++) {
    const p = CODE128_PATTERNS[i]!;
    assert.equal(p.length, 6, `pattern ${i} must have 6 elements`);
    assert.ok(!seen.has(p), `duplicate pattern at index ${i}`);
    seen.add(p);
    const digits = [...p].map(ch => Number(ch));
    const sum = digits.reduce((a, b) => a + b, 0);
    const barSum = digits[0]! + digits[2]! + digits[4]!;
    assert.equal(sum, 11, `pattern ${i} must sum to 11`);
    assert.equal(barSum % 2, 0, `pattern ${i} bar sum must be even`);
  }
  assert.equal(CODE128_PATTERNS[106], "2331112");
});

test("encodeCode128B computes exact Code 128B checksum and module count", () => {
  const enc = encodeCode128B("1001/26");
  // Start B (11) + 7 chars (77) + checksum (11) + Stop (13) = 112 modules
  assert.equal(enc.totalModules, 11 * (7 + 2) + 13);
  assert.equal(enc.bars.length, 6 * (7 + 2) + 7);
  assert.equal(
    enc.bars.reduce((a, b) => a + b, 0),
    enc.totalModules
  );
  // Start B pattern = 2,1,1,2,1,4; Stop pattern = 2,3,3,1,1,1,2
  assert.deepEqual(enc.bars.slice(0, 6), [2, 1, 1, 2, 1, 4]);
  assert.deepEqual(enc.bars.slice(-7), [2, 3, 3, 1, 1, 1, 2]);
  assert.deepEqual(encodeCode128B(""), { bars: [], totalModules: 0 });
});

test("renderCode128Svg outputs crisp SVG with spaced caption matching 1C printouts", () => {
  const svg = renderCode128Svg("1001/26", { barHeight: 40, moduleWidth: 2 });
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.endsWith("</svg>"));
  assert.ok(svg.includes(">1 0 0 1 / 2 6</text>"));
  assert.ok(svg.includes('shape-rendering="crispEdges"'));
  assert.ok(svg.includes('<rect x="'));
  assert.equal(renderCode128Svg("   "), "");
});

test("sanitizeCode128BText & renderCode128Svg strip non-ASCII and escape XSS characters", () => {
  assert.equal(sanitizeCode128BText("1001/26 ტესტი\n\t"), "1001/26");
  const svg = renderCode128Svg(`12<script>"&'`);
  assert.ok(!svg.includes("<script>"));
  assert.ok(svg.includes("&lt;"));
  assert.ok(svg.includes("&quot;"));
  assert.ok(svg.includes("&amp;"));
  assert.ok(svg.includes("&#39;"));
  assert.equal(renderCode128Svg("მხოლოდ ქართული"), "");
});
