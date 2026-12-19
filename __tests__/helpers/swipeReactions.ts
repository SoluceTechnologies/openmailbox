import { useRef, useState } from 'react';
import { act } from '@testing-library/react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import type { ReactTestInstance } from 'react-test-renderer';

type Reaction = { prepare: () => unknown; react: (now: unknown, before: unknown) => void; last: unknown };

const reanimated = jest.requireMock<{
  useSharedValue: (initial: unknown) => { value: unknown };
  useAnimatedReaction: (prepare: () => unknown, react: (now: unknown, before: unknown) => void) => void;
  measure: () => unknown;
}>('react-native-reanimated');

export function runAnimatedReactions() {
  const reactions = new Set<Reaction>();
  jest.spyOn(reanimated, 'useSharedValue').mockImplementation((initial) => useState(() => ({ value: initial }))[0]);
  jest.spyOn(reanimated, 'useAnimatedReaction').mockImplementation((prepare, react) => {
    const reaction = useRef<Reaction | null>(null);
    reaction.current ??= { prepare, react, last: null };
    reactions.add(Object.assign(reaction.current, { prepare, react }));
  });
  return () => {
    for (const reaction of reactions) {
      const now = reaction.prepare();
      if (now === reaction.last) continue;
      const before = reaction.last;
      reaction.last = now;
      reaction.react(now, before);
    }
  };
}

export function trailingBandOffsetAfterDrag(
  item: ReactTestInstance,
  frame: { pageY: number; height: number },
  flushReactions: () => void,
) {
  jest.spyOn(reanimated, 'measure').mockReturnValue({ ...frame, width: 390 });
  act(() => item.findByType(ReanimatedSwipeable).props.onSwipeableOpenStartDrag());
  const band = item.find((node) => node.props.side === 'right' && node.props.offset !== undefined);
  band.props.translation.value = -30;
  flushReactions();
  const offset = band.props.offset.value;
  band.props.translation.value = 0;
  flushReactions();
  return offset;
}
