import { fireEvent, screen } from '@testing-library/react-native';

import { CertificateSheet } from '@/features/accounts/components/CertificateSheet';
import { formatFullDate } from '@/utils/dates';
import i18n from '@/utils/i18n';

import { makeUntrustedCertificate } from '../../helpers/fixtures';
import { renderWithProviders } from '../../helpers/render';

describe('CertificateSheet', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  function show(untrusted = makeUntrustedCertificate()) {
    const onTrust = jest.fn();
    const onCancel = jest.fn();
    const view = renderWithProviders(<CertificateSheet untrusted={untrusted} onTrust={onTrust} onCancel={onCancel} />);
    return { ...view, onTrust, onCancel };
  }

  it('shows the server, the grouped fingerprint and who issued the certificate', () => {
    const untrusted = makeUntrustedCertificate();
    show(untrusted);
    expect(screen.getByText('Cannot Verify Server Identity')).toBeOnTheScreen();
    expect(screen.getByText(/imap\.example\.com:993/)).toBeOnTheScreen();
    const fingerprint = screen.getByText([
        'AB:01:CD:23:EF:45:AB:01',
        'CD:23:EF:45:AB:01:CD:23',
        'EF:45:AB:01:CD:23:EF:45',
        'AB:01:CD:23:EF:45:AB:01',
      ].join('\n'));
    expect(fingerprint).toHaveProp('selectable', true);
    expect(screen.getByText('CN=mail-front.internal.svc')).toBeOnTheScreen();
    expect(screen.getByText('CN=internal-service-signer')).toBeOnTheScreen();
    expect(screen.getByText(formatFullDate(untrusted.certificate.notAfter!))).toBeOnTheScreen();
    expect(screen.getByText(i18n.t('certificateTrust.warning'))).toBeOnTheScreen();
  });

  it('hides the details the certificate does not carry', () => {
    show(makeUntrustedCertificate({ certificate: { sha256: 'ab01', subject: '', issuer: '' } }));
    expect(screen.getByText('AB:01')).toBeOnTheScreen();
    expect(screen.queryByText(i18n.t('certificateTrust.issuedBy'))).toBeNull();
    expect(screen.queryByText(i18n.t('certificateTrust.validUntil'))).toBeNull();
  });

  it('cancels from the main button and trusts from the other one', () => {
    const { onTrust, onCancel } = show();
    fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onTrust).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole('button', { name: 'Trust' }));
    expect(onTrust).toHaveBeenCalledTimes(1);
  });

  it('says the certificate changed when another one was trusted before', () => {
    show(makeUntrustedCertificate({ previouslyTrusted: true }));
    expect(screen.getByText('Certificate Changed')).toBeOnTheScreen();
    expect(screen.queryByText('Cannot Verify Server Identity')).toBeNull();
  });

  it('renders nothing without a certificate to review', () => {
    renderWithProviders(<CertificateSheet untrusted={null} onTrust={jest.fn()} onCancel={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Trust' })).toBeNull();
  });
});
