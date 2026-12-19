import { useState } from 'react';
import { Dimensions } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';

import { useRemoval } from '@/features/threads/useRemoval';

const reanimated = jest.requireMock<{
  useSharedValue: (initial: unknown) => { value: unknown };
  useAnimatedStyle: (updater: () => object) => object;
  withTiming: (target: number, config?: object, callback?: (finished: boolean) => void) => number;
  measure: (ref: unknown) => { height: number } | null;
}>('react-native-reanimated');

const ROW_FRAME = { x: 0, y: 0, width: 390, height: 88, pageX: 0, pageY: 120 };

let animatedStyle: () => object = () => ({});

describe('useRemoval', () => {
  beforeEach(() => {
    jest.spyOn(reanimated, 'useSharedValue').mockImplementation((initial) => useState(() => ({ value: initial }))[0]);
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      animatedStyle = updater;
      return {};
    });
    jest.spyOn(reanimated, 'measure').mockReturnValue(ROW_FRAME);
  });
  afterEach(() => jest.restoreAllMocks());

  it('collapses the row from the height it measures once the row has slid off its side', async () => {
    const stylesWhenAnimationsStart: object[] = [];
    jest.spyOn(reanimated, 'withTiming').mockImplementation((target, _config, callback) => {
      stylesWhenAnimationsStart.push(animatedStyle());
      callback?.(true);
      return target;
    });
    const { result } = renderHook(() => useRemoval('thread-1'));
    await act(() => result.current.remove('right'));
    expect(reanimated.measure).toHaveBeenCalledWith(result.current.ref);
    expect(stylesWhenAnimationsStart[1]).toMatchObject({ height: ROW_FRAME.height });
    expect(result.current.removing.current).toBe(true);
    expect(animatedStyle()).toEqual({ height: 0, transform: [{ translateX: -Dimensions.get('window').width }] });
  });

  it('puts a recycled row back to full height without offset when its key changes', async () => {
    const { result, rerender } = renderHook(({ removalKey }: { removalKey: string }) => useRemoval(removalKey), { initialProps: { removalKey: 'thread-1' } });
    await act(() => result.current.remove('left'));
    expect(animatedStyle()).toEqual({ height: 0, transform: [{ translateX: Dimensions.get('window').width }] });
    rerender({ removalKey: 'thread-2' });
    expect(animatedStyle()).toEqual({ height: 'auto', transform: [{ translateX: 0 }] });
    expect(result.current.removing.current).toBe(false);
  });

  it('puts the row back when it is restored after sliding away', async () => {
    const { result } = renderHook(() => useRemoval('thread-1'));
    await act(() => result.current.remove('right'));
    act(() => result.current.restore());
    expect(animatedStyle()).toEqual({ height: 'auto', transform: [{ translateX: 0 }] });
    expect(result.current.removing.current).toBe(false);
  });
});
