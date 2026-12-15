import test from "node:test";
import assert from "node:assert/strict";
import {
  ANGIOLOGY_DEPARTMENT_ID,
  type PatientDocumentsResponse,
  type PatientEpisodesResponse,
  type PatientHeaderResponse,
  type PatientLabsResponse,
  type WardListResponse,
} from "@1c-to-1r/shared";
import { createPerformanceHarness, guid, TEST_IDS } from "./performanceHarness.ts";

test("Ward: concurrent ?refresh=1 shares 1 live OData sequence, and 75s cache serves fromCache=true with 0 OData calls", async () => {
  const h = await createPerformanceHarness({ sliceLastDelayMs: 25 });
  try {
    const [r1, r2, r3] = await Promise.all([
      h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` }),
      h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` }),
      h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` }),
    ]);
    assert.equal(r1.statusCode, 200);
    assert.equal(r2.statusCode, 200);
    assert.equal(r3.statusCode, 200);
    const sliceCalls = h.calls.filter(c => c.entity.includes("ДвижениеПациентовВСтационаре"));
    assert.equal(sliceCalls.length, 1, "3 concurrent ?refresh=1 requests must share ONE live OData fetch");
    assert.equal((r1.json() as WardListResponse).fromCache, false);

    // 60s later (< 75s TTL): refresh=false serves from BFF memory cache with 0 OData GETs
    h.calls.length = 0;
    h.advanceMs(60_000);
    const cachedRes = await h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}` });
    assert.equal(cachedRes.statusCode, 200);
    assert.equal((cachedRes.json() as WardListResponse).fromCache, true);
    assert.equal(h.calls.length, 0, "Cache hit within 75s TTL must issue 0 OData calls");

    // Manual refresh=1 forces live fetch with fromCache=false
    const forcedRes = await h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}?refresh=1` });
    assert.equal((forcedRes.json() as WardListResponse).fromCache, false);
    assert.ok(h.calls.length > 0);
  } finally {
    await h.app.close();
  }
});

test("Documents: mode=summary skips СтатусыУслуг & untemplated follow-ups, preserves POD-10 operation protocol, and caches 30s", async () => {
  const h = await createPerformanceHarness();
  try {
    const res = await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}&mode=summary`,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as PatientDocumentsResponse;

    assert.equal(h.calls.filter(c => c.entity === "InformationRegister_СтатусыУслуг").length, 0);
    const medCalls = h.calls.filter(c => c.entity === "Document_МедицинскийДокумент");
    assert.equal(medCalls.length, 1, "Summary mode must issue exactly 1 compact Document_МедицинскийДокумент GET");
    assert.ok(!medCalls[0]!.select.includes("НазначенныеУслуги"), "Summary mode must drop НазначенныеУслуги");
    assert.ok(!medCalls[0]!.url.includes("$top="), "Summary mode must NOT use $top");

    assert.equal(body.summaryOnly, true);
    assert.equal(body.totalCount, 23); // 14 visible clinical docs + 9 active lab docs (1 hidden + 1 deleted excluded)
    assert.ok(body.fetchedAt);
    assert.ok(
      body.documents.some(d => d.id === TEST_IDS.POD10_OP && d.category === "ოპერაცია და ანესთეზია"),
      "Old POD-10 operation protocol must survive summary filtering"
    );

    // Repeat within 30s hits cache (0 OData calls); ?refresh=1 bypasses cache
    h.calls.length = 0;
    const hit = await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}&mode=summary`,
    });
    assert.equal(hit.statusCode, 200);
    assert.equal(h.calls.length, 0);

    await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}&mode=summary&refresh=1`,
    });
    assert.equal(h.calls.length, 1);
  } finally {
    await h.app.close();
  }
});

test("Labs: mode=summary skips historical lab docs, handles DeletionMark=true fallback, preserves abnormal TSH, and sets isComplete=true on small episode", async () => {
  const h = await createPerformanceHarness();
  try {
    const res = await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P1}/labs?episode=${TEST_IDS.E1}&mode=summary`,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as PatientLabsResponse;

    assert.equal(body.summaryOnly, true);
    assert.equal(body.isComplete, false);
    assert.ok(body.fetchedAt);
    assert.equal(
      h.calls.filter(c => c.filter.includes("DeletionMark eq true")).length,
      0,
      "Must NOT issue separate deleted-docs GET"
    );

    const docCalls = h.calls.filter(c => c.entity === "Document_МедицинскийДокумент");
    const fetchedDocIds = new Set(
      docCalls.flatMap(c => [...c.filter.matchAll(/Ref_Key eq guid'([^']+)'/gi)].map(m => m[1]!.toLowerCase()))
    );
    // Pass1: {Day10(deleted), Day9, Day2(TSH)}, fallback pass2: {Day8(pinned prev)} -> 4 docs fetched; Days 1,3,4,5,6,7 skipped!
    assert.equal(fetchedDocIds.size, 4);
    assert.ok(!fetchedDocIds.has(guid("61000000", 1)) && !fetchedDocIds.has(guid("61000000", 5)));

    const creaPoints = body.points.filter(p => p.parameterId === TEST_IDS.P_CREA);
    assert.ok(!creaPoints.some(p => p.value === "999"), "Deleted Day-10 CREA must be excluded");
    assert.deepEqual(
      creaPoints.slice(-2).map(p => p.value),
      ["98", "99"],
      "Day-8 fallback must be fetched so pinned CREA retains both latest (99) and previous (98)"
    );
    const tsh = body.points.find(p => p.parameterId === TEST_IDS.P_TSH);
    assert.equal(tsh?.flag, "high", "Isolated Day-2 abnormal TSH must be preserved");

    // Verify clinical parity with mode=full on all 4 episode parameters' latest values & flags
    const fullRes = await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P1}/labs?episode=${TEST_IDS.E1}&mode=full`,
    });
    const fullBody = fullRes.json() as PatientLabsResponse;
    assert.equal(fullBody.summaryOnly, false);
    assert.equal(fullBody.isComplete, true);
    for (const pid of [TEST_IDS.P_CREA, TEST_IDS.P_HGB, TEST_IDS.P_CRP, TEST_IDS.P_TSH]) {
      const sumLatest = body.points.filter(p => p.parameterId === pid).at(-1);
      const fullLatest = fullBody.points.filter(p => p.parameterId === pid).at(-1);
      assert.equal(sumLatest?.value, fullLatest?.value, `Latest value mismatch on ${pid}`);
      assert.equal(sumLatest?.flag, fullLatest?.flag, `Latest flag mismatch on ${pid}`);
    }

    // Small 2-doc episode (P2/E2): all Recorders fetched -> isComplete: true, summaryOnly: false
    h.calls.length = 0;
    const smallRes = await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P2}/labs?episode=${TEST_IDS.E2}&mode=summary`,
    });
    const smallBody = smallRes.json() as PatientLabsResponse;
    assert.equal(smallBody.isComplete, true);
    assert.equal(smallBody.summaryOnly, false);

    // Opening full labs tab immediately after isComplete=true hits cache with 0 extra OData calls
    h.calls.length = 0;
    const fullAfterComplete = await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P2}/labs?episode=${TEST_IDS.E2}`,
    });
    assert.equal((fullAfterComplete.json() as PatientLabsResponse).points.length, 2);
    assert.equal(h.calls.length, 0);
  } finally {
    await h.app.close();
  }
});

test("Patients: shared demographicsCache skips ДанныеПациентов and ?episode= hint skips 5-card Document date-scan", async () => {
  const h = await createPerformanceHarness();
  try {
    await h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}` });
    h.calls.length = 0;

    const headerRes = await h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}` });
    assert.equal((headerRes.json() as PatientHeaderResponse).sex, "მ");
    assert.equal(h.calls.filter(c => c.entity === "InformationRegister_ДанныеПациентов_RecordType").length, 0);

    h.calls.length = 0;
    const epRes = await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P1}/episodes?episode=${TEST_IDS.E1}`,
    });
    assert.equal((epRes.json() as PatientEpisodesResponse).defaultEpisodeId, TEST_IDS.E1);
    assert.equal(
      h.calls.filter(c => c.entity === "Document_МедицинскийДокумент").length,
      0,
      "?episode= hint must skip 5-card Document date-scan"
    );

    h.calls.length = 0;
    await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P1}/episodes?episode=${TEST_IDS.E1}`,
    });
    assert.equal(h.calls.length, 0, "Repeat /episodes within 20s must serve from cache");

    // Non-matching episode hint must fall back to Document date-scan unchanged
    h.calls.length = 0;
    const unknownEp = guid("99999999", 99);
    const fallbackRes = await h.app.inject({
      method: "GET",
      url: `/api/patients/${TEST_IDS.P1}/episodes?episode=${unknownEp}`,
    });
    assert.equal((fallbackRes.json() as PatientEpisodesResponse).defaultEpisodeId, TEST_IDS.E1);
    assert.ok(
      h.calls.filter(c => c.entity === "Document_МедицинскийДокумент").length > 0,
      "Unmatched ?episode= hint must run existing Document date-scan"
    );
  } finally {
    await h.app.close();
  }
});

test("Morning-round BEFORE vs AFTER simulation (ward + 3 tabs × 5 min polling + 2 tab switches + patient Overview) reduces OData GETs >= 65%", async () => {
  // 3 browser tabs staggered by 20s polling every 60s across 5 min + 2 `← პალატა` returns (36s, 96s)
  const pollScheduleSec = [0, 20, 36, 40, 60, 80, 96, 100, 120, 140, 160, 180, 200, 220, 240, 260, 280];

  const runSimulation = async (optimized: boolean) => {
    const h = await createPerformanceHarness(
      optimized
        ? { wardTtlMs: 75_000, docsCacheTtlMs: 30_000, labsCacheTtlMs: 30_000, episodesCacheTtlMs: 20_000, shareDemographics: true }
        : { wardTtlMs: 15_000, docsCacheTtlMs: 0, labsCacheTtlMs: 0, episodesCacheTtlMs: 0, shareDemographics: false }
    );
    try {
      let prevSec = 0;
      for (const sec of pollScheduleSec) {
        h.advanceMs((sec - prevSec) * 1000);
        prevSec = sec;
        const r = await h.app.inject({ method: "GET", url: `/api/wards/${ANGIOLOGY_DEPARTMENT_ID}` });
        assert.equal(r.statusCode, 200);
      }
      const wardCalls = h.calls.length;

      // Open 1 patient on Overview from ward
      await Promise.all([
        h.app.inject({ method: "GET", url: `/api/patients/${TEST_IDS.P1}` }),
        h.app.inject({
          method: "GET",
          url: optimized
            ? `/api/patients/${TEST_IDS.P1}/episodes?episode=${TEST_IDS.E1}`
            : `/api/patients/${TEST_IDS.P1}/episodes`,
        }),
        h.app.inject({
          method: "GET",
          url: optimized
            ? `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}&mode=summary`
            : `/api/patients/${TEST_IDS.P1}/documents?episode=${TEST_IDS.E1}`,
        }),
        h.app.inject({
          method: "GET",
          url: optimized
            ? `/api/patients/${TEST_IDS.P1}/labs?episode=${TEST_IDS.E1}&mode=summary`
            : `/api/patients/${TEST_IDS.P1}/labs?episode=${TEST_IDS.E1}`,
        }),
      ]);
      return { totalCalls: h.calls.length, wardCalls, overviewCalls: h.calls.length - wardCalls };
    } finally {
      await h.app.close();
    }
  };

  const before = await runSimulation(false);
  const after = await runSimulation(true);
  const reductionPct = Number((((before.totalCalls - after.totalCalls) / before.totalCalls) * 100).toFixed(1));
  console.info(
    `[Perf] Morning-round OData GETs: BEFORE=${before.totalCalls} (ward=${before.wardCalls}, overview=${before.overviewCalls}) -> AFTER=${after.totalCalls} (ward=${after.wardCalls}, overview=${after.overviewCalls}) | reduction=${reductionPct}%`
  );
  assert.ok(reductionPct >= 65, `Expected >= 65% OData reduction, got ${reductionPct}%`);
  assert.ok(after.overviewCalls < before.overviewCalls, "Patient Overview OData calls must strictly decrease");
});
