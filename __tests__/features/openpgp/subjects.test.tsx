import { Alert } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';

import { OpenPgpSetting } from '@/features/openpgp/OpenPgpSetting';
import { ThreadRow } from '@/features/threads/components/ThreadRow';
import { useDecryptedSubjectStore } from '@/stores/decryptedSubjectStore';
import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';

import { openPgp } from '../../../modules/openpgp';
import { makeEmail } from '../../helpers/fixtures';
import { renderWithProviders } from '../../helpers/render';

jest.mock('../../../modules/openpgp', () => ({
  openPgp: { listProviders: jest.fn(() => [{ packageName: 'keychain', label: 'OpenKeychain' }]), checkAccess: jest.fn() },
}));

describe('encrypted subjects', () => {
  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => {
    jest.clearAllMocks();
    useDecryptedSubjectStore.setState({ subjects: {} });
    useSettingsStore.setState({ openPgpProvider: '', openPgpEncryptSubject: false, openPgpSubjectAsked: false });
  });

  it('shows the real subject in the list once it was decrypted', () => {
    const latest = makeEmail({ subject: '[...]' });
    const thread = { key: 't', threadId: 't', mailboxId: 'm', accountId: 'a', latest, messageCount: 1, unreadCount: 0 };
    renderWithProviders(<ThreadRow thread={thread as never} onOpen={jest.fn()} />);
    expect(screen.getByText('[...]')).toBeTruthy();

    act(() => useDecryptedSubjectStore.getState().show(latest.id, 'Merger plans'));
    expect(screen.getByText('Merger plans')).toBeTruthy();
  });

  it('is off until chosen, and offered when OpenPGP is first switched on', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    jest.mocked(openPgp!.checkAccess).mockResolvedValue({ kind: 'granted' });
    renderWithProviders(<OpenPgpSetting />);
    expect(screen.queryByText('Encrypt subjects')).toBeNull();

    await act(async () => fireEvent.press(screen.getByText('OpenPGP app')));
    await act(async () => fireEvent.press(screen.getByText('OpenKeychain')));
    expect(alert).toHaveBeenCalledWith('Encrypt subjects too?', expect.any(String), expect.any(Array));
    expect(useSettingsStore.getState().openPgpEncryptSubject).toBe(false);
    expect(screen.getByText('Encrypt subjects')).toBeTruthy();

    act(() => alert.mock.calls[0][2]![1].onPress!());
    expect(useSettingsStore.getState()).toMatchObject({ openPgpEncryptSubject: true, openPgpSubjectAsked: true });
  });
});
