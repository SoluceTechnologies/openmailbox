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

  it('slides the row off its side and collapses it before the removal settles', async () => {
    const { result } = renderHook(() => useRemoval('thread-1'));
    act(() => result.current.onLayout(layoutOfHeight(88)));
    await act(() => result.current.remove('right'));
    expect(result.current.removing.current).toBe(true);
    expect(animatedStyle()).toEqual({ height: 0, transform: [{ translateX: -Dimensions.get('window').width }] });
  });

  it('puts a recycled row back to full height without offset when its key changes', async () => {
    const { result, rerender } = renderHook(({ removalKey }: { removalKey: string }) => useRemoval(removalKey), { initialProps: { removalKey: 'thread-1' } });
    act(() => result.current.onLayout(layoutOfHeight(88)));
    await act(() => result.current.remove('left'));
    expect(animatedStyle()).toEqual({ height: 0, transform: [{ translateX: Dimensions.get('window').width }] });
    rerender({ removalKey: 'thread-2' });
    expect(animatedStyle()).toEqual({ height: 'auto', transform: [{ translateX: 0 }] });
    expect(result.current.removing.current).toBe(false);
  });

  it('puts the row back when it is restored after sliding away', async () => {
    const { result } = renderHook(() => useRemoval('thread-1'));
    act(() => result.current.onLayout(layoutOfHeight(88)));
    await act(() => result.current.remove('right'));
    act(() => result.current.restore());
    expect(animatedStyle()).toEqual({ height: 'auto', transform: [{ translateX: 0 }] });
    expect(result.current.removing.current).toBe(false);
  });
});
