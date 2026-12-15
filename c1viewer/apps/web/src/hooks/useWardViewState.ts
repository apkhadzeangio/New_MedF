import { useCallback, useLayoutEffect, useRef, useState } from "react";

type Scope = "in-room" | "pre-op" | "all";
export interface WardView {
  scope: Scope;
  room: string;
  filter: string;
  scrollY: number;
  anchor?: string;
}

export function useWardViewState(departmentId: string, memory: Map<string, WardView>, loaded: boolean) {
  const [initial] = useState(() => memory.get(departmentId));
  const [roomScope, setRoomScope] = useState<Scope>(initial?.scope ?? "in-room");
  const [selectedRoom, setSelectedRoom] = useState(initial?.room ?? "ALL");
  const [filterText, setFilterText] = useState(initial?.filter ?? "");
  const [notice, setNotice] = useState("");
  const anchor = useRef(initial?.anchor);
  const restored = useRef(false);
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  useLayoutEffect(() => {
    if (!loaded || restored.current) return;
    restored.current = true;
    if (!initial) return;
    window.scrollTo(0, initial.scrollY);
    if (!initial.anchor) return;
    const button = buttons.current.get(initial.anchor);
    if (!button) {
      setNotice("არჩეული პაციენტი ამ სიაში აღარ არის.");
      anchor.current = undefined;
      return;
    }
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: "nearest" });
  }, [loaded, initial]);

  const remember = useCallback(() => {
    memory.set(departmentId, { scope: roomScope, room: selectedRoom, filter: filterText,
      scrollY: window.scrollY, anchor: anchor.current });
  }, [departmentId, memory, roomScope, selectedRoom, filterText]);
  useLayoutEffect(() => {
    remember();
    const track = () => remember();
    window.addEventListener("scroll", track, { passive: true });
    return () => window.removeEventListener("scroll", track);
  }, [remember]);

  return { roomScope, setRoomScope, selectedRoom, setSelectedRoom, filterText, setFilterText,
    notice, setNotice, buttons, mark: (key: string) => { anchor.current = key; remember(); } };
}
