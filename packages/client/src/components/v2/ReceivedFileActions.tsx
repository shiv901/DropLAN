import {
  useEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ChevronRight,
  Copy,
  Eye,
  FolderSearch,
  FolderUp,
  MoreHorizontal,
  Send,
  Trash2,
} from 'lucide-react';
import type { ConnectedDevice, PushSourceRef, ReceivedFile } from '@droplan/types';
import { useUIStore } from '../../stores/uiStore';
import { copyFileById } from '../../utils/fileActions';
import { formatDeviceLabel, getSendCandidates } from '../../utils/targetResolver';

export interface ReceivedFileMenuModel {
  candidates: ConnectedDevice[];
  sendMode: 'none' | 'single' | 'submenu';
  singleTarget?: ConnectedDevice;
  isUnattributed: boolean;
  orderedLabels: string[];
}

/** Build ordered ⋯ menu model and conditional Send-to candidates (never duplicates visible Preview). */
export function buildReceivedFileMenuModel(
  file: Pick<ReceivedFile, 'deviceId'>,
  devices: ConnectedDevice[]
): ReceivedFileMenuModel {
  const candidates = getSendCandidates(devices, file.deviceId);
  const sendMode: ReceivedFileMenuModel['sendMode'] =
    candidates.length === 0 ? 'none' : candidates.length === 1 ? 'single' : 'submenu';
  const orderedLabels = ['Open', 'Reveal in Finder'];
  if (sendMode === 'single' && candidates[0]) {
    orderedLabels.push(`Send to ${formatDeviceLabel(candidates[0])}`);
  } else if (sendMode === 'submenu') {
    orderedLabels.push('Send to…');
  }
  orderedLabels.push('Move to Trash');
  return {
    candidates,
    sendMode,
    singleTarget: sendMode === 'single' ? candidates[0] : undefined,
    isUnattributed: !file.deviceId,
    orderedLabels,
  };
}

/** Resolve next focus index inside a vertical menu on ArrowDown/ArrowUp. */
export function resolveMenuArrowIndex(
  currentIndex: number,
  itemCount: number,
  key: 'ArrowDown' | 'ArrowUp'
): number {
  if (itemCount <= 0) return -1;
  const delta = key === 'ArrowDown' ? 1 : -1;
  return currentIndex < 0 ? 0 : (currentIndex + delta + itemCount) % itemCount;
}

interface Props {
  file: ReceivedFile;
  devices: ConnectedDevice[];
  iconSize?: number;
  initialOpen?: boolean;
  initialSubOpen?: boolean;
  onPreview: (fileId: string) => void;
  onOpenFile: (fileId: string) => void;
  onShowInFinder: (fileId: string) => void;
  onSendToTargets: (
    items: PushSourceRef[],
    targetDeviceIds: string[],
    sendAllIfUnattributed: boolean
  ) => void;
  onRequestTrash: (file: ReceivedFile) => void;
  onMenuOpenChange?: (open: boolean) => void;
}

function directMenuItems(container: HTMLElement | null): HTMLButtonElement[] {
  if (!container) return [];
  const items: HTMLButtonElement[] = [];
  for (const child of Array.from(container.children)) {
    if (child instanceof HTMLButtonElement && child.getAttribute('role') === 'menuitem') {
      items.push(child);
    } else if (child.classList.contains('v2-row-submenu-wrap')) {
      const btn = child.firstElementChild;
      if (btn instanceof HTMLButtonElement && btn.getAttribute('role') === 'menuitem') {
        items.push(btn);
      }
    }
  }
  return items;
}

/**
 * Received-file row actions: visible Preview button + keyboard-accessible ⋯ menu.
 */
export function ReceivedFileActions({
  file,
  devices,
  iconSize = 14,
  initialOpen = false,
  initialSubOpen = false,
  onPreview,
  onOpenFile,
  onShowInFinder,
  onSendToTargets,
  onRequestTrash,
  onMenuOpenChange,
}: Props): JSX.Element | null {
  const [open, setOpen] = useState(initialOpen);
  const [subOpen, setSubOpen] = useState(initialSubOpen);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const subTriggerRef = useRef<HTMLButtonElement | null>(null);
  const subMenuRef = useRef<HTMLDivElement | null>(null);

  const diskPath = file.diskPath;
  const menuModel = buildReceivedFileMenuModel(file, devices);
  const { candidates, singleTarget, isUnattributed } = menuModel;

  const setMenuOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setSubOpen(false);
    onMenuOpenChange?.(next);
  };

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  });

  useEffect(() => {
    if (!open) return;
    const first = directMenuItems(menuRef.current)[0];
    first?.focus();
  }, [open]);

  useEffect(() => {
    if (!subOpen) return;
    const first = directMenuItems(subMenuRef.current)[0];
    first?.focus();
  }, [subOpen]);

  // Close open submenu automatically if live devices drop below 2 candidates
  useEffect(() => {
    if (subOpen && candidates.length < 2) {
      setSubOpen(false);
    }
  }, [subOpen, candidates.length]);

  if (!diskPath) return null;

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' && !open) {
      e.preventDefault();
      setMenuOpen(true);
    }
  };

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const insideSub = subMenuRef.current !== null && subMenuRef.current.contains(e.target as Node);

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (insideSub || subOpen) {
        setSubOpen(false);
        subTriggerRef.current?.focus();
      } else {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
      return;
    }

    if (e.key === 'ArrowLeft' && insideSub) {
      e.preventDefault();
      e.stopPropagation();
      setSubOpen(false);
      subTriggerRef.current?.focus();
      return;
    }

    if (e.key === 'ArrowRight' && !insideSub && e.target === subTriggerRef.current) {
      e.preventDefault();
      e.stopPropagation();
      setSubOpen(true);
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const list = insideSub
        ? directMenuItems(subMenuRef.current)
        : directMenuItems(menuRef.current);
      if (list.length === 0) return;
      const idx = list.indexOf(e.target as HTMLButtonElement);
      const nextIdx = resolveMenuArrowIndex(idx, list.length, e.key);
      list[nextIdx]?.focus();
    }
  };

  const handleCopyFile = () => {
    void copyFileById(file.id).then((res) => {
      useUIStore.getState().addToast({
        variant: res.ok ? 'success' : 'error',
        message: res.ok ? `Copied ${file.name} to clipboard` : (res.error ?? 'Failed to copy file'),
      });
    });
  };

  return (
    <div
      ref={wrapRef}
      className="v2-feed-actions v2-row-menu-wrap"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="v2-row-action-btn"
        onClick={() => onPreview(file.id)}
        aria-label="Preview"
        title="Preview"
      >
        <Eye size={iconSize} strokeWidth={2} />
      </button>

      <button
        type="button"
        className="v2-row-action-btn"
        onClick={handleCopyFile}
        aria-label="Copy"
        title="Copy"
      >
        <Copy size={iconSize} strokeWidth={2} />
      </button>

      <button
        ref={triggerRef}
        type="button"
        className="v2-row-action-btn"
        aria-label="More actions"
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setMenuOpen(!open)}
        onKeyDown={handleTriggerKeyDown}
      >
        <MoreHorizontal size={iconSize} strokeWidth={2} />
      </button>

      {open && (
        <div
          ref={menuRef}
          className="v2-row-menu"
          role="menu"
          aria-label={`Actions for ${file.name}`}
          onKeyDown={handleMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            className="v2-row-menu-item"
            onClick={() => {
              setMenuOpen(false);
              onOpenFile(file.id);
            }}
          >
            <FolderUp size={13} strokeWidth={2} aria-hidden="true" />
            <span>Open</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="v2-row-menu-item"
            onClick={() => {
              setMenuOpen(false);
              onShowInFinder(file.id);
            }}
          >
            <FolderSearch size={13} strokeWidth={2} aria-hidden="true" />
            <span>Reveal in Finder</span>
          </button>

          {singleTarget && (
            <>
              <div className="v2-row-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="v2-row-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onSendToTargets(
                    [{ fileId: file.id, name: file.name, size: file.size }],
                    [singleTarget.id],
                    false
                  );
                }}
              >
                <Send size={13} strokeWidth={2} aria-hidden="true" />
                <span>{`Send to ${formatDeviceLabel(singleTarget)}`}</span>
              </button>
            </>
          )}

          {candidates.length >= 2 && (
            <>
              <div className="v2-row-menu-sep" role="separator" />
              <div className="v2-row-submenu-wrap">
                <button
                  ref={subTriggerRef}
                  type="button"
                  role="menuitem"
                  className="v2-row-menu-item v2-row-menu-item--sub"
                  aria-haspopup="menu"
                  aria-expanded={subOpen}
                  onClick={() => setSubOpen((v) => !v)}
                >
                  <Send size={13} strokeWidth={2} aria-hidden="true" />
                  <span>Send to…</span>
                  <ChevronRight
                    size={13}
                    strokeWidth={2}
                    className="v2-row-menu-arrow"
                    aria-hidden="true"
                  />
                </button>

                {subOpen && (
                  <div
                    ref={subMenuRef}
                    className="v2-row-submenu"
                    role="menu"
                    aria-label="Send to device"
                  >
                    {candidates.map((dev) => (
                      <button
                        key={dev.id}
                        type="button"
                        role="menuitem"
                        className="v2-row-menu-item"
                        onClick={() => {
                          setMenuOpen(false);
                          onSendToTargets(
                            [{ fileId: file.id, name: file.name, size: file.size }],
                            [dev.id],
                            false
                          );
                        }}
                      >
                        <Send size={13} strokeWidth={2} aria-hidden="true" />
                        <span>{formatDeviceLabel(dev)}</span>
                      </button>
                    ))}
                    <div className="v2-row-menu-sep" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      className="v2-row-menu-item"
                      onClick={() => {
                        setMenuOpen(false);
                        onSendToTargets(
                          [{ fileId: file.id, name: file.name, size: file.size }],
                          candidates.map((c) => c.id),
                          isUnattributed
                        );
                      }}
                    >
                      <Send size={13} strokeWidth={2} aria-hidden="true" />
                      <span>All other devices</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          <div className="v2-row-menu-sep" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="v2-row-menu-item v2-row-menu-item--danger"
            onClick={() => {
              setMenuOpen(false);
              onRequestTrash(file);
            }}
          >
            <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
            <span>Move to Trash</span>
          </button>
        </div>
      )}
    </div>
  );
}
