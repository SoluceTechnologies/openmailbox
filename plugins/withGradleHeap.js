const { withGradleProperties } = require('expo/config-plugins');

function withGradleHeap(config) {
  return withGradleProperties(config, (gradle) => {
    gradle.modResults = gradle.modResults.filter((item) => !(item.type === 'property' && item.key === 'org.gradle.jvmargs'));
    gradle.modResults.push({ type: 'property', key: 'org.gradle.jvmargs', value: '-Xmx6g -XX:MaxMetaspaceSize=1g' });
    return gradle;
  });
}

module.exports = withGradleHeap;
