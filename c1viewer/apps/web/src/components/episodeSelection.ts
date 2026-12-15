// undefined = ordinary search, null = history not verified (e.g. a ward entry without a card).
// Never fall back to a different episode when a specific one was requested.
export function resolveEpisode(
  histories: { defaultEpisodeId?: string | null; episodes: { id: string }[] } | null,
  picked: string | null | undefined
): string | null {
  if (!histories) return null;
  const id = picked === undefined
    ? histories.defaultEpisodeId ?? histories.episodes[0]?.id ?? "all"
    : picked;
  if (id === "all") return id;
  return id && histories.episodes.some(episode => episode.id === id) ? id : null;
}
