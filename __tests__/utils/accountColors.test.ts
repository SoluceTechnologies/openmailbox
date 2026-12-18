import { ACCOUNT_COLORS, lightTheme, darkTheme } from '@/theme';

describe('account colors', () => {
  it('never use the color of the unread dot', () => {
    const accountHexes = ACCOUNT_COLORS.map((accountColor) => accountColor.hex.toLowerCase());
    expect(accountHexes).not.toContain(lightTheme.colors.primary.toLowerCase());
    expect(accountHexes).not.toContain(darkTheme.colors.primary.toLowerCase());
  });
});
