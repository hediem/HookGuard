import { ChevronLeft, ChevronRight } from 'lucide-react';
import React from 'react';

interface PaginationBarProps {
  total: number;
  limit: number;
  offset: number;
  onPageChange: (nextOffset: number) => void;
  onPageSizeChange?: (nextLimit: number) => void;
  pageSizeOptions?: number[];
  loading?: boolean;
  compact?: boolean;
  itemLabel?: string;
}

function buildPageNumbers(currentPage: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i);
  }
  const pages: Array<number | 'ellipsis'> = [0];
  const start = Math.max(1, currentPage - 1);
  const end = Math.min(totalPages - 2, currentPage + 1);

  if (start > 1) pages.push('ellipsis');
  for (let p = start; p <= end; p++) {
    pages.push(p);
  }
  if (end < totalPages - 2) pages.push('ellipsis');
  pages.push(totalPages - 1);
  return pages;
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  total,
  limit,
  offset,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [15, 30, 50],
  loading = false,
  compact = false,
  itemLabel = 'records',
}) => {
  const safeLimit = Math.max(1, limit);
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const currentPage = Math.min(totalPages - 1, Math.floor(offset / safeLimit));
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + safeLimit);
  const pages = buildPageNumbers(currentPage, totalPages);

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 border-t border-border bg-elevated/30 text-xs text-zinc-400 ${
        compact ? 'px-3 py-2' : 'px-4 py-2.5'
      }`}
    >
      <div className="flex items-center gap-3">
        <span className="font-mono text-[11px] text-zinc-400">
          {total === 0 ? (
            `0 ${itemLabel}`
          ) : (
            <>
              Showing <span className="text-zinc-200">{from.toLocaleString('en-US')}</span>–
              <span className="text-zinc-200">{to.toLocaleString('en-US')}</span> of{' '}
              <span className="text-zinc-200">{total.toLocaleString('en-US')}</span> {itemLabel}
            </>
          )}
        </span>

        {onPageSizeChange && (
          <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500">
            <span>Rows:</span>
            <select
              value={safeLimit}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              aria-label="Rows per page"
              className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] text-zinc-300 focus:border-indigo-500/50 focus:outline-none"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={currentPage <= 0 || loading}
            onClick={() => onPageChange(Math.max(0, (currentPage - 1) * safeLimit))}
            className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] font-medium text-zinc-300 hover:bg-elevated disabled:opacity-40 disabled:pointer-events-none transition-colors"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Prev
          </button>

          {!compact &&
            pages.map((item, idx) =>
              item === 'ellipsis' ? (
                <span key={`el-${idx}`} className="px-1.5 font-mono text-[11px] text-zinc-600">
                  …
                </span>
              ) : (
                <button
                  key={item}
                  type="button"
                  disabled={loading}
                  onClick={() => onPageChange(item * safeLimit)}
                  className={`min-w-[28px] rounded border px-2 py-1 font-mono text-[11px] transition-colors ${
                    item === currentPage
                      ? 'border-indigo-500/40 bg-indigo-500/20 text-indigo-200 font-semibold'
                      : 'border-border bg-surface text-zinc-400 hover:bg-elevated hover:text-zinc-200'
                  }`}
                >
                  {item + 1}
                </button>
              ),
            )}

          {compact && (
            <span className="px-2 font-mono text-[11px] text-zinc-400">
              {currentPage + 1} / {totalPages}
            </span>
          )}

          <button
            type="button"
            disabled={currentPage >= totalPages - 1 || loading}
            onClick={() =>
              onPageChange(Math.min((totalPages - 1) * safeLimit, (currentPage + 1) * safeLimit))
            }
            className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] font-medium text-zinc-300 hover:bg-elevated disabled:opacity-40 disabled:pointer-events-none transition-colors"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
