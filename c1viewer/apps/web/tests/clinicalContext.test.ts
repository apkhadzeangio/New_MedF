import test from "node:test";
import assert from "node:assert/strict";
import { resolveEpisode } from "../src/components/episodeSelection.ts";
import { forEpisode } from "../src/hooks/useRead.ts";

const histories = { defaultEpisodeId: "A", episodes: [{ id: "A" }, { id: "B" }] };
test("a requested history wins over the default only after the list arrives", () => {
  assert.equal(resolveEpisode(null, "B"), null);
  assert.equal(resolveEpisode(histories, "B"), "B");
  assert.equal(resolveEpisode(histories, undefined), "A");
  assert.equal(resolveEpisode(histories, "all"), "all");
  assert.equal(resolveEpisode(histories, "A"), "A");
});
test("a missing ward history cannot silently open a different admission or every admission", () => {
  for (const id of [null, "", "C"]) {
    assert.equal(resolveEpisode(histories, id), null);
    assert.equal(resolveEpisode({ episodes: [] }, id), null);
  }
  assert.equal(resolveEpisode({ episodes: [] }, undefined), "all");
});
test("a response from a different patient or history cannot populate the current panel", async () => {
  const request = Promise.resolve({ patientId: "p", episodeId: "A" });
  await assert.rejects(forEpisode(request, "q", "A"));
  await assert.rejects(forEpisode(request, "p", "B"));
  await assert.rejects(forEpisode(request, "p", null));
  assert.equal(await forEpisode(request, "p", "A"), await request);
});
