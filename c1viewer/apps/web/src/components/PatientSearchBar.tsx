import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PatientSearchItem } from "@1c-to-1r/shared";
import { searchPatientsApi } from "../api/client.ts";
import { useDebouncedValue } from "../hooks/useDebouncedValue.ts";
import { useRead } from "../hooks/useRead.ts";
import { buildC1LoginHref, isAuthErrorMessage } from "./freshness.ts";

interface PatientSearchBarProps {
  recentPatients: PatientSearchItem[];
  onSelectPatient: (patient: PatientSearchItem) => void;
  disableSlashShortcut?: boolean;
}

export function PatientSearchBar({ recentPatients, onSelectPatient, disableSlashShortcut = false }: PatientSearchBarProps) {
  const input = useRef<HTMLInputElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState({ text: "" });
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  // Use a new object for every edit, including A -> B -> A during the delay.
  const debounced = useDebouncedValue(query, 200);
  const term = query.text.trim();
  const ready = debounced === query;
  const load = useCallback(async (signal: AbortSignal) => {
    const term = debounced.text.trim();
    const response = await searchPatientsApi(term, signal);
    if (response.query !== term) throw new Error("საძიებო ტექსტი შეიცვალა");
    return response;
  }, [debounced]);
  const result = useRead(load, !!term && ready && open);
  const options = term ? result.data?.items ?? [] : recentPatients;
  const expanded = open && (!!term || options.length > 0);
  const pending = term && (!ready || result.loading);
  const isAuthError = result.errorStatus === 401 || isAuthErrorMessage(result.error);
  const loginHref = isAuthError && typeof window !== "undefined"
    ? buildC1LoginHref(window.location.pathname, window.location.search)
    : null;

  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (document.querySelector('[aria-modal="true"]')) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
        setOpen(true);
        return;
      }
      if (disableSlashShortcut) return;
      const target = e.target as HTMLElement | null;
      const isSlash = e.key === "/" || (!e.shiftKey && e.code === "Slash");
      if (!isSlash || e.altKey || e.ctrlKey || e.metaKey || target?.isContentEditable ||
          target?.matches("input, textarea, select")) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
      setOpen(true);
    }
    function outside(e: PointerEvent) {
      if (!container.current?.contains(e.target as Node)) setOpen(false);
    }
    window.addEventListener("keydown", shortcut);
    document.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("keydown", shortcut);
      document.removeEventListener("pointerdown", outside);
    };
  }, [disableSlashShortcut]);

  useEffect(() => {
    if (expanded) document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [expanded, index]);

  function edit(text: string) {
    setQuery({ text });
    setIndex(0);
    setOpen(true);
  }

  function select(item: PatientSearchItem) {
    if (!options.includes(item) || !expanded) return;
    setOpen(false);
    setQuery({ text: "" });
    setIndex(0);
    input.current?.blur();
    onSelectPatient(item);
  }

  function handleKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      input.current?.blur();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
    e.preventDefault();
    if (!open) { setOpen(true); return; }
    if (!options.length) return;
    if (e.key === "Enter") {
      if (options[index]) select(options[index]);
    } else {
      setIndex(i => (i + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    }
  }

  return (
    <div className="search-wrap" ref={container} onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }}>
      <div className="search-input-box">
        <span className="search-icon" aria-hidden="true">⌕</span>
        <input className="search-input" ref={input} type="search" role="combobox" autoComplete="off"
          aria-label="ყველა პაციენტის ძებნა" aria-expanded={expanded} aria-autocomplete="list"
          aria-controls={expanded ? listId : undefined}
          aria-activedescendant={expanded && options[index] ? `${listId}-${index}` : undefined}
          placeholder="ყველა პაციენტი · გვარი ან ისტორიის №"
          value={query.text} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
          onChange={e => edit(e.target.value)} onKeyDown={handleKey} />
        {query.text ? (
          <button className="search-clear-btn" type="button" aria-label="ძებნის გასუფთავება"
            onClick={() => { edit(""); input.current?.focus(); }}>✕</button>
        ) : <kbd className="search-shortcut-hint">{disableSlashShortcut ? "Ctrl+K" : "/"}</kbd>}
      </div>
      {expanded && (
        <div className="search-dropdown">
          <div className="search-dropdown-header" role="status">
            {!term ? "ბოლო ნანახი პაციენტები" : pending ? "იძებნება…" : result.error
              ? isAuthError
                ? loginHref
                  ? <a className="btn-error-primary" href={loginHref} onMouseDown={e => e.preventDefault()}>🔒 სესია ამოიწურა · 1C-ში შესვლა</a>
                  : <button type="button" className="btn-error-primary" onMouseDown={e => e.preventDefault()} onClick={() => window.location.reload()}>🔒 სესია ამოიწურა · გვერდის განახლება</button>
                : <button type="button" className="secondary-action-btn" onMouseDown={e => e.preventDefault()} onClick={result.retry}>ძებნა ვერ შესრულდა · ხელახლა ცდა</button>
              : options.length ? `ნაპოვნია ${options.length}` : "პაციენტი ვერ მოიძებნა"}
          </div>
          <ul role="listbox" aria-label="პაციენტები" className="search-list" id={listId}>
            {options.map((item, i) => (
              <li key={item.id} id={`${listId}-${i}`} role="option" aria-selected={index === i}
                className={`search-item ${i === index ? "is-active" : ""}`}
                onMouseDown={e => e.preventDefault()} onMouseEnter={() => setIndex(i)}
                onClick={() => select(item)}>
                <div className="search-item-name">{item.fullName}</div>
                <div className="search-item-cards">
                  {!item.cards.length && <span className="card-pill is-muted">ბარათის გარეშე</span>}
                  {item.cards.slice(0, 4).map(c => (
                    <span key={c.id} className={`card-pill ${c.isOpen ? c.isStationary ? "is-open-stat" : "is-open" : ""}`}>
                      {c.isOpen ? "● " : ""}{c.number} · {c.type}
                    </span>
                  ))}
                  {item.cards.length > 4 && <span className="card-pill is-muted">+{item.cards.length - 4}</span>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
