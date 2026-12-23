/** Độ dài tối thiểu, dùng chung cho máy chủ và mọi app. Nâng lên ở đây là đủ. */
export const PASSWORD_MIN = 6;
export const PASSWORD_MAX = 200;

/** Những mật khẩu bị thử đầu tiên. Dãy số, dãy phím và ký tự lặp được xét riêng bên dưới. */
const COMMON = new Set(`password password1 passw0rd matkhau matkhau1 matkhau123 abc123 abcd1234 a123456 123456a 123abc 123123 121212 112233 1q2w3e 1q2w3e4r
  1qaz2wsx admin123 admin1 iloveyou anhyeuem emyeuanh yeuem123 welcome welcome1 letmein monkey dragon football sunshine princess master shadow
  qwerty123 qwe123 zxc123 asd123 vietnam vietnam1 noidesk noidesk1 test123 testtest 147258 159753 102030 147258369`.split(/\s+/));
const RUNS = ['01234567890', '09876543210', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

/** Lý do không dùng được mật khẩu mới này, hoặc null. */
export function passwordProblem(password: string): string | null {
  const n = [...password].length;
  if (n < PASSWORD_MIN) return `Mật khẩu cần ít nhất ${PASSWORD_MIN} ký tự, bạn mới nhập ${n}.`;
  if (n > PASSWORD_MAX) return `Mật khẩu dài quá ${PASSWORD_MAX} ký tự.`;
  const p = password.toLowerCase();
  if (new Set(p).size < 3 || COMMON.has(p) || RUNS.some((r) => r.includes(p))) return 'Mật khẩu này quá dễ đoán, nhiều người dùng. Chọn mật khẩu khác.';
  return null;
}
