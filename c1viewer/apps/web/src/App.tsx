import React, { useEffect, useState } from "react";
import {
  ANGIOLOGY_DEPARTMENT_ID,
  POSTOP_ICU_DEPARTMENT_ID,
  TARGET_WARD_DEPARTMENTS,
  type BffHealthResponse,
  type PatientSearchItem,
} from "@1c-to-1r/shared";
import {
  fetchHealth,
  loadRecentPatients,
  saveRecentPatient,
} from "./api/client.ts";
import { PatientSearchBar } from "./components/PatientSearchBar.tsx";
import { PatientScreen } from "./components/PatientScreen.tsx";
import { WardScreen } from "./components/WardScreen.tsx";

function resolveInitialWardId(): string {
  const params = new URLSearchParams(window.location.search);
  const w = params.get("ward");
  if (w === "postop" || w === POSTOP_ICU_DEPARTMENT_ID) {
    return POSTOP_ICU_DEPARTMENT_ID;
  }
  return ANGIOLOGY_DEPARTMENT_ID;
}

function wardSlug(deptId: string): string {
  return deptId === POSTOP_ICU_DEPARTMENT_ID ? "postop" : "angio";
}

export function App() {
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(
    () => {
      const params = new URLSearchParams(window.location.search);
      return params.get("patient");
    }
  );
  const [selectedWardId, setSelectedWardId] = useState<string>(
    resolveInitialWardId
  );
  const [recentPatients, setRecentPatients] = useState<PatientSearchItem[]>(() =>
    loadRecentPatients()
  );
  const [health, setHealth] = useState<BffHealthResponse | null>(null);

  // Poll BFF health until cache is ready
  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    async function check() {
      try {
        const h = await fetchHealth();
        if (!active) return;
        setHealth(h);
        if (h.status === "warming") {
          timer = window.setTimeout(check, 2000);
        }
      } catch {
        if (!active) return;
        timer = window.setTimeout(check, 3000);
      }
    }
    check();

    return () => {
      active = false;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  // Sync URL query `?patient=<guid>&ward=angio|postop` for browser Back/Forward support
  useEffect(() => {
    function onPopState() {
      const params = new URLSearchParams(window.location.search);
      setSelectedPatientId(params.get("patient"));
      setSelectedWardId(resolveInitialWardId());
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function openPatient(item: PatientSearchItem) {
    setSelectedPatientId(item.id);
    setRecentPatients(saveRecentPatient(item));
    const url = new URL(window.location.href);
    url.searchParams.set("patient", item.id);
    window.history.pushState({}, "", url);
  }

  function openWard(departmentId: string) {
    setSelectedWardId(departmentId);
    setSelectedPatientId(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("patient");
    url.searchParams.set("ward", wardSlug(departmentId));
    window.history.pushState({}, "", url);
  }

  const activeWardMeta =
    TARGET_WARD_DEPARTMENTS.find(d => d.id === selectedWardId) ??
    TARGET_WARD_DEPARTMENTS[0];

  return (
    <div className="app-layout">
      <header className="topbar">
        <div className="topbar-brand">
          <button
            type="button"
            className="brand-btn"
            onClick={() => openWard(selectedWardId)}
            title="განყოფილების სიაზე დაბრუნება"
          >
            <span className="brand-dot" />
            <span className="brand-title">პაციენტის ერთიანი ეკრანი</span>
          </button>
          <span className="readonly-badge" title="1C-ში ჩაწერა გამორთულია">
            მხოლოდ კითხვა
          </span>

          <nav
            className="topbar-ward-nav"
            aria-label="განყოფილებები (ანგიოლოგია და პოსტოპერაციული)"
          >
            {TARGET_WARD_DEPARTMENTS.map(dept => {
              const isActive =
                !selectedPatientId && selectedWardId === dept.id;
              return (
                <button
                  key={dept.id}
                  type="button"
                  className={`topbar-ward-btn ${isActive ? "is-active" : ""}`}
                  onClick={() => openWard(dept.id)}
                >
                  {dept.shortName}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="topbar-search">
          <PatientSearchBar
            recentPatients={recentPatients}
            onSelectPatient={openPatient}
            autoFocus={!selectedPatientId}
          />
        </div>

        <div className="topbar-status">
          {health?.status === "ready" ? (
            <span
              className="cache-indicator is-ready"
              title={`ქეშშია ${health.counts.patients.toLocaleString("ka-GE")} პაციენტი და ${health.counts.cards.toLocaleString("ka-GE")} ისტორია`}
            >
              ● ბაზა მზადაა ({health.counts.patients.toLocaleString("ka-GE")})
            </span>
          ) : (
            <span className="cache-indicator is-warming">
              ◌ ქეში იტვირთება…
            </span>
          )}
        </div>
      </header>

      <main className="main-container">
        {selectedPatientId ? (
          <div className="patient-with-back-wrap">
            <div className="back-to-ward-bar">
              <button
                type="button"
                className="back-to-ward-btn"
                onClick={() => openWard(selectedWardId)}
              >
                ← განყოფილება: <b>{activeWardMeta.name}</b>
              </button>
            </div>
            <PatientScreen
              patientId={selectedPatientId}
              onPatientLoaded={summary =>
                setRecentPatients(saveRecentPatient(summary))
              }
            />
          </div>
        ) : (
          <WardScreen
            departmentId={selectedWardId}
            onChangeDepartment={openWard}
            onSelectPatient={openPatient}
            recentPatients={recentPatients}
          />
        )}
      </main>
    </div>
  );
}
