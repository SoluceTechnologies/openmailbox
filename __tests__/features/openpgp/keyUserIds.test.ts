import { keyUserIds, namesAddress } from '@/features/openpgp/keyUserIds';

const text = (value: string) => [...new TextEncoder().encode(value)];

describe('keyUserIds', () => {
  it('reads the user ids of old and new format packets and skips the others', () => {
    const alice = 'Alice <alice@example.com>';
    const work = 'alice@work.example';
    const key = new Uint8Array([
      // old format public key packet (tag 6) with a two byte length
      0x99, 0x00, 0x03, 1, 2, 3,
      // old format user id packet (tag 13)
      0xb4, alice.length, ...text(alice),
      // new format signature (tag 2) with a two byte length of 200
      0xc2, 192, 8, ...new Array(200).fill(7),
      // new format user id packet
      0xcd, work.length, ...text(work),
    ]);
    expect(keyUserIds(key)).toEqual([alice, work]);
  });

  it('stops at truncated or unknown data', () => {
    expect(keyUserIds(new Uint8Array([0xcd, 50, 65]))).toEqual([]);
    expect(keyUserIds(new Uint8Array(text('-----BEGIN PGP PUBLIC KEY BLOCK-----')))).toEqual([]);
    expect(keyUserIds(new Uint8Array())).toEqual([]);
  });

  it('matches the address of a user id, not just any text in it', () => {
    expect(namesAddress('Alice <Alice@Example.com>', 'alice@example.com')).toBe(true);
    expect(namesAddress('alice@example.com', 'alice@example.com')).toBe(true);
    expect(namesAddress('alice@example.com <mallory@evil.example>', 'alice@example.com')).toBe(false);
    expect(namesAddress('Alice <alice@example.com.evil>', 'alice@example.com')).toBe(false);
  });
});
