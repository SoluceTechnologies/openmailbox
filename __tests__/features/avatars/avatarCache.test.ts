import { fetch } from 'expo/fetch';

import { storage } from '@/storage';
import { bimiLogoLocation, cachedAvatar, loadAvatar } from '@/features/avatars/avatarCache';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

const mockFiles = new Map<string, Uint8Array>();
jest.mock('expo-file-system', () => {
  const join = (...parts: { uri?: string }[] | string[]) =>
    parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/');
  return {
    Paths: { cache: { uri: 'file:///cache' } },
    Directory: class {
      uri: string;
      constructor(...parts: string[]) {
        this.uri = join(...parts);
      }
      get exists() {
        return true;
      }
      create() {}
    },
    File: class {
      uri: string;
      constructor(...parts: string[]) {
        this.uri = join(...parts);
      }
      get exists() {
        return mockFiles.has(this.uri);
      }
      create() {
        mockFiles.set(this.uri, new Uint8Array());
      }
      write(bytes: Uint8Array) {
        mockFiles.set(this.uri, bytes);
      }
    },
  };
});

const fetchMock = fetch as jest.Mock;
function icoBytes(side: number) {
  const bytes = new Uint8Array(22);
  bytes.set([0, 0, 1, 0, 1, 0, side, side]);
  return bytes;
}
function pngBytes(side: number) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, side);
  new DataView(bytes.buffer).setUint32(20, side);
  return bytes;
}

const ICON = new Uint8Array([0, 0, 1, 0, 1]);

function respond(status: number, contentType = 'image/png', bytes = ICON) {
  return { ok: status >= 200 && status < 300, status, headers: new Headers({ 'content-type': contentType }), bytes: async () => bytes };
}

function dns(records: string[]) {
  return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/dns-json' }), json: async () => ({ Answer: records.map((data) => ({ type: 16, data })) }) };
}

function serve(routes: Record<string, ReturnType<typeof respond> | ReturnType<typeof dns>>) {
  fetchMock.mockImplementation(async (url: string) => routes[Object.keys(routes).find((route) => url.startsWith(route)) ?? ''] ?? respond(404));
}

describe('avatar cache', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    mockFiles.clear();
  });

  afterEach(() => jest.useRealTimers());

  it('saves the first real picture it finds and reuses it', async () => {
    serve({
      'https://gravatar.com/': respond(404),
      'https://lumen.example/apple-touch-icon.png': respond(200, 'text/html; charset=utf-8'),
      'https://lumen.example/favicon.ico': respond(200, 'image/x-icon'),
    });

    const uri = await loadAvatar('Claire.Dubois@lumen.example');

    expect(uri).toMatch(/^file:\/\/\/cache\/avatars\/[0-9a-f]{64}$/);
    expect(mockFiles.get(uri!)).toEqual(ICON);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(cachedAvatar('claire.dubois@lumen.example')).toBe(uri);
    await loadAvatar('claire.dubois@lumen.example');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('remembers for a month that an address has no picture', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-09T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
    serve({});

    expect(await loadAvatar('alice@gmail.com')).toBeNull();
    expect(await loadAvatar('alice@gmail.com')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    expect(cachedAvatar('alice@gmail.com')).toBeUndefined();
  });

  it('waits a few minutes before trying again when offline', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-09T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));

    expect(await loadAvatar('bob@gmail.com')).toBeNull();
    expect(cachedAvatar('bob@gmail.com')).toBeNull();

    jest.setSystemTime(new Date('2026-11-09T10:11:00Z'));
    expect(cachedAvatar('bob@gmail.com')).toBeUndefined();
  });

  it('counts a company website that cannot be reached as having no logo', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('https://gravatar.com/')) return respond(404);
      throw new TypeError('Network request failed');
    });

    expect(await loadAvatar('thomas@unreachable.example')).toBeNull();
    expect(await loadAvatar('thomas@unreachable.example')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('looks an address up once while several rows wait for it', async () => {
    serve({ 'https://gravatar.com/': respond(200, 'image/jpeg') });

    const [first, second] = await Promise.all([loadAvatar('carol@gmail.com'), loadAvatar('carol@gmail.com')]);

    expect(first).toBe(second);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a picture that is far too big for an avatar', async () => {
    serve({ 'https://gravatar.com/': respond(200, 'image/png', new Uint8Array(600 * 1024)) });

    expect(await loadAvatar('dave@gmail.com')).toBeNull();
  });

  it("shows the logo a company publishes for its mail, found at its organization's domain", async () => {
    const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>');
    serve({
      'https://gravatar.com/': respond(404),
      'https://cloudflare-dns.com/dns-query?name=default._bimi.mail.brand.example&': dns([]),
      'https://cloudflare-dns.com/dns-query?name=default._bimi.brand.example&': dns(['"v=BIMI1; l=https://brand.example/bimi/logo.svg; a=https://brand.example/bimi/vmc.pem"']),
      'https://brand.example/bimi/logo.svg': respond(200, 'image/svg+xml', SVG),
    });

    const uri = await loadAvatar('news@mail.brand.example');

    expect(uri).toMatch(/^file:\/\/\/cache\/avatars\/[0-9a-f]{64}\.svg$/);
    expect(mockFiles.get(uri!)).toEqual(SVG);
    expect(fetchMock).not.toHaveBeenCalledWith('https://brand.example/apple-touch-icon.png', expect.anything());
  });

  it('reads the logo of a BIMI record, quoted in pieces, only over HTTPS', () => {
    expect(bimiLogoLocation(['"v=BIMI1; l=https://vmc.example/logo" ".svg; a=https://vmc.example/vmc.pem"'])).toBe(
      'https://vmc.example/logo.svg',
    );
    expect(bimiLogoLocation(['"v=BIMI1;l=https://brand.example/logo.svg;"'])).toBe('https://brand.example/logo.svg');
    expect(bimiLogoLocation(['"v=BIMI1; l=; a=;"'])).toBeNull();
    expect(bimiLogoLocation(['"v=BIMI1; l=http://brand.example/logo.svg"'])).toBeNull();
    expect(bimiLogoLocation(['"v=spf1 include:_spf.example ~all"'])).toBeNull();
  });

  it('skips a picture too small to stay sharp and uses the next source', async () => {
    const sharp = pngBytes(180);
    serve({
      'https://gravatar.com/': respond(404),
      'https://lumen.example/apple-touch-icon.png': respond(200, 'image/png', sharp),
      'https://lumen.example/favicon.ico': respond(200, 'image/png', pngBytes(16)),
    });

    const uri = await loadAvatar('a@lumen.example');

    expect(mockFiles.get(uri!)).toEqual(sharp);
  });

  it('skips a tiny touch icon for the next source', async () => {
    const sharp = pngBytes(96);
    serve({
      'https://gravatar.com/': respond(404),
      'https://tiny.example/apple-touch-icon.png': respond(200, 'image/png', pngBytes(16)),
      'https://tiny.example/favicon.ico': respond(200, 'image/png', sharp),
    });

    expect(mockFiles.get((await loadAvatar('a@tiny.example'))!)).toEqual(sharp);
  });

  it('keeps a 32 pixel favicon when it is the only logo', async () => {
    const favicon = pngBytes(32);
    serve({
      'https://gravatar.com/': respond(404),
      'https://medium.example/apple-touch-icon.png': respond(403),
      'https://medium.example/favicon.ico': respond(200, 'image/png', favicon),
    });

    expect(mockFiles.get((await loadAvatar('a@medium.example'))!)).toEqual(favicon);
  });

  it('keeps a 57 pixel touch icon', async () => {
    const touchIcon = pngBytes(57);
    serve({
      'https://gravatar.com/': respond(404),
      'https://seloger.example/apple-touch-icon.png': respond(200, 'image/png', touchIcon),
    });

    expect(mockFiles.get((await loadAvatar('a@seloger.example'))!)).toEqual(touchIcon);
  });

  it('skips a 24 pixel icon for the next source', async () => {
    const sharp = pngBytes(48);
    serve({
      'https://gravatar.com/': respond(404),
      'https://ico.example/apple-touch-icon.png': respond(200, 'image/x-icon', icoBytes(24)),
      'https://ico.example/favicon.ico': respond(200, 'image/png', sharp),
    });

    expect(mockFiles.get((await loadAvatar('a@ico.example'))!)).toEqual(sharp);
  });

  it('has no picture when every raster is under 32 pixels', async () => {
    serve({
      'https://gravatar.com/': respond(404),
      'https://small.example/apple-touch-icon.png': respond(200, 'image/png', pngBytes(24)),
      'https://small.example/favicon.ico': respond(200, 'image/png', pngBytes(16)),
    });

    expect(await loadAvatar('a@small.example')).toBeNull();
  });

  it('keeps a vector BIMI logo whatever its size', async () => {
    const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>');
    serve({
      'https://gravatar.com/': respond(404),
      'https://cloudflare-dns.com/dns-query?name=default._bimi.vector.example&': dns(['"v=BIMI1; l=https://vector.example/logo.svg"']),
      'https://vector.example/logo.svg': respond(200, 'image/svg+xml', SVG),
    });

    expect(await loadAvatar('a@vector.example')).toMatch(/\.svg$/);
  });

  it('drops the entries of older avatar caches on first use and never scans again', () => {
    jest.isolateModules(() => {
      const { storage: firstLaunch } = jest.requireActual<typeof import('@/storage')>('@/storage');
      for (const key of ['avatar:old@gmail.com', 'avatar2:old@gmail.com', 'avatar3:old@gmail.com', 'avatar4:kept@gmail.com', 'accounts']) {
        firstLaunch.set(key, '{"uri":null,"expiresAt":0}');
      }
      jest.requireActual<typeof import('@/features/avatars/avatarCache')>('@/features/avatars/avatarCache').cachedAvatar('kept@gmail.com');
      expect(firstLaunch.getAllKeys().sort()).toEqual(['accounts', 'avatar4:kept@gmail.com', 'avatarCacheVersion']);
    });
    jest.isolateModules(() => {
      const { storage: laterLaunch } = jest.requireActual<typeof import('@/storage')>('@/storage');
      laterLaunch.set('avatarCacheVersion', 4);
      laterLaunch.set('avatar3:old@gmail.com', '{"uri":null,"expiresAt":0}');
      const getAllKeys = jest.spyOn(laterLaunch, 'getAllKeys');
      jest.requireActual<typeof import('@/features/avatars/avatarCache')>('@/features/avatars/avatarCache').cachedAvatar('kept@gmail.com');
      expect(getAllKeys).not.toHaveBeenCalled();
      expect(laterLaunch.contains('avatar3:old@gmail.com')).toBe(true);
    });
  });

  it('stores the result under the avatar4 key', async () => {
    serve({});
    await loadAvatar('key@gmail.com');

    expect(storage.getString('avatar4:key@gmail.com')).toBeDefined();
    expect(storage.getString('avatar3:key@gmail.com')).toBeUndefined();
  });
});
