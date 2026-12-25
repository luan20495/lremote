import type { ReactNode } from 'react';

/** Line icons drawn for this app. SF Symbols may only be used on Apple's own platforms, so none are copied here. */
const line = (paths: ReactNode) => ({ size = 24 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
);

export const Computer = line(<><rect x="2.5" y="4" width="19" height="12.5" rx="2.2" /><path d="M12 16.5V20M8 20h8" /></>);
export const Phone = line(<><rect x="6.5" y="2.5" width="11" height="19" rx="2.6" /><path d="M10.7 18.6h2.6" /></>);
export const Tablet = line(<><rect x="4" y="2.5" width="16" height="19" rx="2.4" /><path d="M10.5 18.6h3" /></>);
export const Browser = line(<><rect x="2.5" y="4" width="19" height="16" rx="2.6" /><path d="M2.5 9h19M6 6.5h.01M8.8 6.5h.01" /></>);
export const Devices = line(<><path d="M9.5 17.5H4.6A2.1 2.1 0 0 1 2.5 15.4V6.6a2.1 2.1 0 0 1 2.1-2.1h11.8a2.1 2.1 0 0 1 2.1 2.1V8" /><rect x="13" y="10.5" width="8.5" height="10" rx="1.9" /></>);
export const Clock = line(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5.2l3.3 2" /></>);
export const Lock = line(<><rect x="5" y="10.5" width="14" height="10" rx="2.4" /><path d="M8.3 10.5V7.7a3.7 3.7 0 0 1 7.4 0v2.8" /></>);
export const Person = line(<><circle cx="12" cy="8.2" r="3.7" /><path d="M4.6 20.2c.7-3.8 3.6-5.7 7.4-5.7s6.7 1.9 7.4 5.7" /></>);
export const Plus = line(<path d="M12 5v14M5 12h14" />);
export const Info = line(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5.2M12 7.6h.01" /></>);
export const Chevron = line(<path d="m9 5.5 6.5 6.5L9 18.5" />);
export const Eye = line(<><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></>);
export const EyeOff = line(<><path d="M9.6 6.1A9 9 0 0 1 12 5.8c6 0 9.5 6.2 9.5 6.200a17 17 0 0 1-2.5 3.200M6.3 7.700A16.5 16.5 0 0 0 2.5 12S6 18.2 12 18.200a9 9 0 0 0 4.2-1M4 4l16 16" /><path d="M10.1 10.100a2.8 2.8 0 0 0 3.9 3.9" /></>);
export const Keys = line(<><rect x="2" y="5" width="20" height="14" rx="3" /><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12.500h.01M18 12.500h.01M10 12.500h.01M14 12.500h.01M8.5 16h7" /></>);
export const Bolt = line(<path d="M13.2 2.8 5 13.600h6l-1 7.6 8.5-11.300h-6.200z" />);
export const Mouse = line(<><rect x="6.5" y="3" width="11" height="18" rx="5.5" /><path d="M12 7v3.5" /></>);
export const Finger = line(<path d="M9.3 13.500V5.200a1.7 1.7 0 0 1 3.4 0v5.600l4.6.9c1.3.3 2.1 1.3 1.9 2.600l-.7 4.400c-.2 1.4-1.2 2.3-2.6 2.300h-4c-.9 0-1.7-.4-2.3-1.100l-4.4-5.100c-1.1-1.4.6-3 2-2z" />);
export const More = line(<><circle cx="12" cy="12" r="9" /><path d="M8 12h.01M12 12h.01M16 12h.01" /></>);
export const Text = line(<><path d="M4 6h16M4 10.500h16M4 15h9M4 19.500h6" /></>);
export const Sliders = line(<><path d="M4 7.500h8M17.5 7.500H20M4 16.500h2.500M12 16.500h8" /><circle cx="14.7" cy="7.5" r="2.5" /><circle cx="9.2" cy="16.5" r="2.5" /></>);
export const Expand = line(<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />);
export const Shrink = line(<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />);
export const Close = line(<path d="m6 6 12 12M18 6 6 18" />);
export const Check = line(<path d="m5 12.5 4.5 4.500L19 7.5" />);
export const Up = line(<path d="m5.5 15 6.5-6.5 6.5 6.5" />);
export const FileIcon = line(<><path d="M13.500 3H7.600A2.1 2.1 0 0 0 5.5 5.100v13.800A2.1 2.1 0 0 0 7.600 21h8.800a2.1 2.1 0 0 0 2.100-2.100V8z" /><path d="M13.500 3v5h5M12 17.500v-6M9.500 13.800 12 11.300l2.500 2.500" /></>);
