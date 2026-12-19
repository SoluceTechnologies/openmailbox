/**
 * @jest-environment jsdom
 */
import {
  applyTranslationsScript,
  collectTextNodesScript,
  parseCollectedTexts,
  restoreOriginalScript,
} from '@/features/reader/translationScript';

const MESSAGE_PREFIX = 'texts:';
const postMessage = jest.fn();
const run = (script: string) => new Function(script)();

function collect(): string[] {
  postMessage.mockClear();
  run(collectTextNodesScript(MESSAGE_PREFIX));
  expect(postMessage).toHaveBeenCalledTimes(1);
  const [message] = postMessage.mock.calls[0] as [string];
  expect(message.startsWith(MESSAGE_PREFIX)).toBe(true);
  return parseCollectedTexts(message.slice(MESSAGE_PREFIX.length));
}

const TEXT_NODES_KEY = Symbol.for('openmailbox.textNodesForTranslation');

function freshPage(html: string) {
  delete (document as unknown as Record<symbol, unknown>)[TEXT_NODES_KEY];
  delete (document as unknown as Record<string, unknown>).textNodesForTranslation;
  document.body.innerHTML = html;
}

function nameAnElementLikeWebKit(name: string) {
  const image = document.createElement('img');
  image.setAttribute('name', name);
  document.body.appendChild(image);
  Object.defineProperty(document, name, { configurable: true, get: () => image, set: () => undefined });
}

const GREETING = '<p>Hej <b>kære</b> ven,</p>\n  <p>Tak for sidst.</p>';

beforeEach(() => {
  (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = { postMessage };
});

describe('collectTextNodesScript', () => {
  it('collects the visible text in document order, skipping scripts, styles and text without letters', () => {
    freshPage(
      '<style>p { color: red }</style><p>Hej <a href="https://x.dk">kære</a> ven,</p>' +
        '<script>var hidden = 1;</script><noscript>Slå JavaScript til</noscript><div>   </div>' +
        '<svg><style>.logo {}</style></svg><span>&zwnj;&nbsp;&zwnj;</span><p>12,50 €</p>' +
        '<table><tr><td>  Tak for sidst.\n</td></tr></table>',
    );

    expect(collect()).toEqual(['Hej', 'kære', 'ven,', 'Tak for sidst.']);
  });

  it('stops at 500 texts', () => {
    freshPage(Array.from({ length: 600 }, (_unused, index) => `<p>Linje ${index}</p>`).join(''));

    const texts = collect();

    expect(texts).toHaveLength(500);
    expect(texts[499]).toBe('Linje 499');
  });

  it('stops before going over 20 000 characters', () => {
    const paragraph = 'a'.repeat(9_000);
    freshPage(`<p>${paragraph}</p><p>${paragraph}</p><p>${paragraph}</p>`);

    expect(collect()).toEqual([paragraph, paragraph]);
  });

  it('sends quotes, backslashes and markup-like text intact', () => {
    const tricky = 'Sagde "hej" \\ \'farvel\' </script><b>x</b> slut';
    freshPage('<p></p>');
    document.querySelector('p')!.textContent = tricky;

    expect(collect()).toEqual([tricky]);
  });
});

describe('applyTranslationsScript', () => {
  it('writes each translation into its node, keeping the spacing around it', () => {
    freshPage(GREETING);
    collect();

    run(applyTranslationsScript(['Hi', 'dear', 'friend,', 'Thanks for last time.']));

    expect(document.body.innerHTML).toBe('<p>Hi <b>dear</b> friend,</p>\n  <p>Thanks for last time.</p>');
  });

  it('keeps the original where a translation is missing or blank', () => {
    freshPage(GREETING);
    collect();

    run(applyTranslationsScript(['Hi', '  ']));

    expect(document.body.innerHTML).toBe('<p>Hi <b>kære</b> ven,</p>\n  <p>Tak for sidst.</p>');
  });

  it('skips a node removed between collecting and applying', () => {
    freshPage('<p>Et</p><p>To</p><p>Tre</p>');
    collect();
    document.querySelectorAll('p')[1].remove();

    expect(() => run(applyTranslationsScript(['One', 'Two', 'Three']))).not.toThrow();
    expect(document.body.innerHTML).toBe('<p>One</p><p>Three</p>');
  });

  it('collects by itself on a page that was reloaded since', () => {
    freshPage(GREETING);

    run(applyTranslationsScript(['Hi', 'dear', 'friend,', 'Thanks for last time.']));

    expect(document.body.innerHTML).toBe('<p>Hi <b>dear</b> friend,</p>\n  <p>Thanks for last time.</p>');
  });

  it('writes markup-like translations as text', () => {
    freshPage('<p>Hej</p>');
    collect();

    run(applyTranslationsScript(['"</script><img src=x onerror=alert(1)>\\\'']));

    expect(document.querySelector('p')!.textContent).toBe('"</script><img src=x onerror=alert(1)>\\\'');
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('restoreOriginalScript', () => {
  it('puts every original back', () => {
    freshPage(GREETING);
    collect();
    run(applyTranslationsScript(['Hi', 'dear', 'friend,', 'Thanks for last time.']));

    run(restoreOriginalScript());

    expect(document.body.innerHTML).toBe(GREETING);
  });

  it('lets the message be translated again after a restore', () => {
    freshPage(GREETING);
    collect();
    run(applyTranslationsScript(['Hi', 'dear', 'friend,', 'Thanks for last time.']));
    run(restoreOriginalScript());

    run(applyTranslationsScript(['Hello', 'dear', 'friend,', 'Thanks.']));
    expect(document.body.innerHTML).toBe('<p>Hello <b>dear</b> friend,</p>\n  <p>Thanks.</p>');

    run(restoreOriginalScript());
    expect(collect()).toEqual(['Hej', 'kære', 'ven,', 'Tak for sidst.']);
    run(applyTranslationsScript(['Hey', 'dear', 'friend,', 'Thanks!']));
    expect(document.body.innerHTML).toBe('<p>Hey <b>dear</b> friend,</p>\n  <p>Thanks!</p>');
  });

  it('restores the original on a page that names an element like the stored texts', () => {
    freshPage(GREETING);
    nameAnElementLikeWebKit('textNodesForTranslation');
    const original = document.body.innerHTML;
    collect();
    run(applyTranslationsScript(['Hi', 'dear', 'friend,', 'Thanks for last time.']));

    run(restoreOriginalScript());

    expect(document.body.innerHTML).toBe(original);
  });

  it('does nothing on a page that was never translated', () => {
    freshPage(GREETING);

    expect(() => run(restoreOriginalScript())).not.toThrow();
    expect(document.body.innerHTML).toBe(GREETING);
  });
});

describe('parseCollectedTexts', () => {
  it('reads an array of texts and nothing else', () => {
    expect(parseCollectedTexts('["Hej","ven"]')).toEqual(['Hej', 'ven']);
    expect(parseCollectedTexts('not json')).toEqual([]);
    expect(parseCollectedTexts('{"texts":["Hej"]}')).toEqual([]);
    expect(parseCollectedTexts('["Hej",1]')).toEqual([]);
  });
});
