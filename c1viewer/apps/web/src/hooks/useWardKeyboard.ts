import { useEffect, type RefObject } from "react";
import type { WardPatientItem } from "@1c-to-1r/shared";
import { moveWardSelection } from "../components/wardFilters.ts";

interface UseWardKeyboardParams {
  visibleKeys: string[];
  visiblePatients: WardPatientItem[];
  wardKey: (p: WardPatientItem) => string;
  rowDomId: (key: string) => string;
  selectedKey: string | null;
  setSelectedKey: (key: string | null) => void;
  selectedViaArrows: RefObject<boolean>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  expanded: boolean;
  closeExpanded: () => void;
  roomsOpen: boolean;
  closeRooms: () => void;
  filterText: string;
  clearFilterText: () => void;
  hasActiveFilters: boolean;
  resetFilters: () => void;
  onOpenPatient: (p: WardPatientItem, key: string) => void;
  enabled?: boolean;
}

export function useWardKeyboard(opts: UseWardKeyboardParams) {
  const {
    visibleKeys, visiblePatients, wardKey, rowDomId, selectedKey, setSelectedKey,
    selectedViaArrows, searchInputRef, expanded, closeExpanded, roomsOpen, closeRooms,
    filterText, clearFilterText, hasActiveFilters, resetFilters, onOpenPatient, enabled = true,
  } = opts;

  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".search-wrap")) return;
      const inWardSearch = target === searchInputRef.current;
      const inInput = Boolean(target?.isContentEditable || target?.matches("input, textarea, select"));

      const isSlash = e.key === "/" || (!e.shiftKey && e.code === "Slash");
      if (!inInput && !e.altKey && !e.ctrlKey && !e.metaKey && isSlash) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if ((!inInput || inWardSearch) && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        if (!visibleKeys.length) return;
        e.preventDefault();
        const next = moveWardSelection(visibleKeys, selectedKey, e.key === "ArrowDown" ? 1 : -1);
        selectedViaArrows.current = true;
        setSelectedKey(next);
        if (next) document.getElementById(rowDomId(next))?.scrollIntoView({ block: "nearest" });
        return;
      }

      if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        if (!inWardSearch && target?.closest("button, a, select, textarea, input")) return;
        let match: WardPatientItem | undefined;
        if (inWardSearch) {
          if (selectedViaArrows.current && selectedKey) match = visiblePatients.find(p => wardKey(p) === selectedKey);
          else if (visiblePatients.length === 1) match = visiblePatients[0];
        } else if (selectedKey) {
          match = visiblePatients.find(p => wardKey(p) === selectedKey);
        }
        if (match) {
          e.preventDefault();
          onOpenPatient(match, wardKey(match));
        }
        return;
      }

      if (e.key === "Escape") {
        if (expanded) { e.preventDefault(); closeExpanded(); }
        else if (roomsOpen) { e.preventDefault(); closeRooms(); }
        else if (filterText) { e.preventDefault(); clearFilterText(); selectedViaArrows.current = false; }
        else if (selectedKey || inWardSearch) {
          e.preventDefault();
          setSelectedKey(null);
          selectedViaArrows.current = false;
          searchInputRef.current?.blur();
        } else if (hasActiveFilters) {
          e.preventDefault();
          resetFilters();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    visibleKeys, visiblePatients, wardKey, rowDomId, selectedKey, setSelectedKey,
    selectedViaArrows, searchInputRef, expanded, closeExpanded, roomsOpen, closeRooms,
    filterText, clearFilterText, hasActiveFilters, resetFilters, onOpenPatient, enabled,
  ]);
}
