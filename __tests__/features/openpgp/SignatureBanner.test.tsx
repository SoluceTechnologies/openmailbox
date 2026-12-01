import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { mailCore } from '@/core/mailCore';
import { SignatureBanner } from '@/features/openpgp/SignatureBanner';
import { useSettingsStore } from '@/stores/settingsStore';

import { openPgp } from '../../../modules/openpgp';
import { renderWithProviders } from '../../helpers/render';

jest.mock('../../../modules/openpgp', () => ({
  openPgp: { listProviders: jest.fn(), verifyDetached: jest.fn(), openProviderScreen: jest.fn(async () => true) },
}));

const verify = jest.mocked(openPgp!.verifyDetached);
const banner = () => renderWithProviders(<SignatureBanner emailId="1" sender="alice@example.com" />);

describe('SignatureBanner', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsStore.setState({ openPgpProvider: 'org.sufficientlysecure.keychain' });
  });

  it('does nothing until a provider is chosen', () => {
    useSettingsStore.setState({ openPgpProvider: '' });
    banner();
    expect(screen.queryByText(/signature/i)).toBeNull();
    expect(mailCore().saveSignedParts).not.toHaveBeenCalled();
  });

  it('asks the provider with the signed files and the sender, and shows the signer', async () => {
    verify.mockResolvedValue({
      kind: 'result',
      status: 'confirmed',
      senderMismatch: false,
      keyId: '0123456789ABCDEF',
      userId: 'Alice',
      screen: null,
    });
    banner();

    expect(await screen.findByText('Verified signature')).toBeTruthy();
    expect(screen.getByText('Alice\n0123456789ABCDEF')).toBeTruthy();
    expect(verify).toHaveBeenCalledWith(
      'org.sufficientlysecure.keychain',
      '/cache/1-signed/content',
      '/cache/1-signed/signature.asc',
      'alice@example.com',
    );
  });

  it('opens the provider only when tapped, then checks again', async () => {
    verify.mockResolvedValueOnce({ kind: 'interaction', screen: 's1' }).mockResolvedValue({ kind: 'unavailable' });
    banner();

    const allow = await screen.findByText('Allow');
    expect(openPgp!.openProviderScreen).not.toHaveBeenCalled();
    fireEvent.press(allow);

    await waitFor(() => expect(openPgp!.openProviderScreen).toHaveBeenCalledWith('s1'));
    expect(await screen.findByText('The OpenPGP app is not available')).toBeTruthy();
  });

  it('can try again when the message could not be downloaded', async () => {
    jest.mocked(mailCore().saveSignedParts).mockRejectedValueOnce(new Error('offline'));
    verify.mockResolvedValue({ kind: 'unavailable' });
    banner();

    fireEvent.press(await screen.findByText('Try again'));
    expect(await screen.findByText('The OpenPGP app is not available')).toBeTruthy();
  });
});
