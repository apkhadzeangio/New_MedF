interface ReadErrorProps {
  label: string;
  retry: () => void;
  /** Why it failed, as the server or 1C said it (shown small under the title). */
  reason?: string | null;
}

// The site answers 401 when the 1C login (12 h) has run out; a page reload leads to the 1C login form.
const NEEDS_LOGIN = /1C-ში შესვლა/;

export function ReadError({ label, retry, reason }: ReadErrorProps) {
  const needsLogin = !!reason && NEEDS_LOGIN.test(reason);
  return (
    <div className="alert-error read-error" role="alert">
      <span>
        {label} ვერ ჩაიტვირთა
        {reason && <small className="read-error-reason">{reason}</small>}
      </span>
      {needsLogin
        ? <button className="secondary-action-btn" type="button" onClick={() => window.location.reload()}>1C-ში შესვლა</button>
        : <button className="secondary-action-btn" type="button" onClick={retry}>ხელახლა ცდა</button>}
    </div>
  );
}
