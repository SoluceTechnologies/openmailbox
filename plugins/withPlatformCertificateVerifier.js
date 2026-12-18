const fs = require('fs');
const path = require('path');
const { AndroidConfig, withAndroidManifest, withDangerousMod, withProjectBuildGradle } = require('expo/config-plugins');

const ALL_PROJECTS_REPOSITORIES = 'allprojects {\n  repositories {\n';

const VERIFIER_REPOSITORY = `    exclusiveContent {
      forRepository {
        maven { url 'https://github.com/rustls/rustls-platform-verifier/raw/maven-archive/android-release-support/maven/' }
      }
      filter { includeGroup 'org.rustls' }
    }
`;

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

function withVerifierRepository(config) {
  return withProjectBuildGradle(config, (gradle) => {
    const contents = gradle.modResults.contents;
    if (contents.includes("includeGroup 'org.rustls'")) return gradle;
    if (!contents.includes(ALL_PROJECTS_REPOSITORIES)) {
      throw new Error('The project build.gradle has no allprojects repositories to add the certificate verifier to');
    }
    gradle.modResults.contents = contents.replace(ALL_PROJECTS_REPOSITORIES, ALL_PROJECTS_REPOSITORIES + VERIFIER_REPOSITORY);
    return gradle;
  });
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

function withPlatformCertificateVerifier(config) {
  return withUserCertificates(withVerifierRepository(config));
}

module.exports = withPlatformCertificateVerifier;
