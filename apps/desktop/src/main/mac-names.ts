/**
 * What macOS calls the two permissions, which it has renamed again and again: a person who looks for "Accessibility" in macOS 27.3
 * finds an entry that takes no app like this one. Read on 2026-12-26 in Apple's macOS 27.3 release notes and support article 149699; the names of
 * 27.0 to 27.2 in the same notes. Never seen on a Mac by us. Apple's Vietnamese wording for the names of macOS 27 is not known to us, so these stay in English.
 */
export interface PermissionName {
  title: string;
  /** What to press there, where that is not obvious. */
  how?: string;
}
export function macPermissionNames(version: string): { screen: PermissionName; input: PermissionName; inputLink: string } {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  const after = (a: number, b: number) => major > a || (major === a && minor >= b);
  const pane = 'x-apple.systempreferences:com.apple.preference.security?';
  const english = 'Máy để tiếng Việt thì tên mục có thể khác, tìm mục cho phép ứng dụng điều khiển máy Mac.';
  return {
    screen: { title: after(15, 0) ? 'Ghi màn hình & âm thanh hệ thống (Screen & System Audio Recording)' : 'Ghi màn hình (Screen Recording)' },
    input: after(27, 3) ? { title: 'System & App Protection Override', how: `Mục Accessibility (Trợ năng) giờ dành cho loại ứng dụng khác. Khi macOS hỏi, chọn Bypass System Protections: nếu chọn Choose Apps thì thiết bị kia chỉ bấm và gõ được trong vài ứng dụng. ${english}` }
      : after(27, 0) ? { title: 'Device Control and Data Access', how: `Tên cũ là Trợ năng (Accessibility). ${english}` }
      : { title: 'Trợ năng (Accessibility)' },
    // From 27.3 on, the link to the old entry leads to the wrong one of the two.
    inputLink: after(27, 3) ? `${pane}Privacy` : `${pane}Privacy_Accessibility`,
  };
}
