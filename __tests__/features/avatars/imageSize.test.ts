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

describe('imagePixelSize', () => {
  it('reads PNG, GIF, ICO and JPEG headers', () => {
    expect(imagePixelSize(png(16, 16))).toEqual({ width: 16, height: 16 });
    expect(imagePixelSize(png(180, 180))).toEqual({ width: 180, height: 180 });
    expect(imagePixelSize(gif(32, 32))).toEqual({ width: 32, height: 32 });
    expect(imagePixelSize(ico([16, 48]))).toEqual({ width: 48, height: 48 });
    expect(imagePixelSize(ico([16, 0]))).toEqual({ width: 256, height: 256 });
    expect(imagePixelSize(jpeg(128, 96))).toEqual({ width: 128, height: 96 });
  });

  it('returns null for anything it does not recognise', () => {
    expect(imagePixelSize(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]))).toBeNull();
    expect(imagePixelSize(new Uint8Array([0, 0, 1, 0, 1]))).toBeNull();
    expect(imagePixelSize(new Uint8Array())).toBeNull();
  });
});
