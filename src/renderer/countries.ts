const names = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const groups = new Set(["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ"]); // Unions, test regions and "unknown"

// Every country with its two-letter code. A code that now stands for another one, such as UK for GB, is left out.
export const countries = letters.flatMap(first => letters.map(second => first + second)).flatMap(code => {
  const name = names.of(code);
  return name && !groups.has(code) && new Intl.Locale("und-" + code).region === code ? [{ code, name }] : [];
}).sort((a, b) => a.name.localeCompare(b.name, "en"));
