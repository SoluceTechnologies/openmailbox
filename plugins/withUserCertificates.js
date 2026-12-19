const fs = require('fs');
const path = require('path');
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const SOURCE_SETS = [
  { name: 'main', cleartextTrafficPermitted: false },
  { name: 'debug', cleartextTrafficPermitted: true },
  { name: 'debugOptimized', cleartextTrafficPermitted: true },
];

function networkSecurityConfig({ cleartextTrafficPermitted }) {
  const cleartext = cleartextTrafficPermitted ? ' cleartextTrafficPermitted="true"' : '';
  return `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config${cleartext}>
    <trust-anchors>
      <certificates src="system" />
      <certificates src="user" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;
}

function withUserCertificates(config) {
  const withAttribute = withAndroidManifest(config, (manifest) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest.modResults);
    application.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return manifest;
  });
  return withDangerousMod(withAttribute, [
    'android',
    async (dangerous) => {
      const sources = path.join(dangerous.modRequest.platformProjectRoot, 'app', 'src');
      await Promise.all(
        SOURCE_SETS.map(async (sourceSet) => {
          const directory = path.join(sources, sourceSet.name, 'res', 'xml');
          await fs.promises.mkdir(directory, { recursive: true });
          await fs.promises.writeFile(path.join(directory, 'network_security_config.xml'), networkSecurityConfig(sourceSet));
        }),
      );
      return dangerous;
    },
  ]);
}

module.exports = withUserCertificates;
