import { imagePixelSize } from '@/features/avatars/imageSize';

function png(width: number, height: number) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

function gif(width: number, height: number) {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  new DataView(bytes.buffer).setUint16(6, width, true);
  new DataView(bytes.buffer).setUint16(8, height, true);
  return bytes;
}

function ico(sizes: number[]) {
  const bytes = new Uint8Array(6 + sizes.length * 16);
  bytes.set([0, 0, 1, 0, sizes.length, 0]);
  sizes.forEach((size, index) => {
    bytes[6 + index * 16] = size;
    bytes[7 + index * 16] = size;
  });
  return bytes;
}

function jpeg(width: number, height: number) {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  new DataView(bytes.buffer).setUint16(13, height);
  new DataView(bytes.buffer).setUint16(15, width);
  return bytes;
}

function webp(format: string, chunk: number[]) {
  const bytes = new Uint8Array(30);
  bytes.set([...'RIFF'].map((letter) => letter.charCodeAt(0)));
  bytes.set([...`WEBP${format}`].map((letter) => letter.charCodeAt(0)), 8);
  bytes.set(chunk, 20);
  return bytes;
}

function vp8(width: number, height: number) {
  const bytes = webp('VP8 ', [0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a]);
  new DataView(bytes.buffer).setUint16(26, width, true);
  new DataView(bytes.buffer).setUint16(28, height, true);
  return bytes;
}

function vp8l(width: number, height: number) {
  const bytes = webp('VP8L', [0x2f]);
  new DataView(bytes.buffer).setUint32(21, (width - 1) | ((height - 1) << 14), true);
  return bytes;
}

function vp8x(width: number, height: number) {
  const littleEndian24 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff];
  return webp('VP8X', [0x10, 0, 0, 0, ...littleEndian24(width - 1), ...littleEndian24(height - 1)]);
}

describe('imagePixelSize', () => {
  it('reads PNG, GIF, ICO and JPEG headers', () => {
    expect(imagePixelSize(png(16, 16))).toEqual({ width: 16, height: 16 });
    expect(imagePixelSize(png(180, 180))).toEqual({ width: 180, height: 180 });
    expect(imagePixelSize(gif(32, 32))).toEqual({ width: 32, height: 32 });
    expect(imagePixelSize(ico([16, 48]))).toEqual({ width: 48, height: 48 });
    expect(imagePixelSize(ico([16, 0]))).toEqual({ width: 256, height: 256 });
    expect(imagePixelSize(jpeg(128, 96))).toEqual({ width: 128, height: 96 });
  });

  it('reads lossy, lossless and extended WebP headers', () => {
    expect(imagePixelSize(vp8(180, 120))).toEqual({ width: 180, height: 120 });
    expect(imagePixelSize(vp8(180 | 0xc000, 120 | 0x4000))).toEqual({ width: 180, height: 120 });
    expect(imagePixelSize(vp8l(64, 48))).toEqual({ width: 64, height: 48 });
    expect(imagePixelSize(vp8l(16384, 16384))).toEqual({ width: 16384, height: 16384 });
    expect(imagePixelSize(vp8x(512, 300))).toEqual({ width: 512, height: 300 });
    expect(imagePixelSize(vp8x(70000, 1))).toEqual({ width: 70000, height: 1 });
  });

  it('returns null instead of throwing on a cut or forged header', () => {
    const cutOrForged = {
      shortPng: png(180, 180).slice(0, 23),
      shortGif: gif(32, 32).slice(0, 9),
      icoClaimingMoreEntries: (() => {
        const bytes = ico([16, 48]);
        bytes[4] = 9;
        return bytes;
      })(),
      icoWithoutEntries: new Uint8Array([0, 0, 1, 0, 0, 0]),
      jpegCutInStartOfFrame: jpeg(128, 96).slice(0, 16),
      jpegCutInSegmentLength: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0]),
      jpegZeroSegmentLength: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 96, 0, 128]),
      jpegOneSegmentLength: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 1, 0xff, 0xc0, 0, 11, 8, 0, 96, 0, 128]),
      jpegSegmentPastTheEnd: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0]),
      jpegOnlyFillBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0xff, 0xff]),
      shortWebp: vp8(180, 120).slice(0, 29),
      webpUnknownChunk: webp('ALPH', []),
    };
    for (const [name, bytes] of Object.entries(cutOrForged)) {
      expect([name, imagePixelSize(bytes)]).toEqual([name, null]);
    }
  });

  it('returns null for anything it does not recognise', () => {
    expect(imagePixelSize(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]))).toBeNull();
    expect(imagePixelSize(new Uint8Array([0, 0, 1, 0, 1]))).toBeNull();
    expect(imagePixelSize(new Uint8Array())).toBeNull();
  });
});
