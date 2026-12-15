import assert from "node:assert/strict";
import test from "node:test";
import { clearLocalPatientData } from "../src/api/client.ts";

function memoryStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => { data.delete(k); },
    data,
  };
}

test("sign-out forgets only this screen's patient data", () => {
  const s = memoryStorage({
    "1c-1r:recent-patients:v1": "[{\"id\":\"p1\"}]",
    "1c-1r:preset-draft:v1:ep-7": "{}",
    "site-other-setting": "keep",
  });
  clearLocalPatientData(s);
  assert.deepEqual([...s.data.keys()], ["site-other-setting"]);
});
