/** "A", "A và B", "A, B và C", "A, B và 3 thiết bị khác". */
export function listNames(names: readonly string[]): string {
  const [first = '', second = '', third = ''] = names;
  if (names.length < 3) return names.join(' và ');
  return `${first}, ${second} và ${names.length === 3 ? third : `${names.length - 2} thiết bị khác`}`;
}
