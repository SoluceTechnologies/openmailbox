import type { ComponentRef, RefObject } from 'react';
import type WebView from 'react-native-webview';

const BROKEN_IMAGE_MESSAGE = 'broken-image:';
const MAX_REFETCHED_IMAGE_BYTES = 5 * 1024 * 1024;

export const ADAPT_COLOR = `
function adaptColor(color, background) {
  if (color.indexOf('rgb') !== 0) return null;
  var channels = color.match(/[\\d.]+/g);
  var alpha = channels.length > 3 ? Number(channels[3]) : 1;
  if (alpha === 0) return null;
  var r = channels[0] / 255, g = channels[1] / 255, b = channels[2] / 255;
  var luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (background !== (luma > 0.5)) return null;
  var max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min, sum = max + min;
  var hue = 0, saturation = 0;
  if (delta) {
    saturation = delta / (sum > 1 ? 2 - sum : sum);
    hue = max === r ? (g - b) / delta + (g < b ? 6 : 0) : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  }
  var lightness = background ? 0.11 + (1 - luma) * 0.48 : 0.95 - luma * 0.7;
  return 'hsla(' + Math.round(hue * 60) + ', ' + Math.round(saturation * 100) + '%, ' + Math.round(lightness * 100) + '%, ' + alpha + ')';
}
`;

export const DARKEN_SCRIPT = `
  ${ADAPT_COLOR}
  function apply(changes) {
    changes.forEach(function (change) {
      if (change[2]) change[0].style.setProperty(change[1], change[2], 'important');
    });
  }
  function darken() {
    var changes = [];
    Array.prototype.forEach.call(document.querySelectorAll('body, body *'), function (element) {
      var style = getComputedStyle(element);
      changes.push([element, 'color', adaptColor(style.color, false)]);
      changes.push([element, 'background-color', adaptColor(style.backgroundColor, true)]);
      ['top', 'right', 'bottom', 'left'].forEach(function (side) {
        if (parseFloat(style.getPropertyValue('border-' + side + '-width'))) {
          changes.push([element, 'border-' + side + '-color', adaptColor(style.getPropertyValue('border-' + side + '-color'), true)]);
        }
      });
    });
    apply(changes);
  }
`;

export const REPORT_BROKEN_IMAGES = `
  function reportBrokenImage(image) {
    if (image.dataset.reported || !/^https?:/i.test(image.src)) return;
    image.dataset.reported = '1';
    window.ReactNativeWebView.postMessage('${BROKEN_IMAGE_MESSAGE}' + image.src);
  }
  Array.prototype.forEach.call(document.images, function (image) {
    if (image.complete && image.naturalWidth === 0) reportBrokenImage(image);
    else image.addEventListener('error', function () { reportBrokenImage(image); });
  });
`;

export async function fetchImageAsDataUri(url: string): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) return null;
    const image = await response.blob();
    if (!image.type.startsWith('image/') || image.size > MAX_REFETCHED_IMAGE_BYTES) return null;
    return await new Promise((resolve) => {
      const fileReader = new FileReader();
      fileReader.onload = () => resolve(typeof fileReader.result === 'string' ? fileReader.result : null);
      fileReader.onerror = () => resolve(null);
      fileReader.readAsDataURL(image);
    });
  } catch {
    return null;
  }
}

const replaceImageSource = (url: string, dataUri: string) => `
Array.prototype.forEach.call(document.images, function (image) {
  if (image.src === ${JSON.stringify(url)}) image.src = ${JSON.stringify(dataUri)};
});
true;
`;

export function refetchBrokenImage(
  message: string,
  allowRemoteContent: boolean,
  view: RefObject<ComponentRef<typeof WebView> | null>,
): boolean {
  if (!message.startsWith(BROKEN_IMAGE_MESSAGE)) return false;
  if (!allowRemoteContent) return true;
  const url = message.slice(BROKEN_IMAGE_MESSAGE.length);
  fetchImageAsDataUri(url).then((dataUri) => {
    if (dataUri) view.current?.injectJavaScript(replaceImageSource(url, dataUri));
  });
  return true;
}
