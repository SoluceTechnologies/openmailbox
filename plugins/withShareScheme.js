const fs = require('fs');
const path = require('path');
const { AndroidConfig, withFinalizedMod, withStringsXml } = require('expo/config-plugins');

const SHARE_EXTENSION_SCHEME = /(<key>MainTargetUrlScheme<\/key>\s*)<array>[\s\S]*?<\/array>/;

function withShareScheme(config) {
  const scheme = Array.isArray(config.scheme) ? config.scheme[0] : config.scheme;
  if (!scheme) throw new Error('expo-sharing needs an app scheme to open the app');
  const withAndroidScheme = withStringsXml(config, (strings) => {
    strings.modResults = AndroidConfig.Strings.setStringItem(
      [{ $: { name: 'share_into_scheme', translatable: 'false' }, _: scheme }],
      strings.modResults,
    );
    return strings;
  });
  return withFinalizedMod(withAndroidScheme, [
    'ios',
    async (finalized) => {
      const plist = path.join(finalized.modRequest.platformProjectRoot, 'expo-sharing-extension', 'Info.plist');
      const contents = await fs.promises.readFile(plist, 'utf8');
      await fs.promises.writeFile(plist, contents.replace(SHARE_EXTENSION_SCHEME, `$1<string>${scheme}</string>`));
      return finalized;
    },
  ]);
}

module.exports = withShareScheme;
