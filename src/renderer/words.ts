export function counted(number: number, one: string, many = one + "s") {
  return `${number} ${number === 1 ? one : many}`;
}
