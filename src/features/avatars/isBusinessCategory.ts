import { Category } from '@openmailbox/mail-core';

export function isBusinessCategory(category: Category | undefined): boolean {
  return category !== undefined && category !== Category.Primary;
}
