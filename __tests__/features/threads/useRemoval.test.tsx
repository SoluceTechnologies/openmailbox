import { useState } from 'react';
import { Dimensions, type LayoutChangeEvent } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';

import { useRemoval } from '@/features/threads/useRemoval';

const reanimated = jest.requireMock<{
  useSharedValue: (initial: unknown) => { value: unknown };
  useAnimatedStyle: (updater: () => object) => object;
}>('react-native-reanimated');

let animatedStyle: () => object = () => ({});

const layoutOfHeight = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } }) as LayoutChangeEvent;

describe('useRemoval', () => {
  beforeEach(() => {
    jest.spyOn(reanimated, 'useSharedValue').mockImplementation((initial) => useState(() => ({ value: initial }))[0]);
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      animatedStyle = updater;
      return {};
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('slides the row off its side and collapses it before running the action once', () => {
    const { result } = renderHook(() => useRemoval('thread-1'));
    act(() => result.current.onLayout(layoutOfHeight(88)));
    const then = jest.fn();
    act(() => result.current.remove('right', then));
    expect(then).toHaveBeenCalledTimes(1);
    expect(animatedStyle()).toEqual({ height: 0, transform: [{ translateX: -Dimensions.get('window').width }] });
  });

  it('puts a recycled row back to full height without offset when its key changes', () => {
    const { result, rerender } = renderHook(({ removalKey }: { removalKey: string }) => useRemoval(removalKey), { initialProps: { removalKey: 'thread-1' } });
    act(() => result.current.onLayout(layoutOfHeight(88)));
    act(() => result.current.remove('left', jest.fn()));
    expect(animatedStyle()).toEqual({ height: 0, transform: [{ translateX: Dimensions.get('window').width }] });
    rerender({ removalKey: 'thread-2' });
    expect(animatedStyle()).toEqual({ height: 'auto', transform: [{ translateX: 0 }] });
  });

  it('puts the row back when the action keeps it', async () => {
    const { result } = renderHook(() => useRemoval('thread-1'));
    act(() => result.current.onLayout(layoutOfHeight(88)));
    await act(async () => result.current.remove('right', async () => false));
    expect(animatedStyle()).toEqual({ height: 'auto', transform: [{ translateX: 0 }] });
  });
});
