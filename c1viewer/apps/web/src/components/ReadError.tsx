import { buildC1LoginHref, isAuthErrorMessage } from "./freshness.ts";

export interface ReadErrorProps {
  label: string;
  retry: () => void;
  /** Why it failed, as the server or 1C said it (shown small under the title). */
  reason?: string | null;
  status?: number | null;
  variant?: "card" | "banner";
  staleDataVisible?: boolean;
}

const TIMEOUT_RE = /timeout|დროულად|504/i;
const NETWORK_RE = /კავშირი ვერ დამყარდა|failed to fetch|network/i;

export function ReadError({
  label,
  retry,
  reason,
  status,
  variant = "card",
  staleDataVisible = false,
}: ReadErrorProps) {
  const isAuth = status === 401 || isAuthErrorMessage(reason);
  const isWarning = !isAuth && staleDataVisible;
  const isTimeout = !isAuth && (status === 504 || (!!reason && TIMEOUT_RE.test(reason)));
  const isNetwork = !isAuth && (status === 0 || (!!reason && NETWORK_RE.test(reason)));
  const loginHref =
    typeof window !== "undefined"
      ? buildC1LoginHref(window.location.pathname, window.location.search)
      : null;

  const classes = [
    "read-error",
    isAuth ? "is-auth" : "",
    isWarning ? "is-warning is-banner" : variant === "banner" ? "is-banner" : "",
  ]
    .filter(Boolean)
    .join(" ");

  let title: string;
  let subtitle: string;
  if (isAuth) {
    title = "🔒 1C-ის სესია ამოიწურა";
    subtitle = "მონაცემების სანახავად ხელახლა შედით 1C-ში.";
  } else if (isWarning) {
    title = `${label} ვერ განახლდა`;
    subtitle = isTimeout
      ? "სერვერმა დროულად არ უპასუხა — ნაჩვენებია ბოლო შენახული სია."
      : isNetwork
        ? "ქსელთან კავშირი გაწყდა — ნაჩვენებია ბოლო შენახული სია."
        : "ნაჩვენებია ბოლო შენახული მონაცემები.";
  } else if (isTimeout) {
    title = `${label} — სერვერმა დროულად არ უპასუხა`;
    subtitle = "1C გადატვირთულია ან დროებით შენელდა. სცადეთ ხელახლა.";
  } else if (isNetwork) {
    title = `${label} — ქსელთან კავშირი გაწყდა`;
    subtitle = "შეამოწმეთ კავშირი და სცადეთ ხელახლა.";
  } else {
    title = `${label} ვერ ჩაიტვირთა`;
    subtitle = "დროებითი შეფერხება მონაცემების წაკითხვისას.";
  }

  return (
    <div className={classes} role="alert">
      <div className="read-error-body">
        <strong className="read-error-title">{title}</strong>
        <span className="read-error-subtitle">{subtitle}</span>
        {reason && !isAuth && reason !== title && (
          <small className="read-error-reason">{reason}</small>
        )}
      </div>
      <div className="read-error-actions">
        {isAuth ? (
          loginHref ? (
            <a className="btn-error-primary" href={loginHref}>
              1C-ში შესვლა
            </a>
          ) : (
            <button
              type="button"
              className="btn-error-primary"
              onClick={() => window.location.reload()}
            >
              გვერდის განახლება
            </button>
          )
        ) : (
          <button type="button" className="secondary-action-btn" onClick={retry}>
            ↻ ხელახლა ცდა
          </button>
        )}
      </div>
    </div>
  );
}
