/** Private network address, including local IPv6 and the .local names browsers use to hide IPs. */
export function isPrivate(a: string | null | undefined): boolean {
  if (!a) return false;
  return /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)|^(::1$|f[cd]|fe[89ab])|\.local$/i.test(a);
}

/** Behind one router the link may use public IPv6; the first 64 bits are then the same. */
export function sameSubnet(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.includes(':') !== b.includes(':')) return false;
  if (!a.includes(':')) return a.split('.').slice(0, 3).join() === b.split('.').slice(0, 3).join();
  const head = (ip: string) => {
    const [l = '', r = ''] = ip.replace(/%.*/, '').split('::');
    const left = l ? l.split(':') : [];
    const right = r ? r.split(':') : [];
    const full = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
    return full.slice(0, 4).map((x) => parseInt(x, 16)).join();
  };
  return head(a) === head(b);
}
