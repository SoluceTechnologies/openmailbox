import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { CoreError } from '@openmailbox/mail-core';

import { SignInForm } from '@/features/accounts/components/SignInForm';
import { PROVIDERS } from '@/features/accounts/providers';
import i18n from '@/utils/i18n';

import { core, makeAccount, makeUntrustedCertificate } from '../../helpers/fixtures';
import { renderWithProviders } from '../../helpers/render';

jest.mock('expo-router', () => {
  const { createElement } = jest.requireActual('react');
  const { Pressable, Text, View } = jest.requireActual('react-native');
  const actual = jest.requireActual('expo-router');
  const Toolbar = ({ children }: { children: unknown }) => children;
  Toolbar.Button = ({ children, disabled, onPress }: { children: string; disabled?: boolean; onPress: () => void }) =>
    createElement(Pressable, { testID: 'toolbar', accessibilityRole: 'button', disabled, onPress }, createElement(Text, null, children));
  Toolbar.View = ({ children }: { children: unknown }) => createElement(View, { testID: 'toolbar-view' }, children);
  return { ...actual, Stack: { ...actual.Stack, Toolbar } };
});

const yahoo = PROVIDERS.find((provider) => provider.identifier === 'yahoo')!;

describe('SignInForm', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  it('moves Sign In to the navigation bar with native chrome', () => {
    renderWithProviders(<SignInForm provider={yahoo} nativeChrome onDone={jest.fn()} />);
    const [signIn, ...others] = screen.getAllByRole('button', { name: 'Sign In' });
    expect(others).toHaveLength(0);
    expect(signIn.props.testID).toBe('toolbar');
    expect(signIn).toBeDisabled();
    fireEvent.changeText(screen.getByLabelText('Email'), 'alice@yahoo.com');
    fireEvent.changeText(screen.getByLabelText('Password'), 'app-password');
    expect(signIn).toBeEnabled();
  });

  it('shows progress in the navigation bar while signing in', async () => {
    core.addAccount.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<SignInForm provider={yahoo} nativeChrome onDone={jest.fn()} />);
    fireEvent.changeText(screen.getByLabelText('Email'), 'alice@yahoo.com');
    fireEvent.changeText(screen.getByLabelText('Password'), 'app-password');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Sign In' }));
    });
    expect(core.addAccount.mock.calls[0][0]).toMatchObject({ email: 'alice@yahoo.com' });
    expect(screen.queryByRole('button', { name: 'Sign In' })).toBeNull();
    expect(screen.getByTestId('toolbar-view')).toBeOnTheScreen();
  });

  it('signs in trusting a certificate once it is reviewed', async () => {
    const untrusted = makeUntrustedCertificate({ host: 'imap.mail.yahoo.com' });
    const onDone = jest.fn();
    core.addAccount.mockReset();
    core.addAccount.mockRejectedValueOnce(new CoreError.UntrustedCertificate({ certificate: untrusted }));
    core.addAccount.mockResolvedValue(makeAccount({ email: 'alice@yahoo.com' }));
    renderWithProviders(<SignInForm provider={yahoo} onDone={onDone} />);
    fireEvent.changeText(screen.getByLabelText('Email'), 'alice@yahoo.com');
    fireEvent.changeText(screen.getByLabelText('Password'), 'app-password');
    fireEvent.press(screen.getByRole('button', { name: 'Sign In' }));

    expect(await screen.findByText('Cannot Verify Server Identity')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Trust' }));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(core.addAccount.mock.calls[1][0].imap.trustedCertificate).toBe(untrusted.certificate.sha256);
  });
});
