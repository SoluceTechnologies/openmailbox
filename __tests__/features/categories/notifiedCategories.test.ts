import { Category } from '@openmailbox/mail-core';

import { notifiedCategories, withNotifiedCategory } from '@/features/categories/categories';

describe('notified categories', () => {
  it('notifies Primary and Transactions of an account until it chooses otherwise', () => {
    expect(notifiedCategories({}, 'account-1')).toEqual([Category.Primary, Category.Transactions]);
    expect(notifiedCategories({ 'account-1': [] }, 'account-1')).toEqual([]);
  });

  it('adds and removes a category in the inbox order', () => {
    const chosen = withNotifiedCategory([Category.Primary, Category.Transactions], Category.Promotions, true);
    expect(chosen).toEqual([Category.Primary, Category.Transactions, Category.Promotions]);
    expect(withNotifiedCategory(chosen, Category.Primary, false)).toEqual([Category.Transactions, Category.Promotions]);
  });
});
