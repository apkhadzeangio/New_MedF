import test from "node:test";
import assert from "node:assert/strict";
import {
  ODataClient,
  ReadOnlyViolationError,
  extractSafeEntityName,
  type ODataLogEntry,
} from "./odataClient.ts";

test("ODataClient blocks all non-GET methods with ReadOnlyViolationError", async () => {
  let networkCalled = false;
  const client = new ODataClient({
    baseUrl: "http://127.0.0.1/md_angio_01/odata/standard.odata/",
    username: "u",
    password: "p",
    fetchImpl: async () => {
      networkCalled = true;
      return new Response("{}");
    },
  });

  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    await assert.rejects(
      () => client.executeRaw(method, "Catalog_Картотека"),
      ReadOnlyViolationError
    );
  }
  assert.equal(networkCalled, false);
});

test("ODataClient reuses IBSession: start cookie, caps concurrency <=3, retries once, and logs without PII", async () => {
  const seenHeaders: Array<{ url: string; ibsession: string | null; cookie: string | null }> = [];
  const infoLogs: ODataLogEntry[] = [];
  const warnLogs: ODataLogEntry[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let failNextOnce = false;

  const client = new ODataClient({
    baseUrl: "http://127.0.0.1/odata/standard.odata/",
    username: "u",
    password: "p",
    maxConcurrency: 10, // should be hard-capped to 3!
    slowThresholdMs: 30,
    logger: {
      info: meta => infoLogs.push(meta),
      warn: meta => warnLogs.push(meta),
      error: () => {},
    },
    fetchImpl: async (input, init) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {
        const hdrs = new Headers(init?.headers);
        const url = String(input);
        seenHeaders.push({
          url,
          ibsession: hdrs.get("IBSession"),
          cookie: hdrs.get("Cookie"),
        });

        await new Promise(r => setTimeout(r, url.includes("SlowEntity") ? 45 : 8));

        if (hdrs.get("IBSession") === "start") {
          return new Response(JSON.stringify({ value: [{ Ref_Key: "1" }] }), {
            status: 200,
            headers: { "Set-Cookie": "ibsession=sess-abc-123; Path=/; HttpOnly" },
          });
        }

        if (failNextOnce) {
          failNextOnce = false;
          return new Response("Gateway error", { status: 502 });
        }

        return new Response(JSON.stringify({ value: [{ Ref_Key: "a" }, { Ref_Key: "b" }] }), {
          status: 200,
        });
      } finally {
        inFlight--;
      }
    },
  });

  // Fire 7 parallel requests -> peak concurrency MUST be <= 3, IBSession: start MUST fire once
  await Promise.all(
    Array.from({ length: 7 }, (_, i) =>
      client.getCollection(`Catalog_Test_${i}`, {
        filter: "Пациент_Key eq guid'secret-patient-guid'",
      })
    )
  );

  assert.ok(maxInFlight <= 3, `Expected maxInFlight <= 3, got ${maxInFlight}`);
  assert.equal(seenHeaders[0]?.ibsession, "start");
  for (const h of seenHeaders.slice(1)) {
    assert.equal(h.ibsession, null);
    assert.equal(h.cookie, "ibsession=sess-abc-123");
  }

  // Test retry=1 on transient 502 + slow (>30ms) warning log + PII stripping
  failNextOnce = true;
  const rows = await client.getCollection("SlowEntity", {
    filter: "Description eq 'პაციენტის საიდუმლო სახელი'",
  });
  assert.equal(rows.length, 2);
  assert.ok(warnLogs.some(l => l.entity === "SlowEntity" && l.slow && l.recordCount === 2));

  // Verify zero PII in all log entries
  const allLoggedJson = JSON.stringify([...infoLogs, ...warnLogs]);
  assert.ok(!allLoggedJson.includes("secret-patient-guid"));
  assert.ok(!allLoggedJson.includes("საიდუმლო"));
  assert.equal(
    extractSafeEntityName("Catalog_CDAДокументы(guid'1234-5678')?$format=json"),
    "Catalog_CDAДокументы"
  );
});
