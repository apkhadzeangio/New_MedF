interface ReadErrorProps {
  label: string;
  retry: () => void;
}

export function ReadError({ label, retry }: ReadErrorProps) {
  return (
    <div className="alert-error read-error" role="alert">
      <span>{label} ვერ ჩაიტვირთა</span>
      <button className="secondary-action-btn" type="button" onClick={retry}>ხელახლა ცდა</button>
    </div>
  );
}
