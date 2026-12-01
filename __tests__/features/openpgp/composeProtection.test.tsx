import { Alert } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import ComposeScreen from '../../../app/compose';
import { queryClient, queryKeys } from '@/core/queryClient';
import { useDecryptedSubjectStore } from '@/stores/decryptedSubjectStore';
import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';

import { openPgp } from '../../../modules/openpgp';
import { core, makeAccount, makeEmail } from '../../helpers/fixtures';
import { renderWithProviders } from '../../helpers/render';

let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  router: { back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('../../../modules/openpgp', () => ({
  openPgp: {
    selectKey: jest.fn(),
    sign: jest.fn(),
    encrypt: jest.fn(),
    decrypt: jest.fn(),
    openProviderScreen: jest.fn(),
    recipientKeys: jest.fn(),
    publicKey: jest.fn(),
  },
}));

const provider = jest.mocked(openPgp!);
const account = makeAccount();
const KEY = '0123456789ABCDEF';
const withKey = (signByDefault: boolean) =>
  useSettingsStore.setState({ openPgpKeys: { [account.email.toLowerCase()]: { keyId: KEY, signByDefault } } });
const encryptedBody = { text: '', bcc: [], hasRemoteContent: false, pgpSigned: false, pgpEncrypted: true, attachments: [] };

/** A public key holding one user id packet. */
const keyOf = (userId: string) => {
  const name = new TextEncoder().encode(userId);
  return { kind: 'publicKey' as const, data: new Uint8Array([0xcd, name.length, ...name]) };
};
const BOB = 'FEDCBA9876543210';

async function send() {
  fireEvent.changeText(screen.getByLabelText('To'), 'bob@example.org');
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
}

describe('composer protection', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    mockParams = {};
    queryClient.clear();
    useSettingsStore.setState({ defaultAccountId: null, signatures: {}, sentFromFooter: false, openPgpProvider: 'keychain', openPgpKeys: {} });
    queryClient.setQueryData(queryKeys.accounts, [account]);
    provider.recipientKeys.mockResolvedValue({ kind: 'keys', keyIds: [BOB] });
    provider.publicKey.mockResolvedValue(keyOf('Bob <bob@example.org>'));
  });

  it('sends as usual when neither is on', async () => {
    renderWithProviders(<ComposeScreen />);
    await send();
    await waitFor(() => expect(core.send).toHaveBeenCalled());
    expect(core.sendProtected).not.toHaveBeenCalled();
  });

  it('asks for a key when signing is switched on without one', async () => {
    provider.selectKey.mockResolvedValue({ kind: 'key', keyId: KEY });
    renderWithProviders(<ComposeScreen />);
    await act(async () => fireEvent.press(screen.getByText('Sign')));

    expect(provider.selectKey).toHaveBeenCalledWith('keychain', account.email, null);
    expect(useSettingsStore.getState().openPgpKeys[account.email.toLowerCase()].keyId).toBe(KEY);
  });

  it('signs by default with the key of the sender', async () => {
    withKey(true);
    provider.sign.mockResolvedValue({ kind: 'signed', signature: new Uint8Array([1]), micalg: 'pgp-sha256' });
    renderWithProviders(<ComposeScreen />);
    await send();

    await waitFor(() => expect(core.sendProtected).toHaveBeenCalled());
    expect(provider.sign).toHaveBeenCalledWith('keychain', expect.any(Uint8Array), KEY, null);
    expect(core.send).not.toHaveBeenCalled();
  });

  it('encrypts and signs, to the key of each recipient', async () => {
    withKey(false);
    provider.encrypt.mockResolvedValue({ kind: 'encrypted', data: new Uint8Array([1]) });
    renderWithProviders(<ComposeScreen />);
    await act(async () => fireEvent.press(screen.getByText('Encrypt')));
    await send();

    await waitFor(() => expect(core.sendProtected).toHaveBeenCalled());
    expect(provider.encrypt).toHaveBeenCalledWith('keychain', expect.any(Uint8Array), KEY, true, [BOB], null);
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it.each([
    ['the provider fails', async () => provider.encrypt.mockResolvedValue({ kind: 'error', message: 'no key for bob' })],
    [
      'the user closes its screen',
      async () => {
        provider.encrypt.mockResolvedValue({ kind: 'interaction', screen: 's1' });
        provider.openProviderScreen.mockResolvedValue(false);
      },
    ],
  ])('sends nothing when %s', async (_name, arrange) => {
    withKey(false);
    await arrange();
    renderWithProviders(<ComposeScreen />);
    await act(async () => fireEvent.press(screen.getByText('Encrypt')));
    await send();

    await waitFor(() => expect(provider.encrypt).toHaveBeenCalled());
    expect(core.send).not.toHaveBeenCalled();
    expect(core.sendProtected).not.toHaveBeenCalled();
  });

  it('lets signing be switched off for encrypted mail', async () => {
    withKey(false);
    provider.encrypt.mockResolvedValue({ kind: 'encrypted', data: new Uint8Array([1]) });
    renderWithProviders(<ComposeScreen />);
    await act(async () => fireEvent.press(screen.getByText('Encrypt')));
    await act(async () => fireEvent.press(screen.getByText('Sign')));
    await send();

    await waitFor(() => expect(provider.encrypt).toHaveBeenCalled());
    expect(provider.encrypt.mock.calls[0][3]).toBe(false);
  });

  it.each([
    ['Cancel', 0],
    ['Send anyway', 1],
  ])('asks before using a key of someone else, and does as told by "%s"', async (answer, sent) => {
    withKey(false);
    provider.publicKey.mockResolvedValue(keyOf('Mallory <mallory@example.org>'));
    provider.encrypt.mockResolvedValue({ kind: 'encrypted', data: new Uint8Array([1]) });
    jest.mocked(Alert.alert).mockImplementation((_title, _message, buttons) => buttons?.find((button) => button.text === answer)?.onPress?.());
    renderWithProviders(<ComposeScreen />);
    await act(async () => fireEvent.press(screen.getByText('Encrypt')));
    await send();

    await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
    expect(jest.mocked(Alert.alert).mock.calls[0][1]).toContain('Mallory');
    await waitFor(() => expect(core.sendProtected).toHaveBeenCalledTimes(sent));
    expect(core.send).not.toHaveBeenCalled();
  });

  it('sends nothing when a recipient has no key and none is chosen', async () => {
    withKey(false);
    provider.recipientKeys.mockResolvedValue({ kind: 'interaction', screen: 's1' });
    provider.openProviderScreen.mockResolvedValue(false);
    renderWithProviders(<ComposeScreen />);
    await act(async () => fireEvent.press(screen.getByText('Encrypt')));
    await send();

    await waitFor(() => expect(provider.openProviderScreen).toHaveBeenCalledWith('s1'));
    expect(provider.encrypt).not.toHaveBeenCalled();
    expect(core.send).not.toHaveBeenCalled();
    expect(core.sendProtected).not.toHaveBeenCalled();
  });

  it('suggests encrypting when every recipient has a key', async () => {
    mockParams = { to: 'bob@example.org' };
    renderWithProviders(<ComposeScreen />);

    fireEvent.press(await screen.findByText('Everyone has a key: tap to encrypt'));
    expect(provider.openProviderScreen).not.toHaveBeenCalled();
  });

  it.each([true, false])('encrypts the subject too when that is set: %s', async (hide) => {
    withKey(false);
    useSettingsStore.setState({ openPgpEncryptSubject: hide });
    provider.encrypt.mockResolvedValue({ kind: 'encrypted', data: new Uint8Array([1]) });
    renderWithProviders(<ComposeScreen />);
    await act(async () => fireEvent.press(screen.getByText('Encrypt')));
    await send();
    await waitFor(() => expect(core.prepareProtected).toHaveBeenLastCalledWith(expect.anything(), false, hide));
    useSettingsStore.setState({ openPgpEncryptSubject: false });
  });

  it('answers with the decrypted subject, and asks before sending it readable', async () => {
    useDecryptedSubjectStore.setState({ subjects: { 'email-1': 'Merger plans' } });
    mockParams = { mode: 'reply', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
    core.threadEmails.mockResolvedValue([makeEmail({ subject: '[...]' })]);
    core.body.mockResolvedValue(encryptedBody);
    renderWithProviders(<ComposeScreen />);
    expect(await screen.findByDisplayValue('Re: Merger plans')).toBeTruthy();
    jest.mocked(Alert.alert).mockImplementation((_title, _message, buttons) => buttons?.find((button) => button.text === 'Cancel')?.onPress?.());

    await act(async () => fireEvent.press(screen.getByText('Encrypt')));
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));

    await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
    expect(jest.mocked(Alert.alert).mock.calls[0][0]).toBe('Subject will be readable');
    expect(core.send).not.toHaveBeenCalled();
    useDecryptedSubjectStore.setState({ subjects: {} });
  });

  it('encrypts replies to encrypted mail', async () => {
    withKey(false);
    mockParams = { mode: 'reply', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
    core.threadEmails.mockResolvedValue([makeEmail()]);
    core.body.mockResolvedValue(encryptedBody);
    provider.encrypt.mockResolvedValue({ kind: 'encrypted', data: new Uint8Array([1]) });
    renderWithProviders(<ComposeScreen />);

    expect(await screen.findByText('The subject and addresses are not encrypted')).toBeTruthy();
  });

  it('opens an encrypted draft by decrypting it', async () => {
    withKey(false);
    mockParams = { mode: 'draft', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-drafts' };
    core.threadEmails.mockResolvedValue([makeEmail()]);
    core.body.mockResolvedValue(encryptedBody);
    provider.decrypt.mockResolvedValue({ kind: 'decrypted', data: new Uint8Array([1]), signature: null });
    renderWithProviders(<ComposeScreen />);

    await waitFor(() => expect(core.renderDecrypted).toHaveBeenCalled());
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('leaves an encrypted draft alone when it cannot be decrypted', async () => {
    mockParams = { mode: 'draft', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-drafts' };
    core.threadEmails.mockResolvedValue([makeEmail()]);
    core.body.mockResolvedValue(encryptedBody);
    provider.decrypt.mockResolvedValue({ kind: 'error', message: null });
    renderWithProviders(<ComposeScreen />);

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('This encrypted draft could not be opened'));
    expect(core.saveDraft).not.toHaveBeenCalled();
  });
});
