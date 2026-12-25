export type UiVersion = 'v1' | 'v2';

export type ToastPosition = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

/**
 * AppSettings — persisted to ~/Library/Application Support/DropLAN/settings.json
 */
export interface AppSettings {
  /** Absolute path where received files are saved */
  downloadFolder: string;
  /** Launch DropLAN automatically when the user logs in */
  launchAtLogin: boolean;
  /**
   * Number of digits in the session PIN (4 or 6; default 6).
   * 0 = legacy placeholder kept for backwards compatibility; mapped safely when read.
   */
  pinLength: 0 | 4 | 6;
  /** Require Mac approval when an unapproved device connects (default: true) */
  requireApproval: boolean;
  /** Active interface version ('v1' = Classic, 'v2' = Clean) */
  uiVersion: UiVersion;
  /** Corner where in-app notification toasts anchor (default: 'top-right') */
  toastPosition: ToastPosition;
}
