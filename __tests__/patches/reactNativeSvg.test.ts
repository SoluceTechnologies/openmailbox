const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');

test('a malformed length in a sender logo is read without throwing on Android', () => {
  const source = readFileSync('node_modules/react-native-svg/android/src/main/java/com/horcrux/svg/SVGLength.java', 'utf8');
  expect(source).toMatch(/catch \(NumberFormatException/);
  expect(source).not.toMatch(/value = Double\.valueOf\(/);
});
