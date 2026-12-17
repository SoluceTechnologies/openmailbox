import { useCallback, useLayoutEffect, useRef } from 'react';
import { Dimensions, type LayoutChangeEvent } from 'react-native';
import { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import type { Side } from './components/SwipeActions';

const AUTO_HEIGHT = -1;
const SLIDE_DURATION = 180;
const COLLAPSE_DURATION = 200;

export function useRemoval(key: string) {
  const offset = useSharedValue(0);
  const height = useSharedValue(AUTO_HEIGHT);
  const measuredHeight = useRef(0);
  const removing = useRef(false);

  const restore = useCallback(() => {
    if (!removing.current) return;
    removing.current = false;
    offset.value = 0;
    height.value = AUTO_HEIGHT;
  }, [offset, height]);

  useLayoutEffect(restore, [key, restore]);

  const style = useAnimatedStyle(() => ({
    height: height.value === AUTO_HEIGHT ? 'auto' : height.value,
    transform: [{ translateX: offset.value }],
  }));

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    measuredHeight.current = event.nativeEvent.layout.height;
  }, []);

  const remove = useCallback(
    (side: Side, then: () => unknown) => {
      if (removing.current) return;
      removing.current = true;
      const from = measuredHeight.current;
      const distance = Dimensions.get('window').width;
      const finish = () => {
        Promise.resolve(then()).then((done) => {
          if (done === false) restore();
        });
      };
      offset.value = withTiming(side === 'right' ? -distance : distance, { duration: SLIDE_DURATION }, (slid) => {
        if (!slid) {
          scheduleOnRN(finish);
          return;
        }
        height.value = from;
        height.value = withTiming(0, { duration: COLLAPSE_DURATION }, () => scheduleOnRN(finish));
      });
    },
    [offset, height, restore],
  );

  return { style, onLayout, remove };
}
