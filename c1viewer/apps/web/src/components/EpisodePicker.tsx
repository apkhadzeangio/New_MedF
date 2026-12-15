import type { EpisodeSummary } from "@1c-to-1r/shared";

interface EpisodePickerProps {
  episodes: EpisodeSummary[];
  selected: string | null;
  onPick: (id: string) => void;
}

export function EpisodePicker({ episodes, selected, onPick }: EpisodePickerProps) {
  if (!episodes.length) return null;
  return (
    <label className="episode-picker">
      <span>ისტორიები ({episodes.length})</span>
      <select aria-label="ისტორიის არჩევა" value={selected ?? ""} onChange={e => onPick(e.target.value)}>
        {!selected && <option value="" disabled>აირჩიეთ ისტორია</option>}
        {(episodes.length > 1 || selected === "all") && <option value="all">ყველა ისტორია</option>}
        {episodes.map(ep => {
          const from = ep.admissionDateFormatted || ep.openedDateFormatted;
          const to = ep.dischargeDateFormatted || ep.closedDateFormatted || (ep.isOpen ? "დღემდე" : "");
          return (
            <option key={ep.id} value={ep.id}>
              {[ep.number, ep.type, ep.status || (ep.isOpen ? "ღია" : "დახურული"), [from,to].filter(Boolean).join(" – "), ep.outcome].filter(Boolean).join(" · ")}
            </option>
          );
        })}
      </select>
    </label>
  );
}
