import { Text } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { mailCore } from '@/core/mailCore';
import { EncryptedMessage } from '@/features/openpgp/EncryptedMessage';
import { useDecryptedSubjectStore } from '@/stores/decryptedSubjectStore';
import { useSettingsStore } from '@/stores/settingsStore';

import { openPgp } from '../../../modules/openpgp';
import { renderWithProviders } from '../../helpers/render';

jest.mock('../../../modules/openpgp', () => ({
  openPgp: { listProviders: jest.fn(), decrypt: jest.fn(), openProviderScreen: jest.fn() },
}));

const decrypt = jest.mocked(openPgp!.decrypt);
const openScreen = jest.mocked(openPgp!.openProviderScreen);
const decrypted = { kind: 'decrypted' as const, data: new Uint8Array([1, 2, 3]), signature: null };

const message = () =>
  renderWithProviders(<EncryptedMessage emailId="1" sender="alice@example.com" renderContent={(body) => <Text>{body.text}</Text>} />);

describe('EncryptedMessage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsStore.setState({ openPgpProvider: 'org.sufficientlysecure.keychain' });
  });

  it('starts decrypting when the message is opened', async () => {
    decrypt.mockResolvedValue(decrypted);
    message();

    expect(await screen.findByText('Secret text')).toBeTruthy();
    expect(decrypt).toHaveBeenCalledTimes(1);
  });

  it('hands on an encrypted subject for titles and lists', async () => {
    decrypt.mockResolvedValue(decrypted);
    jest.mocked(mailCore().protectedSubject).mockReturnValueOnce('Merger plans');
    const view = message();

    expect(await screen.findByText('Secret text')).toBeTruthy();
    // for the title of the thread, not repeated above the message
    expect(useDecryptedSubjectStore.getState().subjects).toEqual({ '1': 'Merger plans' });
    expect(screen.queryByText('Merger plans')).toBeNull();
    // kept for the lists after the message is closed, as long as the app runs
    view.unmount();
    expect(useDecryptedSubjectStore.getState().subjects).toEqual({ '1': 'Merger plans' });
  });

  it('points to the settings when no provider is chosen', () => {
    useSettingsStore.setState({ openPgpProvider: '' });
    message();
    expect(screen.getByText(/Choose an OpenPGP app/)).toBeTruthy();
    expect(screen.queryByText('Decrypt')).toBeNull();
    expect(mailCore().saveEncryptedPart).not.toHaveBeenCalled();
  });

  it('shows the password screen, then repeats the request with its answer', async () => {
    decrypt.mockResolvedValueOnce({ kind: 'interaction', screen: 's1' }).mockResolvedValue(decrypted);
    openScreen.mockResolvedValue(true);
    message();

    expect(await screen.findByText('Secret text')).toBeTruthy();
    expect(openScreen).toHaveBeenCalledWith('s1');
    expect(decrypt).toHaveBeenLastCalledWith(
      'org.sufficientlysecure.keychain',
      '/cache/attachments/1-encrypted.asc',
      'alice@example.com',
      's1',
    );
    expect(screen.getByText('Not signed')).toBeTruthy();
    expect(screen.queryByText('Decrypt')).toBeNull();
  });

  it('stays encrypted when the password screen is dismissed, until asked again', async () => {
    decrypt.mockResolvedValue({ kind: 'interaction', screen: 's1' });
    openScreen.mockResolvedValue(false);
    message();

    const again = await screen.findByText('Decrypt');
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Secret text')).toBeNull();

    decrypt.mockResolvedValue(decrypted);
    fireEvent.press(again);
    expect(await screen.findByText('Secret text')).toBeTruthy();
  });

  it('shows one provider screen at a time', async () => {
    let finish: (completed: boolean) => void = () => undefined;
    decrypt.mockResolvedValue({ kind: 'interaction', screen: 's1' });
    openScreen.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve))).mockResolvedValue(false);
    message();
    message();

    await waitFor(() => expect(openScreen).toHaveBeenCalledTimes(1));
    expect(decrypt).toHaveBeenCalledTimes(1);
    finish(false);
    await waitFor(() => expect(openScreen).toHaveBeenCalledTimes(2));
  });

  it('warns when the signature inside is from someone else', async () => {
    decrypt.mockResolvedValue({
      ...decrypted,
      signature: { kind: 'result', status: 'confirmed', senderMismatch: true, keyId: 'AB', userId: 'Mallory', screen: null },
    });
    message();

    expect(await screen.findByText('Signed by a key that does not belong to the sender')).toBeTruthy();
  });

  it('says so when decrypting fails', async () => {
    decrypt.mockResolvedValue({ kind: 'error', message: 'no key' });
    message();

    expect(await screen.findByText('The message could not be decrypted')).toBeTruthy();
    expect(screen.queryByText('Secret text')).toBeNull();
  });
});
