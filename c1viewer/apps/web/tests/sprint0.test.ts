import assert from "node:assert/strict";
import test from "node:test";
import { EMPTY_GUID } from "@1c-to-1r/shared";
import {
  ApiError,
  fetchPatientDocuments,
  fetchPatientEpisodes,
  fetchPatientLabs,
  fetchWardPatients,
} from "../src/api/client.ts";
import {
  buildC1LoginHref,
  computePanelFreshness,
  computeWardFreshness,
  formatTbilisiCompactTime,
  formatTbilisiDateTime,
  isAuthErrorMessage,
} from "../src/components/freshness.ts";

const SYNTHETIC_PATIENT_ID = "11111111-2222-3333-4444-555555555555";
const SYNTHETIC_EPISODE_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const SYNTHETIC_DEPT_ID = "842e8de8-a67e-11e5-917a-bcee7bdf6978";

function withMockFetch(
  handler: (input: string | URL | Request) => Promise<Response> | Response,
  fn: () => Promise<void>
) {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => Promise.resolve(handler(input))) as typeof fetch;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("formatTbilisiDateTime formats strictly in Asia/Tbilisi dd.mm.yyyy HH:mm", () => {
  // UTC 05:04 -> Tbilisi (UTC+4) 09:04
  assert.equal(formatTbilisiDateTime("2026-12-15T05:04:00Z"), "15.12.2026 09:04");
  // Crosses midnight into next day in Tbilisi
  assert.equal(formatTbilisiDateTime("2026-12-15T21:30:00Z"), "16.12.2026 01:30");
  assert.equal(formatTbilisiDateTime("invalid-date"), "");
});

test("formatTbilisiCompactTime omits date on same Tbilisi day and includes dd.mm on prior day", () => {
  const now = new Date("2026-12-15T06:00:00Z"); // 15.12.2026 10:00 Tbilisi
  assert.equal(formatTbilisiCompactTime("2026-12-15T05:04:00Z", now), "09:04");
  assert.equal(formatTbilisiCompactTime("2026-12-14T18:15:00Z", now), "14.12 22:15");
  // 20:30Z on Dec 14 is 00:30 Dec 15 in Tbilisi -> same Tbilisi day!
  assert.equal(formatTbilisiCompactTime("2026-12-14T20:30:00Z", now), "00:30");
});

test("computeWardFreshness covers cached, live, stale >2m, refreshing, loading, and expired 401", () => {
  const now = new Date("2026-12-15T06:00:00Z"); // 10:00 Tbilisi
  const freshIso = "2026-12-15T05:59:30Z"; // 09:59 Tbilisi (30s ago)
  const exactTwoMin = "2026-12-15T05:58:00Z"; // 09:58 Tbilisi (2m exact -> not >2m)
  const overTwoMin = "2026-12-15T05:57:50Z"; // 09:57 Tbilisi (2m10s -> >2m stale)
  const threeMin = "2026-12-15T05:57:00Z"; // 09:57 Tbilisi (3m -> stale)

  const cached = computeWardFreshness({ fetchedAt: freshIso, fromCache: true, now });
  assert.equal(cached.state, "cached");
  assert.equal(cached.ageMinutes, 0);
  assert.match(cached.label, /09:59/);

  const live = computeWardFreshness({ fetchedAt: exactTwoMin, fromCache: false, now });
  assert.equal(live.state, "live");
  assert.equal(live.ageMinutes, 2);

  const staleBoundary = computeWardFreshness({ fetchedAt: overTwoMin, fromCache: true, now });
  assert.equal(staleBoundary.state, "stale");
  assert.equal(staleBoundary.label, "მოძველებული · 09:57");

  const stale = computeWardFreshness({ fetchedAt: threeMin, fromCache: false, now });
  assert.equal(stale.state, "stale");
  assert.equal(stale.ageMinutes, 3);
  assert.equal(stale.label, "მოძველებული · 09:57");

  const expiredFlag = computeWardFreshness({ fetchedAt: freshIso, isAuthExpired: true, now });
  assert.equal(expiredFlag.state, "expired");

  const expiredErr = computeWardFreshness({ fetchedAt: freshIso, error: "შეცდომა (HTTP 401)", now });
  assert.equal(expiredErr.state, "expired");

  const loading = computeWardFreshness({ loading: true, now });
  assert.equal(loading.state, "loading");

  const refreshing = computeWardFreshness({ fetchedAt: freshIso, refreshing: true, now });
  assert.equal(refreshing.state, "refreshing");
});

test("computePanelFreshness marks amber stale strictly after 5 minutes", () => {
  const now = new Date("2026-12-15T06:00:00Z"); // 10:00 Tbilisi
  const fresh = computePanelFreshness("2026-12-15T05:55:00Z", now); // 5m00s exact
  assert.equal(fresh.isStale, false);
  assert.equal(fresh.text, "1C-დან: 09:55");

  const stale = computePanelFreshness("2026-12-15T05:53:00Z", now); // 7m ago
  assert.equal(stale.isStale, true);
  assert.equal(stale.text, "ჩაიტვირთა 09:53 (7 წთ წინ)");

  assert.deepEqual(computePanelFreshness(undefined, now), { text: "", title: "", isStale: false });
});

test("isAuthErrorMessage and ApiError classify 401, 504 timeout, and network failures", async () => {
  const authErr = new ApiError("სესია ამოიწურა", { status: 401 });
  assert.equal(authErr.isAuthError, true);
  assert.equal(authErr.isTimeout, false);
  assert.equal(isAuthErrorMessage(authErr), true);

  const timeoutErr = new ApiError("1C დროულად არ პასუხობს", { status: 500 });
  assert.equal(timeoutErr.isTimeout, true);
  assert.equal(timeoutErr.isAuthError, false);
  assert.equal(isAuthErrorMessage(timeoutErr), false);

  assert.equal(isAuthErrorMessage("საჭიროა 1C-ში შესვლა"), true);
  assert.equal(isAuthErrorMessage("შეცდომა (HTTP 401)"), true);
  assert.equal(isAuthErrorMessage("შეცდომა (HTTP 500)"), false);

  await withMockFetch(
    () => jsonResponse({ error: "საჭიროა 1C-ში შესვლა" }, 401),
    async () => {
      await assert.rejects(
        () => fetchWardPatients(SYNTHETIC_DEPT_ID),
        (err: unknown) => err instanceof ApiError && err.status === 401 && err.isAuthError === true
      );
    }
  );

  await withMockFetch(
    () => jsonResponse({ error: "Gateway Timeout" }, 504),
    async () => {
      await assert.rejects(
        () => fetchWardPatients(SYNTHETIC_DEPT_ID),
        (err: unknown) => err instanceof ApiError && err.status === 504 && err.isTimeout === true
      );
    }
  );

  await withMockFetch(
    () => Promise.reject(new TypeError("Failed to fetch")),
    async () => {
      await assert.rejects(
        () => fetchWardPatients(SYNTHETIC_DEPT_ID),
        (err: unknown) => err instanceof ApiError && err.status === 0 && err.isNetwork === true
      );
    }
  );
});

test("API client builds strictly relative api/... URLs with mode, refresh, and episodeHint", async () => {
  const urls: string[] = [];
  await withMockFetch(
    input => {
      urls.push(String(input));
      return jsonResponse({});
    },
    async () => {
      await fetchWardPatients(SYNTHETIC_DEPT_ID);
      await fetchWardPatients(SYNTHETIC_DEPT_ID, { refresh: false });
      await fetchWardPatients(SYNTHETIC_DEPT_ID, { refresh: true });

      await fetchPatientDocuments(SYNTHETIC_PATIENT_ID, SYNTHETIC_EPISODE_ID, undefined, { mode: "summary" });
      await fetchPatientDocuments(SYNTHETIC_PATIENT_ID, null, undefined, { mode: "full", refresh: true });

      await fetchPatientLabs(SYNTHETIC_PATIENT_ID, SYNTHETIC_EPISODE_ID, undefined, { mode: "summary" });
      await fetchPatientLabs(SYNTHETIC_PATIENT_ID, SYNTHETIC_EPISODE_ID, undefined, { mode: "summary", refresh: true });

      await fetchPatientEpisodes(SYNTHETIC_PATIENT_ID);
      await fetchPatientEpisodes(SYNTHETIC_PATIENT_ID, undefined, "all");
      await fetchPatientEpisodes(SYNTHETIC_PATIENT_ID, undefined, EMPTY_GUID);
      await fetchPatientEpisodes(SYNTHETIC_PATIENT_ID, undefined, SYNTHETIC_EPISODE_ID);
    }
  );

  for (const url of urls) {
    assert.ok(url.startsWith("api/"), `Expected relative api/ URL, got: ${url}`);
    assert.ok(!url.startsWith("/"), `URL must never start with '/': ${url}`);
  }

  assert.deepEqual(urls, [
    `api/wards/${SYNTHETIC_DEPT_ID}`,
    `api/wards/${SYNTHETIC_DEPT_ID}`,
    `api/wards/${SYNTHETIC_DEPT_ID}?refresh=1`,
    `api/patients/${SYNTHETIC_PATIENT_ID}/documents?episode=${SYNTHETIC_EPISODE_ID}&mode=summary`,
    `api/patients/${SYNTHETIC_PATIENT_ID}/documents?mode=full&refresh=1`,
    `api/patients/${SYNTHETIC_PATIENT_ID}/labs?episode=${SYNTHETIC_EPISODE_ID}&mode=summary`,
    `api/patients/${SYNTHETIC_PATIENT_ID}/labs?episode=${SYNTHETIC_EPISODE_ID}&mode=summary&refresh=1`,
    `api/patients/${SYNTHETIC_PATIENT_ID}/episodes`,
    `api/patients/${SYNTHETIC_PATIENT_ID}/episodes`,
    `api/patients/${SYNTHETIC_PATIENT_ID}/episodes`,
    `api/patients/${SYNTHETIC_PATIENT_ID}/episodes?episode=${SYNTHETIC_EPISODE_ID}`,
  ]);
});

test("buildC1LoginHref constructs depth-safe relative 1c-login URL preserving ?next= and returns null locally", () => {
  const rootHref = buildC1LoginHref("/1c/", "?ward=postop&patient=abc");
  assert.equal(rootHref, "../1c-login/?next=%2F1c%2F%3Fward%3Dpostop%26patient%3Dabc");
  assert.ok(!rootHref!.startsWith("/"));
  const resolvedRoot = new URL(rootHref!, "https://ramaz.ge/1c/?ward=postop&patient=abc");
  assert.equal(resolvedRoot.pathname, "/1c-login/");
  assert.equal(resolvedRoot.searchParams.get("next"), "/1c/?ward=postop&patient=abc");

  const deepHref = buildC1LoginHref("/1c/a/b", "?x=1");
  assert.equal(deepHref, "../../1c-login/?next=%2F1c%2Fa%2Fb%3Fx%3D1");
  assert.ok(!deepHref!.startsWith("/"));
  const resolvedDeep = new URL(deepHref!, "https://ramaz.ge/1c/a/b?x=1");
  assert.equal(resolvedDeep.pathname, "/1c-login/");
  assert.equal(resolvedDeep.searchParams.get("next"), "/1c/a/b?x=1");

  const bareHref = buildC1LoginHref("/1c", "?ward=angio");
  assert.equal(bareHref, "1c-login/?next=%2F1c%3Fward%3Dangio");
  assert.ok(!bareHref!.startsWith("/"));
  const resolvedBare = new URL(bareHref!, "https://ramaz.ge/1c?ward=angio");
  assert.equal(resolvedBare.pathname, "/1c-login/");
  assert.equal(resolvedBare.searchParams.get("next"), "/1c?ward=angio");

  assert.equal(buildC1LoginHref("/", ""), null);
  assert.equal(buildC1LoginHref("/index.html", "?ward=angio"), null);
  assert.equal(buildC1LoginHref("/1c-login/", ""), null);
});
