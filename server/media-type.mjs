export function mediaType(header) {
  return header?.split(';', 1)[0].trim().toLowerCase();
}
