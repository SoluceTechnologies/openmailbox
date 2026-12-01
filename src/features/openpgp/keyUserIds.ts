const USER_ID_PACKET = 13;

/**
 * The names on a binary OpenPGP public key (RFC 4880, section 4): the content of its User ID packets.
 * Stops at anything it doesn't understand.
 */
export function keyUserIds(key: Uint8Array): string[] {
  const userIds: string[] = [];
  const decoder = new TextDecoder();
  let at = 0;
  while (at < key.length && key[at] & 0x80) {
    const header = key[at++];
    const newFormat = (header & 0x40) !== 0;
    const tag = newFormat ? header & 0x3f : (header >> 2) & 0x0f;
    let octets: number;
    let length = 0;
    if (newFormat) {
      const first = key[at];
      if (first < 192) octets = 1;
      else if (first < 224) octets = 2;
      else if (first === 255) octets = 5;
      else break;
      if (octets === 1) length = first;
      else if (octets === 2) length = (first - 192) * 256 + key[at + 1] + 192;
      else for (let i = 1; i < 5; i++) length = length * 256 + key[at + i];
    } else {
      const type = header & 0x03;
      if (type === 3) break;
      octets = 1 << type;
      for (let i = 0; i < octets; i++) length = length * 256 + key[at + i];
    }
    at += octets;
    if (!(length >= 0) || at + length > key.length) break;
    if (tag === USER_ID_PACKET) userIds.push(decoder.decode(key.subarray(at, at + length)));
    at += length;
  }
  return userIds;
}

/** Whether a user id such as `Alice <alice@example.com>` names this address. */
export function namesAddress(userId: string, address: string): boolean {
  const angled = /<([^<>]*)>\s*$/.exec(userId);
  return (angled ? angled[1] : userId).trim().toLowerCase() === address.trim().toLowerCase();
}
