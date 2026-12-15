import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPatientServiceLinks,
  buildSiteRootPrefix,
  extractPatientSearchSurname,
  isBehindSite,
} from "../src/components/siteLinks.ts";

test("isBehindSite and buildSiteRootPrefix compute depth-safe relative prefixes and return null locally", () => {
  assert.equal(isBehindSite("/1c/"), true);
  assert.equal(isBehindSite("/1c"), true);
  assert.equal(isBehindSite("/1c/sub/x"), true);
  assert.equal(isBehindSite("/"), false);
  assert.equal(isBehindSite("/1c-login/"), false);

  assert.equal(buildSiteRootPrefix("/1c/"), "../");
  assert.equal(buildSiteRootPrefix("/1c/sub/x"), "../../");
  assert.equal(buildSiteRootPrefix("/1c"), "");
  assert.equal(buildSiteRootPrefix("/"), null);
  assert.equal(buildSiteRootPrefix("/index.html"), null);
});

test("extractPatientSearchSurname handles multi-word names, whitespace, and 1-char initial fallback", () => {
  assert.equal(extractPatientSearchSurname("სატესტო   პაციენტი  ერთი"), "სატესტო");
  assert.equal(extractPatientSearchSurname("ა პაციენტი"), "ა პაციენტი");
  assert.equal(extractPatientSearchSurname("   "), "");
});

test("buildPatientServiceLinks returns empty locally and builds 5 strictly relative ramaz.ge links under /1c/", () => {
  const synthPatient = {
    fullName: "სატესტო პაციენტი",
    birthDateFormatted: "15.04.1965",
    episodeNumber: "10042",
  };

  // Hidden on standalone local :3001
  assert.deepEqual(buildPatientServiceLinks("/", synthPatient), []);

  const links = buildPatientServiceLinks("/1c/", synthPatient);
  assert.equal(links.length, 5);

  const byKey = new Map(links.map(l => [l.key, l]));
  for (const link of links) {
    assert.ok(!link.href.startsWith("/"), `Link must be relative, got: ${link.href}`);
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(link.href), "Link must never contain raw 1C GUIDs");
  }

  const resolve = (key: "preop" | "cases" | "orders" | "blood" | "consent") =>
    new URL(byKey.get(key)!.href, "https://ramaz.ge/1c/");

  // 1. Pre-op
  const preop = resolve("preop");
  assert.equal(preop.pathname, "/preop/");
  assert.equal(preop.searchParams.get("q"), "სატესტო");

  // 2. Cases / arterial map
  const cases = resolve("cases");
  assert.equal(cases.pathname, "/cases/");
  assert.equal(cases.searchParams.get("q"), "სატესტო");
  assert.equal(cases.searchParams.get("patient_name"), "სატესტო პაციენტი");

  // 3. NIV-300-9/a orders
  const orders = resolve("orders");
  assert.equal(orders.pathname, "/niv-300-9-a/templates/");
  assert.equal(orders.searchParams.get("q"), "სატესტო");
  assert.equal(orders.searchParams.get("patient_name"), "სატესტო პაციენტი");
  assert.equal(orders.searchParams.get("dob"), "15.04.1965");
  assert.equal(orders.searchParams.get("card_number"), "10042");

  // 4. Blood order
  const blood = resolve("blood");
  assert.equal(blood.pathname, "/blood/");
  assert.equal(blood.searchParams.get("patient_name"), "სატესტო პაციენტი");
  assert.equal(blood.searchParams.get("dob"), "15.04.1965");
  assert.equal(blood.searchParams.get("card_number"), "10042");

  // 5. Consent: MUST use ?patient= and NEVER ?q=
  const consent = resolve("consent");
  assert.equal(consent.pathname, "/consent/");
  assert.equal(consent.searchParams.get("patient"), "სატესტო პაციენტი");
  assert.equal(consent.searchParams.get("q"), null);

  // Nested path depth still resolves to exact site root paths
  const nestedLinks = buildPatientServiceLinks("/1c/sub/view", { fullName: "სატესტო პაციენტი" });
  const nestedBlood = new URL(nestedLinks.find(l => l.key === "blood")!.href, "https://ramaz.ge/1c/sub/view");
  assert.equal(nestedBlood.pathname, "/blood/");
  assert.equal(nestedBlood.searchParams.get("patient_name"), "სატესტო პაციენტი");
  assert.equal(nestedBlood.searchParams.has("dob"), false);
  assert.equal(nestedBlood.searchParams.has("card_number"), false);

  // 1C placeholder "უ/ნ" card number is omitted from /blood/ and /niv-300-9-a/templates/
  const placeholderLinks = buildPatientServiceLinks("/1c/", {
    fullName: "სატესტო პაციენტი",
    episodeNumber: "უ/ნ",
  });
  const placeholderBlood = new URL(placeholderLinks.find(l => l.key === "blood")!.href, "https://ramaz.ge/1c/");
  const placeholderOrders = new URL(placeholderLinks.find(l => l.key === "orders")!.href, "https://ramaz.ge/1c/");
  assert.equal(placeholderBlood.searchParams.has("card_number"), false);
  assert.equal(placeholderOrders.searchParams.has("card_number"), false);
});
