interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  onChange: (page: number) => void;
}

export function Pagination({ page, totalPages, total, onChange }: PaginationProps) {
  if (totalPages <= 1) return <p className="muted small">{total} {total === 1 ? 'result' : 'results'}</p>;
  return (
    <nav className="pagination" aria-label="Pagination">
      <button type="button" className="btn btn-small btn-secondary" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        Previous
      </button>
      <span className="muted small">
        Page {page} of {totalPages} · {total} results
      </span>
      <button type="button" className="btn btn-small btn-secondary" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>
        Next
      </button>
    </nav>
  );
}
