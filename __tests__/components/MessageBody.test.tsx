import { Alert } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';

import { openAttachment } from '@/features/attachments/openAttachment';
import { BodyContent, MessageBody } from '@/features/reader/components/MessageBody';
import i18n from '@/utils/i18n';

import { core } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

jest.mock('@/features/attachments/openAttachment', () => ({ openAttachment: jest.fn(async () => undefined) }));

const PDF = { index: 0, filename: 'Facture.pdf', mimeType: 'application/pdf', size: 245_760 };

describe('MessageBody links', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  it('opens links of plain-text mail after asking', async () => {
    core.body.mockResolvedValue({ text: 'Docs: https://openmailbox.eu/help.', bcc: [], hasRemoteContent: false, attachments: [] });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderWithProviders(<MessageBody emailId="email-links" />);

    fireEvent.press(await screen.findByText('https://openmailbox.eu/help'));

    expect(alert).toHaveBeenCalledWith('Open this link?', 'openmailbox.eu', expect.any(Array));
  });
});

describe('MessageBody attachments', () => {
  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => {
    jest.clearAllMocks();
    core.body.mockResolvedValue({ text: 'Ci-joint la facture.', bcc: [], hasRemoteContent: false, attachments: [PDF] });
  });

  it('lists attachments with their size and opens them in place', async () => {
    renderWithProviders(<MessageBody emailId="email-1" />);
    const chip = await screen.findByRole('button', { name: 'Open Facture.pdf' });
    expect(screen.getByText('240 KB')).toBeOnTheScreen();

    await act(async () => fireEvent.press(chip));

    expect(openAttachment).toHaveBeenCalledWith('email-1', PDF);
  });

  it('says when an attachment cannot be opened', async () => {
    (openAttachment as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderWithProviders(<MessageBody emailId="email-1" />);

    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Open Facture.pdf' })));

    expect(alert).toHaveBeenCalledWith(i18n.t('reader.attachmentFailed'));
  });
});

describe('BodyContent translation', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  const translation = (translatedTexts: string[] | null) => ({
    collectRequested: false,
    translatedTexts,
    restoreRequested: false,
    onTextsCollected: jest.fn(),
  });
  const show = (translatedTexts: string[] | null) =>
    renderWithProviders(
      <BodyContent text="Hej, se https://x.dk" hasRemoteContent={false} attachments={[]} onOpen={jest.fn()} translation={translation(translatedTexts)} />,
    );

  it('shows the translated plain text in place of the original, links included', () => {
    show(['Hi, see https://x.dk']);

    expect(screen.getByText('Hi, see', { exact: false })).toBeOnTheScreen();
    expect(screen.getByText('https://x.dk')).toBeOnTheScreen();
    expect(screen.queryByText('Hej, se', { exact: false })).toBeNull();
  });

  it('shows the original plain text until it is translated', () => {
    show(null);

    expect(screen.getByText('Hej, se', { exact: false })).toBeOnTheScreen();
  });
});
