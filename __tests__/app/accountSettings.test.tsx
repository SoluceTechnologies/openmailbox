import { Alert } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import { Authentication, CoreError, Security, ServerKind, SyncErrorKind, SyncStatus } from '@openmailbox/mail-core';

import AccountSettingsScreen from '../../app/settings/account/[id]';
import { queryClient, queryKeys } from '@/core/queryClient';
import { readSecret, saveSecret, smtpSecretId } from '@/core/secrets';
import { useSignatureEditor } from '@/features/signatures/signatureEditorStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useSyncStore } from '@/stores/syncStore';
import i18n from '@/utils/i18n';

import { core, makeAccount, makeUntrustedCertificate } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => mockRouter,
  router: { back: () => mockRouter.back(), replace: (href: string) => mockRouter.replace(href), canGoBack: () => true },
  useLocalSearchParams: () => ({ id: 'account-1' }),
}));

describe('account settings', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  beforeEach(() => {
    jest.clearAllMocks();
    useSyncStore.setState({ statuses: {}, authRequired: { 'account-1': true } });
    queryClient.setQueryData(queryKeys.accounts, [makeAccount()]);
  });

  it('shows the servers the account uses', () => {
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.getByText('imap.example.com:993 · SSL/TLS')).toBeOnTheScreen();
    expect(screen.getByText('smtp.example.com:465 · SSL/TLS')).toBeOnTheScreen();
  });

  it('opens the server settings of a password account', () => {
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(screen.getByRole('button', { name: 'Incoming Mail (IMAP)' }));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/settings/servers', params: { accountId: 'account-1' } });
  });

  it('shows the servers of an OAuth account without editing them', () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount({ authentication: Authentication.Microsoft })]);
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.getByText('Incoming Mail (IMAP)')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Incoming Mail (IMAP)' })).toBeNull();
  });

  it('names the account in the app apart from the name recipients see', () => {
    useSettingsStore.setState({ accountNames: {} });
    renderWithProviders(<AccountSettingsScreen />);
    const name = screen.getByLabelText('Account Name');
    expect(name).toHaveProp('placeholder', 'alice@example.com');
    expect(screen.getAllByText('alice@example.com').length).toBeGreaterThan(0);
    fireEvent.changeText(name, 'Work');
    expect(useSettingsStore.getState().accountNames['account-1']).toBe('Work');
    expect(screen.getByText('Work')).toBeOnTheScreen();
    expect(core.renameAccount).not.toHaveBeenCalled();
  });

  it('picks the color that marks the account from its row', async () => {
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.queryByRole('radio', { name: 'Mint' })).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Color, Green' }));
    expect(screen.getByRole('radio', { name: 'Green' })).toBeChecked();
    fireEvent.press(screen.getByRole('radio', { name: 'Mint' }));
    expect(core.setAccountColor).toHaveBeenCalledWith('account-1', 10);
    expect(await screen.findByRole('button', { name: 'Color, Mint' })).toBeOnTheScreen();
  });

  it('shows the whole address of the account as text', () => {
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.queryByDisplayValue('alice@example.com')).toBeNull();
    expect(screen.getByText('Email')).toBeOnTheScreen();
    expect(screen.getAllByText('alice@example.com').length).toBeGreaterThanOrEqual(2);
  });

  it('signs in again only once while a sign-in is running', async () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount({ authentication: Authentication.Microsoft })]);
    core.beginAccountSignIn.mockReturnValue({ url: 'https://login.microsoftonline.com/authorize', redirectUri: 'openmailbox://oauth' });
    (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValue({ type: 'success', url: 'openmailbox://oauth?code=c' });
    let finish: () => void = () => undefined;
    core.reauthorize.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    renderWithProviders(<AccountSettingsScreen />);

    fireEvent.press(screen.getByRole('button', { name: 'Sign in Again' }));
    await waitFor(() => expect(core.reauthorize).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Sign in Again' })).toBeNull();
    expect(screen.getByTestId('sign-in-again-progress')).toBeOnTheScreen();

    await act(async () => finish());
    expect(await screen.findByText('Signed in.')).toBeOnTheScreen();
    expect(core.beginAccountSignIn).toHaveBeenCalledTimes(1);
  });

  it('lists sender identities and opens them', () => {
    useSettingsStore.setState({ identities: { 'account-1': [{ id: 'identity-1', name: 'Support', email: 'info@example.com', signature: { html: '', text: '' } }] } });
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(screen.getByText('info@example.com'));
    expect(mockRouter.push).toHaveBeenLastCalledWith({
      pathname: '/settings/identity',
      params: { accountId: 'account-1', identityId: 'identity-1' },
    });
    fireEvent.press(screen.getByText('Add Identity'));
    expect(mockRouter.push).toHaveBeenLastCalledWith({ pathname: '/settings/identity', params: { accountId: 'account-1' } });
  });

  it('changes the sender name when its field is left', () => {
    renderWithProviders(<AccountSettingsScreen />);
    const name = screen.getByLabelText('Sender Name');
    fireEvent.changeText(name, '  Alice D.  ');
    fireEvent(name, 'blur');
    expect(core.renameAccount).toHaveBeenCalledWith('account-1', 'Alice D.');
  });

  it('shows the outgoing username of an account that signs in to its outgoing server apart', () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount({ smtpUsername: 'alice-smtp' })]);
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.getByText('Outgoing Username')).toBeOnTheScreen();
    expect(screen.getByText('alice-smtp')).toBeOnTheScreen();
  });

  it('shows no outgoing username when the outgoing server shares the incoming sign-in', () => {
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.queryByText('Outgoing Username')).toBeNull();
  });

  it('changes the password from the servers', () => {
    useSyncStore.setState({ authRequired: {} });
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.queryByText('Update Password')).toBeNull();
    expect(screen.queryByText(i18n.t('accounts.reconnectRequired'))).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Password' }));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/settings/servers', params: { accountId: 'account-1' } });
  });

  it('asks for the password again under the servers once the server rejects it', () => {
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.getByText('Required')).toBeOnTheScreen();
    expect(screen.getByText(i18n.t('accounts.reconnectRequired'))).toBeOnTheScreen();
  });

  it('signs in again on the provider page for an account added that way', async () => {
    queryClient.setQueryData(queryKeys.accounts, [
      makeAccount({
        authentication: Authentication.Microsoft,
        imap: { host: 'outlook.office365.com', port: 993, security: Security.Tls },
      }),
    ]);
    core.beginAccountSignIn.mockReturnValue({ url: 'https://login.microsoftonline.com/authorize', redirectUri: 'openmailbox://oauth' });
    (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValue({ type: 'success', url: 'openmailbox://oauth?code=c' });
    renderWithProviders(<AccountSettingsScreen />);
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.getByText('Microsoft asks you to sign in again to resume syncing.')).toBeOnTheScreen();

    fireEvent.press(screen.getByRole('button', { name: 'Sign in Again' }));

    await waitFor(() => expect(core.reauthorize).toHaveBeenCalledWith('account-1', 'openmailbox://oauth?code=c'));
    expect(core.beginAccountSignIn).toHaveBeenCalledWith('account-1');
    expect(await screen.findByText('Signed in.')).toBeOnTheScreen();
    expect(useSyncStore.getState().authRequired['account-1']).toBe(false);
  });

  it('says why signing in again failed and stays quiet when it was cancelled', async () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount({ authentication: Authentication.Microsoft })]);
    core.beginAccountSignIn.mockReturnValue({ url: 'https://login.microsoftonline.com/authorize', redirectUri: 'openmailbox://oauth' });
    (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValue({ type: 'cancel' });
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(screen.getByRole('button', { name: 'Sign in Again' }));
    await waitFor(() => expect(WebBrowser.openAuthSessionAsync).toHaveBeenCalled());
    expect(core.reauthorize).not.toHaveBeenCalled();

    (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValue({ type: 'success', url: 'openmailbox://oauth?code=c' });
    core.reauthorize.mockRejectedValueOnce(new CoreError.InvalidInput({ message: 'signed in as bob@outlook.com' }));
    fireEvent.press(screen.getByRole('button', { name: 'Sign in Again' }));
    expect(await screen.findByText(/signed in as bob@outlook.com/)).toBeOnTheScreen();
  });

  it('edits the account signature in the signature editor', () => {
    useSettingsStore.getState().setSignature('account-1', { html: 'Charles', text: 'Charles' });
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(screen.getByRole('button', { name: i18n.t('accounts.editSignature') }));
    expect(mockRouter.push).toHaveBeenCalledWith('/signature');
    expect(useSignatureEditor.getState().value).toEqual({ html: 'Charles', text: 'Charles' });

    act(() => useSignatureEditor.getState().onDone!({ html: '<b>Charles</b><br>Soluce', text: 'Charles\nSoluce' }));
    expect(useSettingsStore.getState().signatures['account-1']).toEqual({ html: '<b>Charles</b><br>Soluce', text: 'Charles\nSoluce' });
  });

  it('removes the account and its password after confirmation', async () => {
    await saveSecret(smtpSecretId('account-1'), 'smtp-secret');
    useSettingsStore.getState().setSignature('account-1', { html: 'Charles', text: 'Charles' });
    useSettingsStore.getState().setAccountNotified('account-1', false);
    useSettingsStore.getState().setAccountName('account-1', 'Work');
    const alert = jest.spyOn(Alert, 'alert');
    renderWithProviders(<AccountSettingsScreen />);
    fireEvent.press(screen.getByRole('button', { name: 'Remove Account' }));

    const buttons = alert.mock.calls[0][2]!;
    await act(async () => {
      await buttons.find((button) => button.style === 'destructive')!.onPress!();
    });
    expect(mockRouter.back).toHaveBeenCalled();
    expect(core.removeAccount).toHaveBeenCalledWith('account-1');
    expect(await readSecret('account-1')).toBeNull();
    expect(await readSecret(smtpSecretId('account-1'))).toBeNull();
    expect(useSettingsStore.getState().signatures['account-1']).toBeUndefined();
    expect(useSettingsStore.getState().silencedAccountIds).not.toContain('account-1');
    expect(useSettingsStore.getState().accountNames['account-1']).toBeUndefined();
  });

  describe('when a server certificate cannot be verified', () => {
    const untrusted = makeUntrustedCertificate({ previouslyTrusted: true });
    const failed = new SyncStatus.Failed({
      kind: SyncErrorKind.UntrustedCertificate,
      message: 'untrusted certificate for imap.example.com:993',
      certificate: untrusted,
    });

    beforeEach(() => {
      useSyncStore.setState({ statuses: {}, authRequired: {}, untrustedCertificates: {} });
      act(() => useSyncStore.getState().setStatus('account-1', failed));
    });

    it('says the certificate changed and trusts the new one after review', async () => {
      renderWithProviders(<AccountSettingsScreen />);
      expect(screen.getByText(/^Certificate changed/)).toBeOnTheScreen();

      fireEvent.press(screen.getByRole('button', { name: 'Review Certificate' }));
      expect(screen.getByText('Certificate Changed')).toBeOnTheScreen();
      fireEvent.press(screen.getByRole('button', { name: 'Trust' }));

      await waitFor(() =>
        expect(core.trustCertificate).toHaveBeenCalledWith('account-1', ServerKind.Imap, untrusted.certificate.sha256),
      );
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Review Certificate' })).toBeNull());
      expect(screen.queryByText('Certificate Changed')).toBeNull();
    });

    it('shows only the label, not the raw message, for an untrusted certificate', () => {
      renderWithProviders(<AccountSettingsScreen />);
      expect(screen.getByText(i18n.t('sync.certificateChanged'))).toBeOnTheScreen();
      expect(screen.queryByText(/untrusted certificate for imap/)).toBeNull();
    });

    it('keeps the label and message for other failures', () => {
      act(() =>
        useSyncStore.getState().setStatus('account-1', new SyncStatus.Failed({ kind: SyncErrorKind.Network, message: 'timeout' })),
      );
      renderWithProviders(<AccountSettingsScreen />);
      expect(screen.getByText(`${i18n.t('sync.failed')} · timeout`)).toBeOnTheScreen();
    });

    it('closes the review without trusting anything', () => {
      renderWithProviders(<AccountSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: 'Review Certificate' }));
      fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText('Certificate Changed')).toBeNull();
      expect(core.trustCertificate).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Review Certificate' })).toBeOnTheScreen();
    });

    it('keeps the review while the account checks for mail again', () => {
      renderWithProviders(<AccountSettingsScreen />);
      act(() => useSyncStore.getState().setStatus('account-1', new SyncStatus.Syncing()));
      act(() =>
        useSyncStore.getState().setStatus('account-1', new SyncStatus.Failed({ kind: SyncErrorKind.Network, message: 'timeout' })),
      );
      expect(screen.getByRole('button', { name: 'Review Certificate' })).toBeOnTheScreen();
      act(() => useSyncStore.getState().setStatus('account-1', new SyncStatus.Idle({ lastSyncedAt: 1 })));
      expect(screen.queryByRole('button', { name: 'Review Certificate' })).toBeNull();
    });

    it('offers no review for an account signed in through its provider', () => {
      queryClient.setQueryData(queryKeys.accounts, [makeAccount({ authentication: Authentication.Microsoft })]);
      renderWithProviders(<AccountSettingsScreen />);
      expect(screen.queryByRole('button', { name: 'Review Certificate' })).toBeNull();
    });

    it('says why the certificate could not be trusted', async () => {
      core.trustCertificate.mockRejectedValueOnce(new CoreError.Storage({ message: 'disk full' }));
      renderWithProviders(<AccountSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: 'Review Certificate' }));
      fireEvent.press(screen.getByRole('button', { name: 'Trust' }));
      expect(await screen.findByText(i18n.t('errors.generic'))).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Review Certificate' })).toBeOnTheScreen();
    });

    it('keeps a newer certificate that arrives while the trust is being saved', async () => {
      let finishTrust: () => void = () => {};
      core.trustCertificate.mockReturnValueOnce(new Promise<void>((resolve) => (finishTrust = resolve)));
      renderWithProviders(<AccountSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: 'Review Certificate' }));
      fireEvent.press(screen.getByRole('button', { name: 'Trust' }));

      const newerCertificate = makeUntrustedCertificate({
        previouslyTrusted: true,
        certificate: { ...untrusted.certificate, sha256: 'ff'.repeat(32) },
      });
      act(() =>
        useSyncStore.getState().setStatus(
          'account-1',
          new SyncStatus.Failed({ kind: SyncErrorKind.UntrustedCertificate, message: 'changed again', certificate: newerCertificate }),
        ),
      );
      await act(async () => finishTrust());

      expect(useSyncStore.getState().untrustedCertificates['account-1']).toEqual(newerCertificate);
    });

    it('cannot be reviewed again while the trust is being saved', async () => {
      let finishTrust: () => void = () => {};
      core.trustCertificate.mockReturnValueOnce(new Promise<void>((resolve) => (finishTrust = resolve)));
      renderWithProviders(<AccountSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: 'Review Certificate' }));
      fireEvent.press(screen.getByRole('button', { name: 'Trust' }));

      expect(screen.queryByRole('button', { name: 'Review Certificate' })).toBeNull();
      await act(async () => finishTrust());
    });

    it('removes an earlier trust error once the certificate is trusted', async () => {
      core.trustCertificate.mockRejectedValueOnce(new CoreError.Storage({ message: 'disk full' }));
      renderWithProviders(<AccountSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: 'Review Certificate' }));
      fireEvent.press(screen.getByRole('button', { name: 'Trust' }));
      expect(await screen.findByText(i18n.t('errors.generic'))).toBeOnTheScreen();

      fireEvent.press(screen.getByRole('button', { name: 'Review Certificate' }));
      fireEvent.press(screen.getByRole('button', { name: 'Trust' }));

      await waitFor(() => expect(screen.queryByText(i18n.t('errors.generic'))).toBeNull());
    });

    it('forgets the certificate with the account', async () => {
      const alert = jest.spyOn(Alert, 'alert');
      renderWithProviders(<AccountSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: 'Remove Account' }));
      await act(async () => {
        await alert.mock.calls[0][2]!.find((button) => button.style === 'destructive')!.onPress!();
      });
      expect(useSyncStore.getState().untrustedCertificates['account-1']).toBeUndefined();
    });
  });
});
