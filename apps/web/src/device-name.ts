/** The name this browser gets in the list of devices until the person changes it. `shortSide`: of the screen, in CSS pixels. */
export function deviceName(ua: string, touchPoints: number, shortSide: number): string {
  // On iPhone, Chrome, Edge and Firefox identify as CriOS, EdgiOS and FxiOS.
  const browser = /Edg(iOS)?\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /(Firefox|FxiOS)\//.test(ua) ? 'Firefox' : /(Chrome|CriOS)\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Trình duyệt';
  // An iPad says that it is a Mac, and so does an iPhone that asks for the desktop version of a page. A Mac has no touch screen.
  const apple = /Mac/.test(ua) && touchPoints > 1 ? (shortSide >= 600 ? 'iPad' : 'iPhone') : 'Mac';
  const system = /Windows/.test(ua) ? 'Windows' : /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /CrOS/.test(ua) ? 'ChromeOS' : /Mac/.test(ua) ? apple : /Linux/.test(ua) ? 'Linux' : 'máy này';
  return `${browser} trên ${system}`;
}
