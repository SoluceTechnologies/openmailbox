import { requestAccess } from '@/features/openpgp/requestAccess';

import { openPgp } from '../../../modules/openpgp';

jest.mock('../../../modules/openpgp', () => ({ openPgp: { checkAccess: jest.fn(), openProviderScreen: jest.fn() } }));

const check = jest.mocked(openPgp!.checkAccess);
const openScreen = jest.mocked(openPgp!.openProviderScreen);

describe('requestAccess', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows nothing when access was already given', async () => {
    check.mockResolvedValue({ kind: 'granted' });
    await expect(requestAccess('keychain')).resolves.toBe(true);
    expect(openScreen).not.toHaveBeenCalled();
  });

  it('shows the provider screen and tells whether the user allowed it', async () => {
    check.mockResolvedValue({ kind: 'interaction', screen: 's1' });
    openScreen.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(requestAccess('keychain')).resolves.toBe(true);
    await expect(requestAccess('keychain')).resolves.toBe(false);
    expect(openScreen).toHaveBeenCalledWith('s1');
  });

  it('is refused when the provider cannot be reached', async () => {
    check.mockResolvedValueOnce({ kind: 'unavailable' }).mockRejectedValueOnce(new Error('gone'));
    await expect(requestAccess('keychain')).resolves.toBe(false);
    await expect(requestAccess('keychain')).resolves.toBe(false);
  });
});
