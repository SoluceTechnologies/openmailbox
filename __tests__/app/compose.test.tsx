import { Alert, BackHandler, InputAccessoryView, Platform } from 'react-native';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import ComposeScreen from '../../app/compose';
import { queryClient, queryKeys } from '@/core/queryClient';
import { lightTheme } from '@/theme';
import { forwardedAttachments, pickAttachments } from '@/features/composer/attachments';
import { readSharedContent } from '@/features/composer/shared';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUndoStore } from '@/stores/undoStore';
import i18n from '@/utils/i18n';

import { core, makeAccount, makeEmail } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockPreventRemove = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => mockRouter,
  router: { back: () => mockRouter.back(), replace: (href: string) => mockRouter.replace(href), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('expo-router/react-navigation', () => ({
  ...jest.requireActual('expo-router/react-navigation'),
  usePreventRemove: (prevented: boolean, onAttempt: () => void) => mockPreventRemove(prevented, onAttempt),
}));
jest.mock('@/features/composer/attachments', () => ({
  ...jest.requireActual('@/features/composer/attachments'),
  pickAttachments: jest.fn(),
  forwardedAttachments: jest.fn(async () => []),
}));
jest.mock('@/features/composer/shared', () => ({ readSharedContent: jest.fn() }));

const { enriched } = jest.requireMock('react-native-enriched-html') as { enriched: Record<string, jest.Mock> };
const type = (text: string) => fireEvent(screen.getByTestId('rich-body'), 'changeText', { nativeEvent: { value: text } });
const bodyEvent = (name: string, nativeEvent?: object) => fireEvent(screen.getByTestId('rich-body'), name, nativeEvent && { nativeEvent });
const styles = (active: string[]) =>
  Object.fromEntries(
    ['bold', 'italic', 'underline', 'strikeThrough', 'unorderedList', 'orderedList', 'link'].map((key) => [key, { isActive: active.includes(key), isConflicting: false, isBlocking: false }]),
  );
const leavingIsPrevented = () => mockPreventRemove.mock.lastCall?.[0] as boolean;
const attemptToLeave = () => act(async () => mockPreventRemove.mock.lastCall?.[1]());
const sig = (text: string) => ({ html: text, text });
const DEVIS = { path: '/cache/Devis.pdf', filename: 'Devis.pdf', mimeType: 'application/pdf', size: 52_224 };

async function pickFiles(picked: typeof DEVIS[]) {
  (pickAttachments as jest.Mock).mockResolvedValueOnce(picked);
  fireEvent.press(screen.getByRole('button', { name: i18n.t('compose.attach') }));
  await act(async () => fireEvent.press(await screen.findByText(i18n.t('compose.attachFiles'))));
}

type AlertButtons = { text?: string; onPress?: () => void }[];
const alertButtons = (alert: jest.SpyInstance) => alert.mock.calls[0][2] as AlertButtons;
const pressAlertButton = (alert: jest.SpyInstance, text: string) => alertButtons(alert).find((button) => button.text === text)?.onPress?.();

async function sendTo(address: string) {
  fireEvent.changeText(screen.getByLabelText('To'), address);
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
  await waitFor(() => expect(core.send).toHaveBeenCalled());
  return core.send.mock.calls[0][0];
}

describe('composer', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = {};
    queryClient.clear();
    useSettingsStore.setState({ defaultAccountId: null, signatures: {}, sentFromFooter: false });
    queryClient.setQueryData(queryKeys.accounts, [makeAccount()]);
    enriched.getHTML.mockResolvedValue('<html></html>');
  });

  describe('attachments', () => {
    it('attaches picked files and lets them go again', async () => {
      renderWithProviders(<ComposeScreen />);
      await pickFiles([DEVIS]);
      expect(screen.getByText('Devis.pdf')).toBeOnTheScreen();
      expect(screen.getByText('51 KB')).toBeOnTheScreen();

      fireEvent.press(screen.getByRole('button', { name: i18n.t('compose.removeAttachment', { name: 'Devis.pdf' }) }));
      expect(screen.queryByText('Devis.pdf')).toBeNull();
    });

    it('refuses files that would go past 25 MB', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      await pickFiles([DEVIS]);
      await pickFiles([{ ...DEVIS, filename: 'Scan.pdf', size: 26_200_000 }]);
      expect(alert).toHaveBeenCalledWith(i18n.t('compose.attachmentsTooLarge'));
      expect(screen.queryByText('Scan.pdf')).toBeNull();
      expect(screen.getByText('Devis.pdf')).toBeOnTheScreen();
    });

    it("keeps the original's attachments when forwarding", async () => {
      mockParams = { mode: 'forward', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
      core.threadEmails.mockResolvedValue([makeEmail({ hasAttachment: true })]);
      const original = [{ index: 0, filename: 'Plan.pdf', mimeType: 'application/pdf', size: 1_000 }];
      core.body.mockResolvedValue({ text: 'Voici le plan.', bcc: [], hasRemoteContent: false, attachments: original });
      (forwardedAttachments as jest.Mock).mockResolvedValue([{ ...DEVIS, filename: 'Plan.pdf', size: 1_000 }]);
      renderWithProviders(<ComposeScreen />);

      expect(await screen.findByText('Plan.pdf')).toBeOnTheScreen();
      expect(forwardedAttachments).toHaveBeenCalledWith('email-1', original);
    });

    it("waits for the original's attachments before a forward can be sent, keeping files picked meanwhile", async () => {
      mockParams = { mode: 'forward', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
      core.threadEmails.mockResolvedValue([makeEmail({ hasAttachment: true })]);
      const original = [{ index: 0, filename: 'Plan.pdf', mimeType: 'application/pdf', size: 1_000 }];
      core.body.mockResolvedValue({ text: 'Voici le plan.', bcc: [], hasRemoteContent: false, attachments: original });
      let finish: (attachments: (typeof DEVIS)[]) => void = () => undefined;
      (forwardedAttachments as jest.Mock).mockReturnValue(new Promise((resolve) => (finish = resolve)));
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(forwardedAttachments).toHaveBeenCalled());
      fireEvent.changeText(screen.getByLabelText('To'), 'bob@example.org');

      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
      await pickFiles([DEVIS]);
      await act(async () => finish([{ ...DEVIS, path: '/cache/Plan.pdf', filename: 'Plan.pdf', size: 1_000 }]));

      expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
      expect(screen.getByText('Plan.pdf')).toBeOnTheScreen();
      expect(screen.getByText('Devis.pdf')).toBeOnTheScreen();
    });

    it("says when the original's attachments could not be downloaded", async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      mockParams = { mode: 'forward', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
      core.threadEmails.mockResolvedValue([makeEmail({ hasAttachment: true })]);
      const original = [{ index: 0, filename: 'Plan.pdf', mimeType: 'application/pdf', size: 1_000 }];
      core.body.mockResolvedValue({ text: 'Voici le plan.', bcc: [], hasRemoteContent: false, attachments: original });
      (forwardedAttachments as jest.Mock).mockRejectedValue(new Error('offline'));
      renderWithProviders(<ComposeScreen />);

      await waitFor(() => expect(alert).toHaveBeenCalledWith(i18n.t('compose.forwardedAttachmentsFailed')));
      fireEvent.changeText(screen.getByLabelText('To'), 'bob@example.org');
      expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    });

    it('sends the attached files', async () => {
      renderWithProviders(<ComposeScreen />);
      fireEvent.changeText(screen.getByLabelText('To'), 'bob@example.org');
      await pickFiles([DEVIS]);
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
      await waitFor(() => expect(core.send).toHaveBeenCalled());
      expect(core.send.mock.calls[0][0].attachments).toEqual([
        { path: '/cache/Devis.pdf', filename: 'Devis.pdf', mimeType: 'application/pdf' },
      ]);
    });
  });

  describe('recipients', () => {
    it('blocks sending while an address is invalid', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      fireEvent.changeText(screen.getByLabelText('To'), 'bob@');
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
      expect(alert).toHaveBeenCalledWith(i18n.t('compose.invalidAddresses'), 'bob@');
      expect(core.send).not.toHaveBeenCalled();
    });

    it('sends to the chips and to what is still typed', async () => {
      renderWithProviders(<ComposeScreen />);
      fireEvent.changeText(screen.getByLabelText('To'), 'claire@atlas.example,');
      fireEvent.changeText(screen.getByLabelText('To'), 'nadia@x.org');
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
      await waitFor(() => expect(core.send).toHaveBeenCalled());
      expect(core.send.mock.calls[0][0].to.map((address: { email: string }) => address.email)).toEqual([
        'claire@atlas.example',
        'nadia@x.org',
      ]);
      expect(useUndoStore.getState().entry).toEqual({ label: 'Message sent', moves: [] });
    });
  });

  describe('copies', () => {
    const openCopies = () => fireEvent.press(screen.getByText('Cc/Bcc, From: alice@example.com'));

    it('draws the subject caret in the recipients blue', () => {
      renderWithProviders(<ComposeScreen />);
      expect(screen.getByLabelText('Subject').props.selectionColor).toBe(lightTheme.colors.primary);
      expect(screen.getByLabelText('Subject').props.cursorColor).toBe(lightTheme.colors.primary);
    });

    it('opens the copies on Cc', () => {
      renderWithProviders(<ComposeScreen />);
      openCopies();
      expect(screen.getByLabelText('Cc').props.autoFocus).toBe(true);
      expect(screen.getByLabelText('Bcc').props.autoFocus).toBeFalsy();
    });

    it('folds empty copies when the subject is focused', () => {
      renderWithProviders(<ComposeScreen />);
      openCopies();
      fireEvent(screen.getByLabelText('Subject'), 'focus');
      expect(screen.queryByLabelText('Cc')).toBeNull();
      expect(screen.getByText('Cc/Bcc, From: alice@example.com')).toBeOnTheScreen();
    });

    it('folds empty copies when To is focused', () => {
      renderWithProviders(<ComposeScreen />);
      openCopies();
      act(() => screen.getByLabelText('To').props.onFocus());
      expect(screen.queryByLabelText('Cc')).toBeNull();
    });

    it('folds empty copies when the body is focused', () => {
      renderWithProviders(<ComposeScreen />);
      openCopies();
      bodyEvent('focus');
      expect(screen.queryByLabelText('Cc')).toBeNull();
    });

    it('keeps copies open while one has a recipient', () => {
      renderWithProviders(<ComposeScreen />);
      openCopies();
      fireEvent.changeText(screen.getByLabelText('Bcc'), 'bob@x.org,');
      fireEvent(screen.getByLabelText('Subject'), 'focus');
      expect(screen.getByLabelText('Cc')).toBeOnTheScreen();
    });

    it('keeps copies open while one has typed text', () => {
      renderWithProviders(<ComposeScreen />);
      openCopies();
      fireEvent.changeText(screen.getByLabelText('Cc'), 'bob');
      fireEvent(screen.getByLabelText('Subject'), 'focus');
      expect(screen.getByLabelText('Cc')).toBeOnTheScreen();
    });

    it('opens with the copies of a mailto link without taking the focus', () => {
      mockParams = { mailto: 'mailto:claire@atlas.example?cc=bob@x.org' };
      renderWithProviders(<ComposeScreen />);
      expect(screen.getByLabelText('Cc').props.autoFocus).toBeFalsy();
    });
  });

  describe('mailto links', () => {
    it('fills in the message a mailto link describes', async () => {
      mockParams = { mailto: 'mailto:bob@example.com?cc=carol@example.com&subject=Hello&body=Hi%0D%0A%0D%0ASee%20https%3A%2F%2Fopenmailbox.eu' };
      renderWithProviders(<ComposeScreen />);

      expect(screen.getByDisplayValue('Hello')).toBeOnTheScreen();
      expect(enriched.setValue).toHaveBeenCalledWith('<p>Hi</p><br><p>See <a href="https://openmailbox.eu">https://openmailbox.eu</a></p>');
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
      await waitFor(() => expect(core.send).toHaveBeenCalled());
      const draft = core.send.mock.calls[0][0];
      expect([draft.to, draft.cc, draft.subject]).toEqual([[{ email: 'bob@example.com' }], [{ email: 'carol@example.com' }], 'Hello']);
    });
  });

  describe('shared content', () => {
    it('takes the subject and the link another app shares', async () => {
      mockParams = { shared: '1' };
      (readSharedContent as jest.Mock).mockResolvedValue({ subject: 'Open Mailbox', text: 'https://openmailbox.eu', attachments: [], failed: false });
      renderWithProviders(<ComposeScreen />);

      expect(await screen.findByDisplayValue('Open Mailbox')).toBeOnTheScreen();
      expect(enriched.setValue).toHaveBeenCalledWith('<p><a href="https://openmailbox.eu">https://openmailbox.eu</a></p>');
    });
  });

  describe('signatures', () => {
    const CHARLES = { html: '<b>Charles</b>', text: 'Charles' };
    const FOOTER = 'Sent from Open Mailbox (https://openmailbox.eu)';
    const FOOTER_LINK = 'Sent from <a href="https://openmailbox.eu">Open Mailbox</a>';

    it('keeps the body for the message and sends the signature and the linked footer below it', async () => {
      useSettingsStore.setState({ signatures: { 'account-1': CHARLES }, sentFromFooter: true });
      renderWithProviders(<ComposeScreen />);
      type('Hi https://soluce.eu');
      enriched.getHTML.mockResolvedValue('<html>\n<p>Hi <a href="https://soluce.eu">https://soluce.eu</a></p>\n</html>');
      const draft = await sendTo('bob@example.org');
      expect(draft.bodyText).toBe(`Hi https://soluce.eu\n\n-- \nCharles\n\n${FOOTER}`);
      expect(draft.bodyHtml).toMatch(/^<div style="font-family: /);
      expect(draft.bodyHtml).toContain(
        '<p style="margin: 0">Hi <a href="https://soluce.eu">https://soluce.eu</a></p><div class="openmailbox-signature"><br><br><div><b>Charles</b></div>',
      );
      expect(draft.bodyHtml).toContain(FOOTER_LINK);
    });

    it('leaves the signature and the footer out once removed from the message', async () => {
      useSettingsStore.setState({ signatures: { 'account-1': CHARLES }, sentFromFooter: true });
      renderWithProviders(<ComposeScreen />);
      type('Hi');
      enriched.getHTML.mockResolvedValue('<html><p>Hi</p></html>');
      fireEvent.press(await screen.findByRole('button', { name: 'Remove Signature' }));
      const draft = await sendTo('bob@example.org');
      expect(draft.bodyText).toBe('Hi');
      expect(draft.bodyHtml).not.toContain('Charles');
      expect(draft.bodyHtml).not.toContain('openmailbox.eu');
    });

    it("sends the new sender's signature after the sender changes", async () => {
      queryClient.setQueryData(queryKeys.accounts, [makeAccount(), makeAccount({ id: 'account-2', email: 'charles@soluce.example' })]);
      useSettingsStore.setState({ signatures: { 'account-1': sig('Alice'), 'account-2': sig('Charles, Soluce') } });
      renderWithProviders(<ComposeScreen />);
      fireEvent.press(screen.getByText(/Cc\/Bcc/));
      fireEvent.press(screen.getByRole('button', { name: 'From' }));
      fireEvent.press(await screen.findByText('charles@soluce.example'));
      expect((await sendTo('bob@example.org')).bodyText).toBe('\n\n-- \nCharles, Soluce');
    });

    it('puts the quote of a plain-text reply in the HTML part too', async () => {
      mockParams = { mode: 'reply', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
      core.threadEmails.mockResolvedValue([makeEmail()]);
      core.body.mockResolvedValue({ text: 'Bonjour', bcc: [], hasRemoteContent: false, attachments: [] });
      renderWithProviders(<ComposeScreen />);
      await screen.findByText(/> Bonjour/);
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
      await waitFor(() => expect(core.send).toHaveBeenCalled());
      expect(core.send.mock.calls[0][0].bodyHtml).toContain('&gt; Bonjour');
    });
  });

  describe('body', () => {
    it('focuses the start of the body when replying', async () => {
      mockParams = { mode: 'reply', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
      core.threadEmails.mockResolvedValue([makeEmail()]);
      core.body.mockResolvedValue({ text: 'Bonjour', bcc: [], hasRemoteContent: false, attachments: [] });
      renderWithProviders(<ComposeScreen />);
      await screen.findByText(/> Bonjour/);
      await waitFor(() => expect(enriched.setSelection).toHaveBeenCalledWith(0, 0));
      expect(enriched.focus).toHaveBeenCalled();
    });

    it('sends what was just typed', async () => {
      renderWithProviders(<ComposeScreen />);
      type('Hello');
      enriched.getHTML.mockResolvedValue('<html><p>Hello</p></html>');
      const draft = await sendTo('bob@example.org');
      expect(draft.bodyText).toBe('Hello');
      expect(draft.bodyHtml).toContain('<p style="margin: 0">Hello</p>');
    });

    it('offers to save or delete the draft when closing with typed text', () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      type('Hi');
      fireEvent.press(screen.getByRole('button', { name: 'Close' }));
      expect(alert).toHaveBeenCalledWith(i18n.t('compose.draftTitle'), undefined, expect.any(Array));
      expect(alertButtons(alert).map((button) => button.text)).toEqual([
        i18n.t('common.cancel'),
        i18n.t('compose.deleteDraft'),
        i18n.t('compose.saveDraft'),
      ]);
    });

    it('saves what was typed as a draft, even before any recipient', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      type('Hello');
      enriched.getHTML.mockResolvedValue('<html><p>Hello</p></html>');
      fireEvent.press(screen.getByRole('button', { name: 'Close' }));
      await act(async () => pressAlertButton(alert, i18n.t('compose.saveDraft')));

      expect(core.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ to: [], bodyText: 'Hello', draftEmailId: undefined }));
      expect(core.send).not.toHaveBeenCalled();
      expect(mockRouter.back).toHaveBeenCalled();
    });

    it('asks before the back button or a swipe drops typed text', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      expect(leavingIsPrevented()).toBe(false);
      type('Hi');
      expect(leavingIsPrevented()).toBe(true);
      await attemptToLeave();
      expect(alert).toHaveBeenCalledWith(i18n.t('compose.draftTitle'), undefined, expect.any(Array));
      expect(mockRouter.back).not.toHaveBeenCalled();
      act(() => void pressAlertButton(alert, i18n.t('compose.deleteDraft')));
      expect(leavingIsPrevented()).toBe(false);
      expect(mockRouter.back).toHaveBeenCalledTimes(1);
    });

    it('lets the screen go once the message is sent', async () => {
      renderWithProviders(<ComposeScreen />);
      type('Hi');
      await sendTo('bob@example.org');
      await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
      expect(leavingIsPrevented()).toBe(false);
    });

    it('closes without asking once the body is emptied again', () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      type('Hi');
      type('');
      fireEvent.press(screen.getByRole('button', { name: 'Close' }));
      expect(alert).not.toHaveBeenCalled();
      expect(mockRouter.back).toHaveBeenCalled();
    });
  });

  describe('drafts', () => {
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const SAVED =
      '<div style="font-family: -apple-system, Roboto, Helvetica, Arial, sans-serif; font-size: 15px"><p>Encore</p>' +
      '<div class="openmailbox-signature"><br><br><div>Sent from <a href="https://openmailbox.eu">Open Mailbox</a></div></div>' +
      '<div class="openmailbox-quote"><blockquote type="cite"><h1>Bonjour</h1></blockquote></div></div>';

    beforeEach(() => {
      mockParams = { mode: 'draft', emailId: 'draft-1', threadId: 'thread-9', mailboxId: 'mailbox-drafts', accountId: 'account-1' };
      core.threadEmails.mockResolvedValue([
        makeEmail({
          id: 'draft-1',
          threadId: 'thread-9',
          subject: 'Budget',
          from: [{ name: 'Alice Martin', email: 'alice@example.com' }],
          to: [{ name: 'Bob', email: 'bob@example.org' }],
          cc: [{ email: 'carol@example.org' }],
        }),
      ]);
      core.body.mockResolvedValue({ html: SAVED, text: 'Encore', bcc: [{ email: 'dave@example.org' }], hasRemoteContent: false, attachments: [] });
      enriched.getHTML.mockResolvedValue('<html><p>Encore</p></html>');
    });

    it('opens the saved draft to keep writing it', async () => {
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(enriched.setValue).toHaveBeenCalledWith('<p>Encore</p>'));
      expect(screen.getByDisplayValue('Budget')).toBeOnTheScreen();
    });

    describe('whose body cannot be read', () => {
      beforeEach(() => core.body.mockRejectedValue(new Error('offline')));
      const failure = () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
        renderWithProviders(<ComposeScreen />);
        return waitFor(() => expect(alert).toHaveBeenCalledWith(i18n.t('reader.loadFailed'), expect.any(String), expect.any(Array)), { timeout: 4_000 }).then(() => alert);
      };

      it('cannot be sent empty in place of its saved copy', async () => {
        await failure();
        await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
        expect(core.send).not.toHaveBeenCalled();
        expect(enriched.setValue).not.toHaveBeenCalled();
      });

      it('opens once a new attempt succeeds', async () => {
        const alert = await failure();
        core.body.mockResolvedValue({ html: SAVED, text: 'Encore', bcc: [], hasRemoteContent: false, attachments: [] });
        await act(async () => pressAlertButton(alert, i18n.t('common.retry')));
        await waitFor(() => expect(enriched.setValue).toHaveBeenCalledWith('<p>Encore</p>'));
        expect(alert).toHaveBeenCalledTimes(1);
      });

      it('says so again when the new attempt fails, and can be left untouched', async () => {
        const alert = await failure();
        await act(async () => pressAlertButton(alert, i18n.t('common.retry')));
        await waitFor(() => expect(alert).toHaveBeenCalledTimes(2), { timeout: 4_000 });
        act(() => pressAlertButton(alert, i18n.t('common.close')));
        expect(mockRouter.back).toHaveBeenCalled();
        expect(core.saveDraft).not.toHaveBeenCalled();
      });
    });

    it('counts removing the signature as a change to keep', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      useSettingsStore.setState({ sentFromFooter: true });
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(enriched.setValue).toHaveBeenCalled());
      await settle();
      fireEvent.press(await screen.findByRole('button', { name: i18n.t('compose.removeSignature') }));
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Close' })));
      expect(alert).toHaveBeenCalledWith(i18n.t('compose.draftTitle'), undefined, expect.any(Array));
    });

    it('keeps the signature and the quote out of the editor so they come back as they were', async () => {
      useSettingsStore.setState({ sentFromFooter: true });
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(enriched.setValue).toHaveBeenCalledWith('<p>Encore</p>'));
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));

      const sent = core.send.mock.calls[0][0];
      expect((sent.bodyHtml ?? '').split('https://openmailbox.eu').length).toBe(2);
      expect(sent.bodyHtml).toContain('<div class="openmailbox-quote"><blockquote type="cite"><h1>Bonjour</h1></blockquote></div>');
      expect(sent.bodyText).toContain('Bonjour');
    });

    it('sends the draft in place of its saved copy', async () => {
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(enriched.setValue).toHaveBeenCalled());
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));

      const sent = core.send.mock.calls[0][0];
      expect(sent).toMatchObject({
        draftEmailId: 'draft-1',
        inReplyToEmailId: undefined,
        subject: 'Budget',
        to: [{ email: 'bob@example.org' }],
        cc: [{ email: 'carol@example.org' }],
        bcc: [{ email: 'dave@example.org' }],
      });
    });

    it('checks a draft for changes when leaving with the back button', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(enriched.setValue).toHaveBeenCalled());
      await settle();
      expect(leavingIsPrevented()).toBe(true);
      enriched.getHTML.mockResolvedValue('<html><p>Encore plus</p></html>');
      await attemptToLeave();
      expect(alert).toHaveBeenCalledWith(i18n.t('compose.draftTitle'), undefined, expect.any(Array));
      expect(mockRouter.back).not.toHaveBeenCalled();
    });

    it('closes an untouched draft without asking', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(enriched.setValue).toHaveBeenCalled());
      await settle();
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Close' })));
      expect(alert).not.toHaveBeenCalled();
      expect(mockRouter.back).toHaveBeenCalled();
    });

    it('moves the saved copy to the trash when an edited draft is deleted', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(enriched.setValue).toHaveBeenCalled());
      await settle();
      enriched.getHTML.mockResolvedValue('<html><p>Encore et encore</p></html>');
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Close' })));
      await act(async () => pressAlertButton(alert, i18n.t('compose.deleteDraft')));

      expect(core.moveEmails).toHaveBeenCalledWith(['draft-1'], 'mailbox-drafts', expect.anything(), 0);
      expect(core.saveDraft).not.toHaveBeenCalled();
    });

    it('saves an edited draft over its saved copy', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<ComposeScreen />);
      await waitFor(() => expect(enriched.setValue).toHaveBeenCalled());
      await settle();
      enriched.getHTML.mockResolvedValue('<html><p>Encore et encore</p></html>');
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Close' })));
      await act(async () => pressAlertButton(alert, i18n.t('compose.saveDraft')));

      expect(core.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ draftEmailId: 'draft-1', subject: 'Budget' }));
    });
  });

  describe('formatting on iOS', () => {
    it('rides on the keyboard of the body', () => {
      renderWithProviders(<ComposeScreen />);
      const accessory = screen.UNSAFE_getByType(InputAccessoryView);
      expect(accessory.props.nativeID).toBe(screen.getByTestId('rich-body').props.nativeID);
      expect(within(accessory).getByTestId('format-bar', { includeHiddenElements: true })).toBeOnTheScreen();
    });

    it('shares one keyboard accessory across the fields so the keyboard is not rebuilt', () => {
      renderWithProviders(<ComposeScreen />);
      const shared = screen.getByLabelText('To').props.inputAccessoryViewID;
      expect(shared.startsWith(`${screen.getByTestId('rich-body').props.nativeID}.`)).toBe(true);
      expect(screen.getByLabelText('Subject').props.inputAccessoryViewID).toBe(shared);
      fireEvent.press(screen.getByText(/Cc\/Bcc/));
      expect(screen.getByLabelText('Cc').props.inputAccessoryViewID).toBe(shared);
      expect(screen.getByLabelText('Bcc').props.inputAccessoryViewID).toBe(shared);
    });

    it('gives each compose its own field accessory id so recycled native inputs pick it up', () => {
      const first = renderWithProviders(<ComposeScreen />);
      const before = screen.getByLabelText('Subject').props.inputAccessoryViewID;
      first.unmount();
      renderWithProviders(<ComposeScreen />);
      expect(screen.getByLabelText('Subject').props.inputAccessoryViewID).not.toBe(before);
    });

    it('edits the link in a card that keeps the keyboard bar, hidden', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      bodyEvent('changeSelection', { start: 0, end: 5, text: 'Hello' });
      fireEvent.press(screen.getByRole('button', { name: 'Link' }));
      bodyEvent('blur');
      const fields = screen.getByLabelText('Subject').props.inputAccessoryViewID;
      const first = screen.getByTestId('link-url').props.inputAccessoryViewID;
      expect(first.startsWith(`${fields}.`)).toBe(true);
      expect(screen.getByTestId('format-bar', { includeHiddenElements: true })).toHaveProp('pointerEvents', 'none');
      fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Link' }));
      expect(screen.getByTestId('link-url').props.inputAccessoryViewID).not.toBe(first);
      fireEvent.changeText(screen.getByTestId('link-url'), 'soluce.eu');
      fireEvent.press(screen.getByRole('button', { name: 'OK' }));
      expect(enriched.setLink).toHaveBeenCalledWith(0, 5, 'Hello', 'https://soluce.eu');
      expect(enriched.focus).toHaveBeenCalled();
    });

    it('hides the bar while another field has the keyboard', () => {
      renderWithProviders(<ComposeScreen />);
      const bar = () => screen.getByTestId('format-bar', { includeHiddenElements: true });
      expect(bar()).toHaveProp('pointerEvents', 'none');
      bodyEvent('focus');
      expect(bar()).toHaveProp('pointerEvents', 'box-none');
      bodyEvent('blur');
      expect(bar()).toHaveProp('pointerEvents', 'none');
    });
  });

  describe('formatting', () => {
    beforeEach(() => jest.replaceProperty(Platform, 'OS', 'android'));

    it('shows the format button only while writing the body', () => {
      renderWithProviders(<ComposeScreen />);
      expect(screen.queryByRole('button', { name: 'Formatting' })).toBeNull();
      bodyEvent('focus');
      expect(screen.getByRole('button', { name: 'Formatting' })).toBeOnTheScreen();
      bodyEvent('blur');
      expect(screen.queryByRole('button', { name: 'Formatting' })).toBeNull();
    });

    it('expands and collapses the tools', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      expect(screen.queryByRole('button', { name: 'Bold' })).toBeNull();
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      expect(screen.getByRole('button', { name: 'Bold' })).toBeOnTheScreen();
      fireEvent.press(screen.getByRole('button', { name: 'Hide Formatting' }));
      expect(screen.queryByRole('button', { name: 'Bold' })).toBeNull();
    });

    it('lights up the tools for the text under the cursor', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      bodyEvent('changeState', styles(['bold', 'unorderedList']));
      expect(screen.getByRole('button', { name: 'Bold' })).toHaveProp('accessibilityState', { selected: true });
      expect(screen.getByRole('button', { name: 'Bulleted List' })).toHaveProp('accessibilityState', { selected: true });
      expect(screen.getByRole('button', { name: 'Italic' })).toHaveProp('accessibilityState', { selected: false });
    });

    it('formats through the native editor', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      fireEvent.press(screen.getByRole('button', { name: 'Bold' }));
      fireEvent.press(screen.getByRole('button', { name: 'Bulleted List' }));
      expect(enriched.toggleBold).toHaveBeenCalled();
      expect(enriched.toggleUnorderedList).toHaveBeenCalled();
      fireEvent.press(screen.getByRole('button', { name: 'Text Color' }));
      fireEvent.press(screen.getByRole('button', { name: 'Red' }));
      expect(enriched.setStyle).toHaveBeenCalledWith({ foregroundColor: '#dc2626' });
      fireEvent.press(screen.getByRole('button', { name: 'Highlight' }));
      fireEvent.press(screen.getByRole('button', { name: 'Yellow' }));
      expect(enriched.setStyle).toHaveBeenCalledWith({ backgroundColor: '#fef08a' });
      enriched.toggleBold.mockClear();
      fireEvent.press(screen.getByRole('button', { name: 'Text Size' }));
      fireEvent.press(screen.getByText('Title'));
      expect(enriched.setStyle).toHaveBeenCalledWith({ fontSize: 22 });
      expect(enriched.toggleBold).toHaveBeenCalledTimes(1);
    });

    it('clears colours, size and the active styles', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      bodyEvent('changeState', styles(['bold', 'underline']));
      fireEvent.press(screen.getByRole('button', { name: 'Clear Formatting' }));
      expect(enriched.setStyle).toHaveBeenCalledWith({ foregroundColor: null, backgroundColor: null, fontSize: null });
      expect(enriched.toggleBold).toHaveBeenCalled();
      expect(enriched.toggleUnderline).toHaveBeenCalled();
      expect(enriched.toggleItalic).not.toHaveBeenCalled();
    });

    it('links the selected text', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      bodyEvent('changeSelection', { start: 0, end: 5, text: 'Hello' });
      fireEvent.press(screen.getByRole('button', { name: 'Link' }));
      fireEvent.changeText(screen.getByTestId('link-url'), 'soluce.eu');
      fireEvent.press(screen.getByRole('button', { name: 'OK' }));
      expect(enriched.setLink).toHaveBeenCalledWith(0, 5, 'Hello', 'https://soluce.eu');
    });

    it('edits or removes the link under the cursor', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      bodyEvent('changeSelection', { start: 4, end: 4, text: '' });
      fireEvent(screen.getByTestId('rich-body'), 'linkDetected', { text: 'site', url: 'https://a.eu', start: 3, end: 7 });
      bodyEvent('changeState', styles(['link']));
      fireEvent.press(screen.getByRole('button', { name: 'Link' }));
      expect(screen.getByDisplayValue('https://a.eu')).toBeOnTheScreen();
      fireEvent.changeText(screen.getByTestId('link-url'), 'b.eu');
      fireEvent.press(screen.getByRole('button', { name: 'OK' }));
      expect(enriched.setLink).toHaveBeenCalledWith(3, 7, 'site', 'https://b.eu');
      fireEvent.press(screen.getByRole('button', { name: 'Link' }));
      fireEvent.press(screen.getByRole('button', { name: 'Remove Link' }));
      expect(enriched.removeLink).toHaveBeenCalledWith(3, 7);
    });

    it('closes the link card with the back button and goes back to the body', () => {
      const back = jest.spyOn(BackHandler, 'addEventListener');
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      bodyEvent('changeSelection', { start: 0, end: 5, text: 'Hello' });
      fireEvent.press(screen.getByRole('button', { name: 'Link' }));
      expect(screen.getByTestId('link-url')).toBeOnTheScreen();
      const handler = back.mock.calls.find(([event]) => event === 'hardwareBackPress')?.[1];
      act(() => {
        expect((handler as () => boolean)()).toBe(true);
      });
      expect(screen.queryByTestId('link-url')).toBeNull();
      expect(enriched.setLink).not.toHaveBeenCalled();
      expect(enriched.setSelection).toHaveBeenCalledWith(0, 5);
    });

    it('keeps quotes out of a typed link address', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      bodyEvent('changeSelection', { start: 0, end: 2, text: 'Hi' });
      fireEvent.press(screen.getByRole('button', { name: 'Link' }));
      fireEvent.changeText(screen.getByTestId('link-url'), 'https://x.eu/" onclick="a');
      fireEvent.press(screen.getByRole('button', { name: 'OK' }));
      expect(enriched.setLink).toHaveBeenCalledWith(0, 2, 'Hi', 'https://x.eu/%22%20onclick=%22a');
    });

    it('goes back to the body where it was before applying a colour', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      bodyEvent('changeSelection', { start: 2, end: 2, text: '' });
      fireEvent.press(screen.getByRole('button', { name: 'Text Color' }));
      bodyEvent('blur');
      fireEvent.press(screen.getByRole('button', { name: 'Red' }));
      expect(enriched.focus).toHaveBeenCalled();
      expect(enriched.setSelection).toHaveBeenCalledWith(2, 2);
      expect(enriched.setSelection.mock.invocationCallOrder[0]).toBeLessThan(enriched.setStyle.mock.invocationCallOrder[0]);
    });

    it('keeps the bar while a sheet from it is open', () => {
      renderWithProviders(<ComposeScreen />);
      bodyEvent('focus');
      fireEvent.press(screen.getByRole('button', { name: 'Formatting' }));
      fireEvent.press(screen.getByRole('button', { name: 'Text Color' }));
      bodyEvent('blur');
      expect(screen.getByRole('button', { name: 'Hide Formatting' })).toBeOnTheScreen();
    });
  });

  describe('identities', () => {
    const support = { id: 'identity-1', name: 'Support', email: 'info@example.com', signature: sig('Support team') };

    beforeEach(() => {
      useSettingsStore.setState({ signatures: { 'account-1': sig('Alice') }, identities: { 'account-1': [support] } });
    });

    it('sends from the picked identity with its signature', async () => {
      renderWithProviders(<ComposeScreen />);
      fireEvent.press(screen.getByText(/Cc\/Bcc/));
      fireEvent.press(screen.getByRole('button', { name: 'From' }));
      fireEvent.press(await screen.findByText('info@example.com'));
      const draft = await sendTo('bob@example.org');
      expect(draft.from).toEqual({ name: 'Support', email: 'info@example.com' });
      expect(draft.bodyText).toBe('\n\n-- \nSupport team');
    });

    it("sends from the account's own address without a sender", async () => {
      renderWithProviders(<ComposeScreen />);
      expect((await sendTo('bob@example.org')).from).toBeUndefined();
    });

    it('replies from the identity the original was sent to, leaving it out of the recipients', async () => {
      mockParams = { mode: 'replyAll', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
      core.threadEmails.mockResolvedValue([
        makeEmail({ to: [{ name: undefined, email: 'INFO@example.com' }, { name: 'Carol', email: 'carol@example.org' }] }),
      ]);
      core.body.mockResolvedValue({ text: 'Bonjour', bcc: [], hasRemoteContent: false, attachments: [] });
      renderWithProviders(<ComposeScreen />);

      expect(await screen.findByText('Cc/Bcc, From: info@example.com')).toBeOnTheScreen();
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Send' })));
      await waitFor(() => expect(core.send).toHaveBeenCalled());
      const draft = core.send.mock.calls[0][0];
      expect(draft.from).toEqual({ name: 'Support', email: 'info@example.com' });
      expect(draft.bodyText).toContain('-- \nSupport team');
      expect(draft.to.map((address: { email: string }) => address.email)).toEqual(['claire@atlas.example', 'carol@example.org']);
    });
  });
});
