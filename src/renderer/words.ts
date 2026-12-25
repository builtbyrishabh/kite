export function counted(number: number, one: string, many = one + "s") {
  return `${number} ${number === 1 ? one : many}`;
}

export function shortcut(key: string) {
  return (navigator.userAgent.includes("Macintosh") ? "⌘" : "Ctrl+") + key;
}

export function displaySite(text: string) {
  return text.replaceAll("https://", "");
}
