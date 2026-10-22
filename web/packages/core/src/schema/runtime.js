// Runtime helpers for the generated validator (replaces Ajv's CommonJS runtime requires).

/** Length in Unicode code points (Ajv's ucs2length). */
export function ucs2length(str) {
  let length = 0;
  for (const _ of str) length++;
  return length;
}

const DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DATE_TIME = /^(\d\d\d\d)-(\d\d)-(\d\d)[tT\s](\d\d):(\d\d):(\d\d(?:\.\d+)?)(z|([+-])(\d\d)(?::?(\d\d))?)$/i;

/** RFC 3339 date-time with mandatory offset (ajv-formats "date-time" format definition). */
export const dateTime = { validate: isDateTime };

function isDateTime(str) {
  const m = DATE_TIME.exec(str);
  if (!m) return false;
  const year = +m[1];
  const month = +m[2];
  const day = +m[3];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (month < 1 || month > 12 || day < 1 || day > (month === 2 && leap ? 29 : DAYS[month])) return false;
  const hr = +m[4];
  const min = +m[5];
  const sec = +m[6];
  const tzH = +(m[9] || 0);
  const tzM = +(m[10] || 0);
  if (tzH > 23 || tzM > 59) return false;
  if (hr <= 23 && min <= 59 && sec < 60) return true;
  return sec < 61 && hr === 23 && min === 59;
}
