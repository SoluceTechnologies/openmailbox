import type { ComponentProps } from 'react';
import { Alert, Dimensions } from 'react-native';
import { ThemeProvider } from 'expo-router';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { HtmlBody } from '@/features/reader/components/HtmlBody';
import { applyTranslationsScript, collectTextNodesScript, restoreOriginalScript } from '@/features/reader/translationScript';
import { lightTheme } from '@/theme';
import i18n from '@/utils/i18n';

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
  const onZoomChange = jest.fn();
  beforeEach(() => jest.clearAllMocks());

  const show = (bodyHeight: number) => {
    render(
      <ThemeProvider value={lightTheme}>
        <HtmlBody html="<p>Small text</p>" allowRemoteContent={false} onZoomChange={onZoomChange} />
      </ThemeProvider>,
    );
    fireEvent(screen.root, 'layout', { nativeEvent: { layout: { width: 320, height: 120 } } });
    send(String(bodyHeight));
  };
  const page = () => screen.getByTestId('web-view').props;
  const send = (data: string) => act(() => page().onMessage({ nativeEvent: { data } }));

  it('pinches in place on both platforms, without zoom buttons', () => {
    show(480);
    expect(page().setBuiltInZoomControls).toBe(true);
    expect(page().setDisplayZoomControls).toBe(false);
    expect(page().bounces).toBe(false);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('leaves scrolling to the screen until the mail is zoomed', () => {
    show(480);
    expect(page().nestedScrollEnabled).toBe(false);
    send('zoom:2:0');
    expect(page().nestedScrollEnabled).toBe(true);
    send('zoom:1:0');
    expect(page().nestedScrollEnabled).toBe(false);
    expect(onZoomChange.mock.calls).toEqual([[true], [false]]);
  });

  it('grows a short mail while it is zoomed, and gives the room back', () => {
    show(300);
    send('zoom:2:100');
    expect(screen.root).toHaveStyle({ height: 500 });
    send('zoom:1:0');
    expect(screen.root).toHaveStyle({ height: 300 });
  });

  it('never grows a mail past the window, nor resizes one that already fills it', () => {
    const windowHeight = Dimensions.get('window').height;
    show(windowHeight - 100);
    send('zoom:4:0');
    expect(screen.root).toHaveStyle({ height: windowHeight });
    send(String(windowHeight + 900));
    expect(screen.root).toHaveStyle({ height: windowHeight + 900 });
  });

  it('starts at its own size again when the page reloads', () => {
    show(300);
    send('zoom:2:0');
    act(() => page().onLoadStart());
    expect(screen.root).toHaveStyle({ height: 300 });
    expect(onZoomChange).toHaveBeenLastCalledWith(false);
  });

  it('gives the swipe back when a zoomed message is collapsed', () => {
    show(300);
    send('zoom:2:0');
    screen.unmount();
    expect(onZoomChange).toHaveBeenLastCalledWith(false);
  });
});
