import { useState, type JSX } from 'react';
import {
  Check,
  CheckSquare,
  FileText,
  Layers,
  MessageSquare,
  MoreHorizontal,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { ActivityFeedFilters, ActivityKindFilter } from '../../hooks/useActivityFeed';

interface Props {
  filters: ActivityFeedFilters;
  hasMessages: boolean;
  hasFiles: boolean;
  selectionMode: boolean;
  onChangeKind: (kind: ActivityKindFilter) => void;
  onChangeSearch: (query: string) => void;
  onToggleSelectionMode: () => void;
  onClearMessages: () => Promise<void>;
}

/** Compact type & search filter bar for the unified V2 activity feed (device filtering lives in the sidebar). */
export function FeedFilters({
  filters,
  hasMessages,
  hasFiles,
  selectionMode,
  onChangeKind,
  onChangeSearch,
  onToggleSelectionMode,
  onClearMessages,
}: Props): JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <div className="v2-filter-bar" role="toolbar" aria-label="Transfer filters">
      <div className="v2-filter-group" role="group" aria-label="Filter by type">
        <button
          type="button"
          className={`v2-chip ${filters.kindFilter === 'all' ? 'v2-chip--active' : ''}`}
          aria-pressed={filters.kindFilter === 'all'}
          onClick={() => onChangeKind('all')}
        >
          <Layers size={13} strokeWidth={2} aria-hidden="true" />
          All
        </button>
        <button
          type="button"
          className={`v2-chip ${filters.kindFilter === 'file' ? 'v2-chip--active' : ''}`}
          aria-pressed={filters.kindFilter === 'file'}
          onClick={() => onChangeKind('file')}
        >
          <FileText size={13} strokeWidth={2} />
          Files
        </button>
        <button
          type="button"
          className={`v2-chip ${filters.kindFilter === 'text' ? 'v2-chip--active' : ''}`}
          aria-pressed={filters.kindFilter === 'text'}
          onClick={() => onChangeKind('text')}
        >
          <MessageSquare size={13} strokeWidth={2} />
          Text
        </button>
      </div>

      <div className="v2-filter-right">
        <div className="v2-search-pill">
          <Search size={13} strokeWidth={2} className="v2-search-icon" aria-hidden="true" />
          <input
            type="text"
            className="v2-search-input"
            value={filters.searchQuery}
            onChange={(e) => onChangeSearch(e.target.value)}
            placeholder="Search"
            aria-label="Search transfers"
          />
          {filters.searchQuery && (
            <button
              type="button"
              className="v2-search-clear"
              onClick={() => onChangeSearch('')}
              aria-label="Clear search"
              title="Clear search"
            >
              <X size={12} strokeWidth={2} />
            </button>
          )}
        </div>

        {selectionMode && hasFiles && (
          <button
            type="button"
            className="v2-chip v2-chip--active"
            onClick={onToggleSelectionMode}
            title="Exit file selection mode"
          >
            <Check size={13} strokeWidth={2.2} aria-hidden="true" />
            Done selecting
          </button>
        )}

        <div className="v2-overflow-wrap">
          <button
            type="button"
            className={`v2-icon-btn v2-overflow-btn ${menuOpen ? 'v2-icon-btn--active' : ''}`}
            onClick={() => {
              setMenuOpen((prev) => !prev);
              setConfirmClear(false);
            }}
            aria-label="Feed options"
            title="More options"
            aria-expanded={menuOpen}
          >
            <MoreHorizontal size={15} strokeWidth={2} />
          </button>

          {menuOpen && (
            <div className="v2-overflow-menu" role="menu">
              {hasFiles && (
                <button
                  type="button"
                  role="menuitem"
                  className="v2-overflow-item"
                  onClick={() => {
                    onToggleSelectionMode();
                    setMenuOpen(false);
                  }}
                >
                  <CheckSquare size={14} strokeWidth={2} />
                  {selectionMode ? 'Done selecting' : 'Select files'}
                </button>
              )}
              {hasMessages && !confirmClear && (
                <button
                  type="button"
                  role="menuitem"
                  className="v2-overflow-item v2-overflow-item--danger"
                  onClick={() => setConfirmClear(true)}
                >
                  <Trash2 size={14} strokeWidth={2} />
                  Clear text history
                </button>
              )}
              {confirmClear && (
                <div
                  className="v2-overflow-confirm"
                  role="alertdialog"
                  aria-label="Clear text history?"
                >
                  <strong>Clear text history?</strong>
                  <p className="v2-overflow-confirm-desc">
                    This removes all texts from the list on this Mac and your connected phones.
                    Files are not affected.
                  </p>
                  <div className="v2-overflow-confirm-btns">
                    <button
                      type="button"
                      className="confirm-btn confirm-btn--yes"
                      onClick={() => {
                        setConfirmClear(false);
                        setMenuOpen(false);
                        void onClearMessages();
                      }}
                    >
                      <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
                      Clear
                    </button>
                    <button
                      type="button"
                      className="confirm-btn confirm-btn--no"
                      onClick={() => setConfirmClear(false)}
                    >
                      <X size={12} strokeWidth={2} aria-hidden="true" />
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {!hasFiles && !hasMessages && (
                <span className="v2-overflow-empty">No actions available</span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
