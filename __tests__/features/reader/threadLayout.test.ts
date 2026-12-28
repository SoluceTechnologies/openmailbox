import { layoutThread, openingState, type ThreadItem } from '@/features/reader/threadLayout';

import { makeEmail } from '../../helpers/fixtures';

function buildThread(count: number, unreadIds: string[] = []) {
  return Array.from({ length: count }, (_, index) =>
    makeEmail({ id: `e${index + 1}`, isSeen: !unreadIds.includes(`e${index + 1}`) }),
  );
}

function describeItems(items: ThreadItem[]) {
  return items.map((item) =>
    item.kind === 'message' ? item.email.id : `fold:${item.emailIds.join(',')}`,
  );
}

function layoutAtOpening(emails: ReturnType<typeof buildThread>, unfolded = new Set<string>()) {
  return describeItems(layoutThread(emails, openingState(emails).pinned, unfolded));
}

describe('layoutThread', () => {
  it('folds the older read messages between the first and the last three', () => {
    expect(layoutAtOpening(buildThread(10))).toEqual([
      'e1',
      'fold:e2,e3,e4,e5,e6,e7',
      'e8',
      'e9',
      'e10',
    ]);
  });

  it('keeps unread messages visible and leaves runs of two as messages', () => {
    expect(layoutAtOpening(buildThread(10, ['e5']))).toEqual([
      'e1',
      'fold:e2,e3,e4',
      'e5',
      'e6',
      'e7',
      'e8',
      'e9',
      'e10',
    ]);
  });

  it('does not fold a single hidden message', () => {
    expect(layoutAtOpening(buildThread(5))).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);
  });

  it('keys a fold by its first email id', () => {
    const items = layoutThread(buildThread(10), openingState(buildThread(10)).pinned, new Set());
    expect(items[1]).toEqual({
      kind: 'fold',
      key: 'e2',
      emailIds: ['e2', 'e3', 'e4', 'e5', 'e6', 'e7'],
    });
  });

  it('renders an unfolded run as messages', () => {
    expect(layoutAtOpening(buildThread(10), new Set(['e2']))).toEqual([
      'e1',
      'e2',
      'e3',
      'e4',
      'e5',
      'e6',
      'e7',
      'e8',
      'e9',
      'e10',
    ]);
  });

  it('keeps a message pinned after opening visible', () => {
    const emails = buildThread(10);
    const pinned = new Set(openingState(emails).pinned).add('e4');
    expect(describeItems(layoutThread(emails, pinned, new Set()))).toEqual([
      'e1',
      'e2',
      'e3',
      'e4',
      'fold:e5,e6,e7',
      'e8',
      'e9',
      'e10',
    ]);
  });

  it('returns nothing for an empty thread', () => {
    expect(layoutThread([], new Set(), new Set())).toEqual([]);
  });
});

describe('openingState', () => {
  it('expands the first and the latest of an all-unread thread and pins everything', () => {
    const emails = buildThread(24, Array.from({ length: 24 }, (_, index) => `e${index + 1}`));
    const state = openingState(emails);
    expect(state.expanded).toEqual(new Set(['e1', 'e24']));
    expect(state.pinned.size).toBe(24);
    expect(state.target).toBe('e1');
  });

  it('expands the opened message as well as a later reply, and frames the opened one', () => {
    const state = openingState(buildThread(8), 'e4');
    expect(state.expanded).toEqual(new Set(['e4', 'e8']));
    expect(state.pinned).toContain('e4');
    expect(state.target).toBe('e4');
  });

  it('still starts reading at the first unread message when the opened one is unread', () => {
    const state = openingState(buildThread(8, ['e5', 'e7']), 'e7');
    expect(state.expanded).toEqual(new Set(['e5', 'e7', 'e8']));
    expect(state.target).toBe('e5');
  });

  it('keeps an opened message that has not been synced yet ready to expand', () => {
    const state = openingState(buildThread(3), 'e4');
    expect(state.expanded).toEqual(new Set(['e3', 'e4']));
    expect(state.target).toBe('e3');
  });

  it('expands only the latest of an all-read thread', () => {
    const state = openingState(buildThread(6));
    expect(state.expanded).toEqual(new Set(['e6']));
    expect(state.target).toBe('e6');
  });

  it('pins the first, the last three and every unread message', () => {
    expect(openingState(buildThread(10, ['e5'])).pinned).toEqual(
      new Set(['e1', 'e5', 'e8', 'e9', 'e10']),
    );
  });

  it('returns empty sets and no target for an empty thread', () => {
    expect(openingState([])).toEqual({ expanded: new Set(), pinned: new Set(), target: undefined });
  });
});
