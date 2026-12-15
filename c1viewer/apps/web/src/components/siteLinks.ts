export type SiteServiceKey = "preop" | "cases" | "orders" | "blood" | "consent";

export interface SiteServiceLink {
  key: SiteServiceKey;
  label: string;
  href: string;
  title: string;
}

export interface SitePatientContext {
  fullName: string;
  birthDateFormatted?: string;
  episodeNumber?: string;
}

export function isBehindSite(pathname: string): boolean {
  return pathname === "/1c" || pathname.startsWith("/1c/");
}

export function buildSiteRootPrefix(pathname: string): string | null {
  if (!isBehindSite(pathname)) return null;
  const dirSegments = pathname.slice(0, pathname.lastIndexOf("/") + 1).split("/").filter(Boolean);
  return "../".repeat(dirSegments.length);
}

export function extractPatientSearchSurname(fullName: string): string {
  const normalized = fullName.trim().replace(/\s+/g, " ");
  if (!normalized) return "";
  const first = normalized.split(" ")[0] ?? "";
  return first.length >= 2 ? first : normalized;
}

function withQuery(base: string, entries: Array<[string, string]>): string {
  const params = new URLSearchParams();
  for (const [key, value] of entries) {
    const trimmed = value.trim();
    if (trimmed) params.set(key, trimmed);
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function buildPatientServiceLinks(
  pathname: string,
  patient: SitePatientContext
): SiteServiceLink[] {
  const prefix = buildSiteRootPrefix(pathname);
  if (prefix === null) return [];

  const fullName = patient.fullName.trim().replace(/\s+/g, " ");
  const surname = extractPatientSearchSurname(fullName);
  const dob = (patient.birthDateFormatted ?? "").trim();
  const rawCard = (patient.episodeNumber ?? "").trim();
  const cardNumber = rawCard === "უ/ნ" ? "" : rawCard;

  return [
    {
      key: "preop",
      label: "წინასაოპერაციო",
      href: withQuery(`${prefix}preop/`, [["q", surname]]),
      title: surname ? `წინასაოპერაციო სიაში ძებნა: ${surname}` : "წინასაოპერაციო",
    },
    {
      key: "cases",
      label: "ქეისი / რუკა",
      href: withQuery(`${prefix}cases/`, [
        ["q", surname],
        ["patient_name", fullName],
      ]),
      title: surname ? `ქეისებსა და არტერიების რუკაში ძებნა: ${surname}` : "ქეისი / რუკა",
    },
    {
      key: "orders",
      label: "დანიშნულება",
      href: withQuery(`${prefix}niv-300-9-a/templates/`, [
        ["q", surname],
        ["patient_name", fullName],
        ["dob", dob],
        ["card_number", cardNumber],
      ]),
      title: fullName ? `დანიშნულების ფურცელი (NIV-300-9/ა): ${fullName}` : "დანიშნულება",
    },
    {
      key: "blood",
      label: "სისხლის შეკვეთა",
      href: withQuery(`${prefix}blood/`, [
        ["patient_name", fullName],
        ["dob", dob],
        ["card_number", cardNumber],
      ]),
      title: fullName ? `სისხლის შეკვეთა: ${fullName}` : "სისხლის შეკვეთა",
    },
    {
      key: "consent",
      label: "თანხმობა",
      href: withQuery(`${prefix}consent/`, [["patient", fullName]]),
      title: fullName ? `ინფორმირებული თანხმობა: ${fullName}` : "თანხმობა",
    },
  ];
}
