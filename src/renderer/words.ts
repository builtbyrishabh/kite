export function counted(number: number, one: string, many = one + "s") {
  return `${number} ${number === 1 ? one : many}`;
}

export function displaySite(text: string) {
  return text.replaceAll("https://", "");
}
