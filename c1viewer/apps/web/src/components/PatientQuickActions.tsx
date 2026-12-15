import { buildPatientServiceLinks } from "./siteLinks.ts";

interface PatientQuickActionsProps {
  fullName: string;
  birthDateFormatted?: string;
  episodeNumber?: string;
  pathname?: string;
}

export function PatientQuickActions({
  fullName,
  birthDateFormatted,
  episodeNumber,
  pathname,
}: PatientQuickActionsProps) {
  const currentPath = pathname ?? (typeof window !== "undefined" ? window.location.pathname : "");
  const links = buildPatientServiceLinks(currentPath, {
    fullName,
    birthDateFormatted,
    episodeNumber,
  });

  if (!links.length) return null;

  return (
    <nav className="patient-quick-actions" aria-label="საიტის სერვისები">
      <span className="quick-actions-label" aria-hidden="true">სერვისები:</span>
      {links.map(link => (
        <a
          key={link.key}
          className="quick-action-pill"
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          title={link.title}
          aria-label={`${link.label} — იხსნება ახალ ჩანართში (ramaz.ge)`}
        >
          <span>{link.label}</span>
          <span className="quick-action-ext" aria-hidden="true">↗</span>
        </a>
      ))}
    </nav>
  );
}
