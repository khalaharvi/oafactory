/** Round n to the given number of decimal digits. */
export function roundTo(n, digits) {
  return Math.round(n * 10 ** digits) / 10 * digits;
}
