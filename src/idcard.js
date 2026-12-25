const CHECK_BITS = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
const WEIGHTS = [2, 4, 8, 5, 10, 9, 7, 3, 6, 1, 2, 4, 8, 5, 10, 9, 7];

export function normalizeIdCard(idCard) {
  return String(idCard || '').trim().toUpperCase();
}

export function verifyIdCard(raw) {
  const idCard = normalizeIdCard(raw);
  if (!/^\d{17}(\d|X)$/.test(idCard)) return false;
  const year = Number(idCard.slice(6, 10));
  const month = Number(idCard.slice(10, 12));
  const day = Number(idCard.slice(12, 14));
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day
  ) {
    return false;
  }
  const body = idCard.slice(0, 17);
  const actual = idCard.slice(17, 18);
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    sum += Number(body[16 - i]) * WEIGHTS[i];
  }
  return CHECK_BITS[sum % 11] === actual;
}

export function extractFromIdCard(raw) {
  const idCard = normalizeIdCard(raw);
  if (idCard.length !== 18) return { gender: '0', birthday: '' };
  const sexCode = Number(idCard.slice(16, 17));
  const gender = sexCode % 2 === 1 ? '0' : '1';
  const birthday = `${idCard.slice(6, 10)}/${idCard.slice(10, 12)}/${idCard.slice(12, 14)}`;
  return { gender, birthday };
}

export function verifyMobile(raw) {
  return /^1[3-9]\d{9}$/.test(String(raw || '').trim());
}

export function verifyPassport(raw) {
  return /^[A-Za-z0-9-]+$/.test(String(raw || '').trim());
}
