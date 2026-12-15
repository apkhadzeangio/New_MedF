import React, { useEffect, useRef, useState } from "react";
import type { PatientSearchItem } from "@1c-to-1r/shared";
import { searchPatientsApi } from "../api/client.ts";
import { useDebouncedValue } from "../hooks/useDebouncedValue.ts";

interface PatientSearchBarProps {
  recentPatients: PatientSearchItem[];
  onSelectPatient: (patient: PatientSearchItem) => void;
  autoFocus?: boolean;
}

export function PatientSearchBar({
  recentPatients,
  onSelectPatient,
  autoFocus = false,
}: PatientSearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, 200);

  const [results, setResults] = useState<PatientSearchItem[]>([]);
  const [tookMs, setTookMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  // Global `/` shortcut to focus search (§7)
  useEffect(() => {
    function handleGlobalKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (e.key === "/" && !isInput) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setIsOpen(true);
      }
    }
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Debounced search call (200ms)
  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (!trimmed) {
      setResults([]);
      setTookMs(null);
      setError(null);
      setLoading(false);
      setActiveIndex(0);
      return;
    }

    const ctrl = new AbortController();
    setLoading(true);
    setError(null);

    searchPatientsApi(trimmed, ctrl.signal)
      .then(res => {
        setResults(res.items);
        setTookMs(res.tookMs);
        setActiveIndex(0);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "ძებნის შეცდომა");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });

    return () => ctrl.abort();
  }, [debouncedQuery]);

  const displayedList = query.trim() ? results : recentPatients;
  const showingRecent = !query.trim() && recentPatients.length > 0;

  function chooseItem(item: PatientSearchItem) {
    setIsOpen(false);
    setQuery("");
    onSelectPatient(item);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      setIsOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (!isOpen && (e.key === "ArrowDown" || e.key === "Enter")) {
      setIsOpen(true);
      return;
    }
    if (displayedList.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex(prev => (prev + 1) % displayedList.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex(
        prev => (prev - 1 + displayedList.length) % displayedList.length
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = displayedList[activeIndex];
      if (target) chooseItem(target);
    }
  }

  return (
    <div className="search-wrap" ref={containerRef}>
      <div className="search-input-box">
        <span className="search-icon" aria-hidden="true">
          ⌕
        </span>
        <input
          ref={inputRef}
          type="search"
          className="search-input"
          value={query}
          autoFocus={autoFocus}
          placeholder="პაციენტის ძებნა — გვარი, სახელი ან ისტორიის ნომერი (A 123/26, 123/26, 123)…"
          aria-label="პაციენტის ძებნა"
          onFocus={() => setIsOpen(true)}
          onChange={e => {
            setQuery(e.target.value);
            setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
        {query ? (
          <button
            type="button"
            className="search-clear-btn"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            aria-label="ძებნის გასუფთავება"
          >
            ✕
          </button>
        ) : (
          <kbd className="search-shortcut-hint" title="ძებნაზე გადასვლა: /">
            /
          </kbd>
        )}
      </div>

      {isOpen && (query.trim().length > 0 || showingRecent) && (
        <div className="search-dropdown" role="listbox">
          <div className="search-dropdown-header">
            {showingRecent ? (
              <span>ბოლო ნანახი პაციენტები ({recentPatients.length})</span>
            ) : loading ? (
              <span>იძებნება…</span>
            ) : error ? (
              <span className="text-danger">{error}</span>
            ) : (
              <span>
                ნაპოვნია: <b>{results.length}</b>
                {tookMs !== null ? ` (${tookMs} მწ)` : ""}
              </span>
            )}
          </div>

          {!loading && !error && displayedList.length === 0 && (
            <div className="search-empty">
              მოთხოვნით „{query.trim()}“ პაციენტი ვერ მოიძებნა
            </div>
          )}

          <ul className="search-list">
            {displayedList.map((item, idx) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={`search-item ${idx === activeIndex ? "is-active" : ""}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => chooseItem(item)}
                >
                  <div className="search-item-name">{item.fullName}</div>
                  <div className="search-item-cards">
                    {item.cards.length === 0 ? (
                      <span className="card-pill is-muted">ბარათის გარეშე</span>
                    ) : (
                      item.cards.slice(0, 4).map(c => (
                        <span
                          key={c.id}
                          className={`card-pill ${
                            c.isOpen && c.isStationary
                              ? "is-open-stat"
                              : c.isOpen
                                ? "is-open"
                                : ""
                          }`}
                        >
                          {c.isOpen ? "● " : ""}
                          {c.number} · {c.type}
                        </span>
                      ))
                    )}
                    {item.cards.length > 4 && (
                      <span className="card-pill is-muted">
                        +{item.cards.length - 4}
                      </span>
                    )}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
