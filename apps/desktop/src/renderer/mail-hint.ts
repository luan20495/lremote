const COMMON = ['gmail.com', 'yahoo.com', 'yahoo.com.vn', 'hotmail.com', 'outlook.com', 'icloud.com'];
/** Real services one letter away from a common one. */
const REAL = ['mail.com', 'email.com', 'ymail.com', 'gmx.com'];

/** One letter missing, added or changed, or two neighbours swapped. */
function nearMiss(a: string, b: string): boolean {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let [x, y] = [a.slice(i), b.slice(i)];
  while (x && y && x.at(-1) === y.at(-1)) [x, y] = [x.slice(0, -1), y.slice(0, -1)];
  return (x.length <= 1 && y.length <= 1) || (x.length === 2 && x[0] === y[1] && x[1] === y[0]);
}

/** gamil.com -> the same address at gmail.com. Null when it looks right. Only a hint: the address may be real. */
export function mailHint(email: string): string | null {
  const at = email.trim().lastIndexOf('@');
  const domain = email.trim().slice(at + 1).toLowerCase();
  if (at < 1 || COMMON.includes(domain) || REAL.includes(domain)) return null;
  const meant = COMMON.find((c) => nearMiss(domain, c));
  return meant ? `${email.trim().slice(0, at)}@${meant}` : null;
}
