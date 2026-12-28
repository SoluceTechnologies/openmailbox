import type { ComponentProps } from 'react';
import { Alert, Modal, StyleSheet, View } from 'react-native';
import { ThemeProvider } from 'expo-router';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { HtmlBody } from '@/features/reader/components/HtmlBody';
import * as readerPage from '@/features/reader/readerPage';
import { applyTranslationsScript, collectTextNodesScript, restoreOriginalScript } from '@/features/reader/translationScript';
import { lightTheme } from '@/theme';
import i18n from '@/utils/i18n';

import { renderWithProviders } from '../../helpers/render';

const { injectJavaScript } = jest.requireMock('react-native-webview') as { injectJavaScript: jest.Mock };
const mockPush = jest.fn();
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: (href: unknown) => mockPush(href) } }));

describe('HtmlBody links', () => {
  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => jest.clearAllMocks());

  const show = () => {
    render(
      <ThemeProvider value={lightTheme}>
        <HtmlBody html='<a href="https://openmailbox.eu/help">Help</a>' allowRemoteContent={false} />
      </ThemeProvider>,
    );
    fireEvent(screen.root, 'layout', { nativeEvent: { layout: { width: 320, height: 120 } } });
    return screen.getByTestId('web-view').props.onShouldStartLoadWithRequest;
  };

  it('asks before opening a tapped link, also when Android leaves out the frame', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const onShouldStartLoadWithRequest = show();

    expect(onShouldStartLoadWithRequest({ url: 'https://openmailbox.eu/help' })).toBe(false);
    expect(onShouldStartLoadWithRequest({ url: 'https://openmailbox.eu/help', isTopFrame: true })).toBe(false);

    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenCalledWith('Open this link?', 'openmailbox.eu', expect.any(Array));
  });

  it('ignores what frames inside the mail load', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

    expect(show()({ url: 'https://tracker.example/pixel', isTopFrame: false })).toBe(false);

    expect(alert).not.toHaveBeenCalled();
  });

  it('writes a new message for a mailto link', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

    expect(show()({ url: 'mailto:bob@example.com?subject=Hi' })).toBe(false);

    expect(mockPush).toHaveBeenCalledWith({ pathname: '/compose', params: { mailto: 'mailto:bob@example.com?subject=Hi' } });
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('HtmlBody translation', () => {
  beforeEach(() => jest.clearAllMocks());

  type TranslationProps = Pick<ComponentProps<typeof HtmlBody>, 'collectRequested' | 'translatedTexts' | 'restoreRequested'>;
  const onTextsCollected = jest.fn();
  const body = (props: TranslationProps = {}) => (
    <ThemeProvider value={lightTheme}>
      <HtmlBody html="<p>Hej verden</p>" allowRemoteContent={false} onTextsCollected={onTextsCollected} {...props} />
    </ThemeProvider>
  );
  const show = (props?: TranslationProps) => {
    const view = render(body(props));
    fireEvent(screen.root, 'layout', { nativeEvent: { layout: { width: 320, height: 120 } } });
    return view;
  };
  const page = () => screen.getByTestId('web-view').props;
  const send = (data: string) => act(() => page().onMessage({ nativeEvent: { data } }));

  it('hands the collected texts over without touching the height', () => {
    show();

    send('translation-texts:["Hej","verden"]');

    expect(onTextsCollected).toHaveBeenCalledWith(['Hej', 'verden']);
    expect(screen.root).toHaveStyle({ height: 120 });
  });

  it('reports no texts when the page sends something unreadable', () => {
    show();

    send('translation-texts:[oops');

    expect(onTextsCollected).toHaveBeenCalledWith([]);
  });

  it('still sizes itself from the page and ignores other messages', () => {
    show();

    send('480');
    send('hello');

    expect(screen.root).toHaveStyle({ height: 480 });
    expect(onTextsCollected).not.toHaveBeenCalled();
  });

  it('injects nothing new while nothing is translated', () => {
    show();

    page().onLoadEnd?.();

    expect(injectJavaScript).not.toHaveBeenCalled();
  });

  it('collects, applies and restores the text when asked', () => {
    const { rerender } = show();

    rerender(body({ collectRequested: true }));
    expect(injectJavaScript).toHaveBeenLastCalledWith(collectTextNodesScript('translation-texts:'));

    rerender(body());
    rerender(body({ translatedTexts: ['Hello', 'world'] }));
    expect(injectJavaScript).toHaveBeenLastCalledWith(applyTranslationsScript(['Hello', 'world']));
    send('480');
    expect(injectJavaScript).toHaveBeenCalledTimes(2);

    rerender(body({ restoreRequested: true }));
    expect(injectJavaScript).toHaveBeenLastCalledWith(restoreOriginalScript());
    expect(injectJavaScript).toHaveBeenCalledTimes(3);
  });

  it('puts the translation back when the page reloads', () => {
    show({ translatedTexts: ['Hello world'] });
    fireEvent(screen.root, 'layout', { nativeEvent: { layout: { width: 400, height: 120 } } });
    injectJavaScript.mockClear();

    act(() => page().onLoadEnd());

    expect(injectJavaScript).toHaveBeenCalledWith(applyTranslationsScript(['Hello world']));
  });
});

describe('HtmlBody zoom', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  it('closes the zoom viewer before writing to a tapped address, so the composer is not hidden behind it', () => {
    const onCloseZoom = jest.fn();
    renderWithProviders(<HtmlBody html="<p>Small text</p>" allowRemoteContent={false} zoomed onCloseZoom={onCloseZoom} />);
    fireEvent(screen.UNSAFE_getAllByType(View)[0], 'layout', { nativeEvent: { layout: { width: 320, height: 120 } } });
    const open = screen.getAllByTestId('web-view')[1].props.onShouldStartLoadWithRequest;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    expect(open({ url: 'https://openmailbox.eu' })).toBe(false);
    expect(alert).toHaveBeenCalled();
    expect(onCloseZoom).not.toHaveBeenCalled();
    expect(open({ url: 'mailto:alice@example.com' })).toBe(false);
    expect(onCloseZoom).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/compose', params: { mailto: 'mailto:alice@example.com' } });
  });

  it('builds the zoomable document only once zoomed', () => {
    const documentFor = jest.spyOn(readerPage, 'documentFor');
    const zoomableDocuments = () => documentFor.mock.calls.filter(([, , , zoomable]) => zoomable).length;
    renderWithProviders(<HtmlBody html="<p>Small text</p>" allowRemoteContent={false} />);
    expect(zoomableDocuments()).toBe(0);
    screen.unmount();
    renderWithProviders(<HtmlBody html="<p>Small text</p>" allowRemoteContent={false} zoomed />);
    expect(zoomableDocuments()).toBe(1);
    documentFor.mockRestore();
  });

  it('closes on the Android back button', () => {
    const onCloseZoom = jest.fn();
    renderWithProviders(<HtmlBody html="<p>Small text</p>" allowRemoteContent={false} zoomed onCloseZoom={onCloseZoom} />);
    act(() => screen.UNSAFE_getByType(Modal).props.onRequestClose());
    expect(onCloseZoom).toHaveBeenCalledTimes(1);
  });

  it('looks for blocked images in the zoom viewer too', () => {
    renderWithProviders(<HtmlBody html="<p>Small text</p>" allowRemoteContent zoomed />);
    fireEvent(screen.UNSAFE_getAllByType(View)[0], 'layout', { nativeEvent: { layout: { width: 320, height: 120 } } });
    expect(screen.getAllByTestId('web-view')[1].props.injectedJavaScript).toContain('reportBrokenImage(image)');
  });

  it('offers no zoom of its own where mail is only previewed', () => {
    renderWithProviders(<HtmlBody html="<p>Small text</p>" allowRemoteContent={false} />);
    fireEvent(screen.UNSAFE_getAllByType(View)[0], 'layout', { nativeEvent: { layout: { width: 320, height: 120 } } });
    expect(screen.getAllByTestId('web-view')).toHaveLength(1);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('lightens dark text in the zoom viewer too, which iOS only does for a view with a message handler', () => {
    renderWithProviders(<HtmlBody html="<p>Small text</p>" allowRemoteContent={false} zoomed />, { dark: true });
    fireEvent(screen.UNSAFE_getAllByType(View)[0], 'layout', { nativeEvent: { layout: { width: 320, height: 120 } } });
    const viewer = screen.getAllByTestId('web-view')[1].props;
    expect(viewer.injectedJavaScript).toContain('if (true) darken();');
    expect(viewer.onMessage).toEqual(expect.any(Function));
    expect(viewer.indicatorStyle).toBe('white');
  });

  it('shows a scrollable, zoomable full-screen viewer below the status bar', () => {
    const onCloseZoom = jest.fn();
    renderWithProviders(<HtmlBody html="<p>Small text</p>" allowRemoteContent={false} zoomed onCloseZoom={onCloseZoom} />);
    fireEvent(screen.UNSAFE_getAllByType(View)[0], 'layout', { nativeEvent: { layout: { width: 320, height: 120 } } });
    const views = screen.getAllByTestId('web-view');
    expect(views).toHaveLength(2);
    expect(views[0].props.scrollEnabled).toBe(false);
    expect(views[1].props.scrollEnabled).toBe(true);
    expect(views[1].props.scalesPageToFit).toBe(true);
    expect(views[1].props.setBuiltInZoomControls).toBe(true);
    expect(views[1].props.setDisplayZoomControls).toBe(false);
    expect(views[1].props.source.html).toContain('maximum-scale=5, user-scalable=yes');

    const close = screen.getByRole('button', { name: 'Close' });
    const paddings = [];
    for (let node = close.parent; node; node = node.parent) paddings.push(StyleSheet.flatten(node.props.style)?.paddingTop);
    expect(paddings).toContain(47);
    fireEvent.press(close);
    expect(onCloseZoom).toHaveBeenCalled();
  });
});
