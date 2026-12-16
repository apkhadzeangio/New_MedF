import { useEffect, useState } from "react";
import { fetchLabPrintAssetsStatus, importLabPrintAssetsFile, type LabPrintAssetsStatus } from "../../api/client.ts";

const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();

/**
 * Lab stamp and lab technicians' facsimiles: which of the ones these sheets need are on the
 * server, and an upload of lab results saved from 1C (.mxl) that adds the missing ones.
 * Never printed.
 */
export function LabAssetsPanel({ performers, onChanged }: {
  /** Performers of the lab sheets about to be printed. */
  performers: readonly string[];
  /** Called after an upload so the sheets load the new images. */
  onChanged: () => void;
}) {
  const [status, setStatus] = useState<LabPrintAssetsStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchLabPrintAssetsStatus(ctrl.signal).then(setStatus).catch(() => setStatus({ stamp: false, facsimiles: [] }));
    return () => ctrl.abort();
  }, []);

  const have = new Set((status?.facsimiles ?? []).map(norm));
  const needed = [...new Set(performers.map(norm).filter(Boolean))];
  // Lab results whose performer 1C does not name print without a facsimile (nothing to upload).
  const unknownCount = performers.filter(p => !norm(p)).length;
  const missing = needed.filter(p => !have.has(p));
  const complete = Boolean(status?.stamp) && missing.length === 0;

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setMessage(null);
    const lines: string[] = [];
    for (const f of Array.from(files)) {
      try {
        const res = await importLabPrintAssetsFile(f);
        setStatus(res.status);
        for (const r of res.results) {
          lines.push(r.error ? `${r.name}: ${r.error}` : `${r.name}: ${[r.stamp ? "ბეჭედი" : "", r.facsimile ? `ხელმოწერა — ${r.facsimile}` : ""].filter(Boolean).join(", ")}`);
        }
      } catch (err) {
        lines.push(`${f.name}: ${err instanceof Error ? err.message : "ვერ აიტვირთა"}`);
      }
    }
    setMessage(lines.join("\n"));
    setBusy(false);
    onChanged();
  };

  if (!status) return null;
  return (
    <div className={`lab-assets-panel print-studio-no-print ${complete ? "is-complete" : "is-missing"}`} role="status">
      <strong>ლაბორატორიის ბეჭედი და ხელმოწერები</strong>
      {complete ? (
        <span> · ყველა ადგილზეა ✓</span>
      ) : (
        <div className="lab-assets-missing">
          ⚠ ბეჭდვამდე აკლია:{" "}
          {[!status.stamp ? "ლაბორატორიის ბეჭედი" : "", ...missing.map(p => `ხელმოწერა — ${p}`)].filter(Boolean).join("; ")}.
          <br />
          ატვირთეთ ამ ლაბორანტის 1C-დან შენახული ნებისმიერი ანალიზი (.mxl): ბეჭედი და ხელმოწერა სერვერზე შეინახება და ყველა ბეჭდვას გაჰყვება.
          (ატვირთვა მხოლოდ ადმინისტრატორს შეუძლია.)
        </div>
      )}
      <label className="lab-assets-upload">
        <input type="file" accept=".mxl" multiple disabled={busy} onChange={e => { void upload(e.target.files); e.target.value = ""; }} />
        {busy ? "იტვირთება…" : "1C-დან შენახული ანალიზის (.mxl) ატვირთვა"}
      </label>
      {unknownCount > 0 && (
        <div className="lab-assets-missing">
          {unknownCount} ანალიზს 1C-ში შემსრულებელი არ აქვს მითითებული: ის ბეჭდით, მაგრამ ხელმოწერის გარეშე დაიბეჭდება.
          ხელმოწერისთვის 1C-ში ანალიზს შემსრულებელი უნდა მიეთითოს.
        </div>
      )}
      {message && <pre className="lab-assets-result">{message}</pre>}
    </div>
  );
}
