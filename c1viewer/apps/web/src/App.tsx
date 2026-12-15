import { useEffect, useRef, useState } from "react";
import { ANGIOLOGY_DEPARTMENT_ID, POSTOP_ICU_DEPARTMENT_ID, TARGET_WARD_DEPARTMENTS, type BffHealthResponse, type PatientSearchItem } from "@1c-to-1r/shared";
import { clearLocalPatientData, fetchHealth, loadRecentPatients, saveRecentPatient } from "./api/client.ts";

// Behind ramaz.ge/1c/ the site offers a 1C sign-out at /1c-logout/; running locally (:3001) there is none.
const SITE_LOGOUT = window.location.pathname.startsWith("/1c/") ? "../1c-logout/" : null;
import { PatientSearchBar } from "./components/PatientSearchBar.tsx";
import { PatientScreen, type PatientTarget } from "./components/PatientScreen.tsx";
import type { WardView } from "./hooks/useWardViewState.ts";
import { WardScreen } from "./components/WardScreen.tsx";

function readRoute() {
  const params = new URLSearchParams(window.location.search);
  const ward = params.get("ward");
  const departmentId = ward === "postop" || ward === POSTOP_ICU_DEPARTMENT_ID
    ? POSTOP_ICU_DEPARTMENT_ID : ANGIOLOGY_DEPARTMENT_ID;
  return { departmentId, patientId: params.get("patient")?.trim().toLowerCase() || null, entry: history.state?.c1Entry as string | undefined };
}

type Visit = { patientId: string; departmentId: string; fromWard: boolean; target: PatientTarget };

export function App() {
  const [route, setRoute] = useState(readRoute);
  const wardViews = useRef(new Map<string, WardView>());
  const visits = useRef(new Map<string, Visit>());
  const [recent, setRecent] = useState(loadRecentPatients);
  const [health, setHealth] = useState<BffHealthResponse["status"] | null>(null);
  const [counts, setCounts] = useState<BffHealthResponse["counts"]>();
  const { patientId, departmentId, entry } = route;
  const saved = entry ? visits.current.get(entry) : undefined;
  const visit = saved?.patientId === patientId && saved.departmentId === departmentId ? saved : undefined;

  useEffect(() => {
    const ctrl = new AbortController();
    let timer: number;
    async function check() {
      const response = await fetchHealth(ctrl.signal).catch(() => null);
      const status = response?.status ?? "error";
      if (ctrl.signal.aborted) return;
      setHealth(status);
      setCounts(response?.counts);
      if (status !== "ready") timer = window.setTimeout(check, status === "warming" ? 2000 : 10000);
    }
    void check();
    const scrollMode = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const onPop = () => setRoute(readRoute());
    window.addEventListener("popstate", onPop);
    return () => {
      history.scrollRestoration = scrollMode;
      window.removeEventListener("popstate", onPop);
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, []);

  function openPatient(item: PatientSearchItem, target: PatientTarget = {}) {
    const key = crypto.getRandomValues(new Uint32Array(4)).join("-");
    const nextTarget: PatientTarget = { ...target, knownName: target.knownName ?? item.fullName };
    visits.current.set(key, { patientId: item.id, departmentId, fromWard: !patientId, target: nextTarget });
    const url = new URL(window.location.href);
    url.searchParams.set("patient", item.id);
    window.history.pushState({ c1Entry: key }, "", url);
    setRoute(readRoute());
  }

  function openWard(id: string) {
    if (!patientId && id === departmentId) return;
    if (id === departmentId && visit?.fromWard) {
      window.history.back();
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("patient");
    url.searchParams.set("ward", id === POSTOP_ICU_DEPARTMENT_ID ? "postop" : "angio");
    window.history.pushState({}, "", url);
    setRoute(readRoute());
  }

  return (
    <div className="app-layout">
      <a className="skip-link" href="#main-content">ძირითად შინაარსზე გადასვლა</a>
      <header className="topbar">
        <div className="topbar-brand">
          <button type="button" className="brand-btn" onClick={() => openWard(departmentId)} aria-label="განყოფილების სია">
            <span className="brand-dot" />1C
          </button>
          <span className="readonly-badge">მხოლოდ კითხვა</span>
          <nav className="topbar-ward-nav" aria-label="განყოფილებები">
            {TARGET_WARD_DEPARTMENTS.map(d => (
              <button key={d.id} type="button" aria-pressed={departmentId === d.id}
                className={`topbar-ward-btn ${departmentId === d.id ? "is-active" : ""}`}
                onClick={() => openWard(d.id)}>{d.shortName}</button>
            ))}
          </nav>
        </div>
        <div className="topbar-search">
          <PatientSearchBar recentPatients={recent} onSelectPatient={openPatient} disableSlashShortcut={!patientId} />
        </div>
        <div className="topbar-status" role="status" aria-live="polite">
          {health === "ready" ? <details className="system-health">
              <summary className="cache-indicator is-ready">● ბაზა მზადაა</summary>
              {counts && <div>სისტემის მდგომარეობა · {counts.patients} პაციენტი · {counts.cards} ისტორია</div>}
            </details>
            : health === "error" ? <span className="cache-indicator is-warming">კავშირი ვერ დამყარდა</span>
            : <span className="cache-indicator is-warming">იტვირთება…</span>}
          {SITE_LOGOUT && <a className="topbar-logout" href={SITE_LOGOUT} onClick={() => clearLocalPatientData()}
            title="1C-დან გასვლა — ბოლოს ნანახი პაციენტები და დრაფტები ამ კომპიუტერიდან წაიშლება">გასვლა</a>}
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="main-container">
        {patientId ? (
          <PatientScreen key={`${patientId}:${entry ?? "direct"}`} patientId={patientId}
            initial={visit?.target ?? (entry ? { episodeId: null } : {})}
            onBack={() => openWard(departmentId)}
            onPick={id => { if (visit) visit.target = { ...visit.target, episodeId: id }; }}
            onPatientLoaded={item => setRecent(saveRecentPatient(item))} />
        ) : (
          <WardScreen key={departmentId} departmentId={departmentId} memory={wardViews.current} onSelectPatient={openPatient} />
        )}
      </main>
    </div>
  );
}
