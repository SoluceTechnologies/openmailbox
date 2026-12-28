const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');

const source = (name: string) => readFileSync(`node_modules/react-native-svg/android/src/main/java/com/horcrux/svg/${name}.java`, 'utf8');

describe('a malformed sender logo on Android', () => {
  it('has its lengths read without throwing', () => {
    expect(source('SVGLength')).toMatch(/catch \(NumberFormatException/);
    expect(source('SVGLength')).not.toMatch(/Double\.valueOf\(/);
    expect(source('PropHelper')).not.toMatch(/Double\.valueOf\(/);
  });

  it('has its marker angles read without throwing', () => {
    expect(source('MarkerView')).toContain('SVGLength.parse(mOrient)');
  });

  it('draws nothing for a path it cannot read', () => {
    expect(source('PathView')).toMatch(/try \{\s+mPath = PathParser\.parse\(d\);/);
  });
});
