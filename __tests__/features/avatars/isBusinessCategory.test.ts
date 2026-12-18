import { Category } from '@openmailbox/mail-core';

import { isBusinessCategory } from '@/features/avatars/isBusinessCategory';

describe('isBusinessCategory', () => {
  it('treats transactions, updates and promotions as businesses', () => {
    expect(isBusinessCategory(Category.Transactions)).toBe(true);
    expect(isBusinessCategory(Category.Updates)).toBe(true);
    expect(isBusinessCategory(Category.Promotions)).toBe(true);
  });

  it('treats primary and unknown as people', () => {
    expect(isBusinessCategory(Category.Primary)).toBe(false);
    expect(isBusinessCategory(undefined)).toBe(false);
  });
});
