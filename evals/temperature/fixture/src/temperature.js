/** Convert Celsius to Fahrenheit. */
export function toFahrenheit(c) {
  return (c * 9) / 5 + 32;
}

/** Convert Fahrenheit to Celsius. */
export function toCelsius(f) {
  return ((f - 32) * 5) / 9;
}
