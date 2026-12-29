import React from 'react';
import { Pressable, PressableProps } from 'react-native';
import Reanimated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';

import { useSettingsStore } from '@/stores/settingsStore';
import { haptic } from '@/utils/haptics';

const AnimatedPressableBase = Reanimated.createAnimatedComponent(Pressable);

type AnimatedPressableProps = PressableProps & {
  scaleTo?: number;
  opacityTo?: number;
  animated?: boolean;
  hapticFeedback?: Haptics.ImpactFeedbackStyle;
};

function AnimatedPressable({
  scaleTo = 0.97,
  opacityTo,
  animated = true,
  hapticFeedback,
  onPressIn,
  onPressOut,
  children,
  ...rest
}: AnimatedPressableProps) {
  const scale = useSharedValue(1);
  const reduceMotion = useSettingsStore((state) => state.reduceMotion);

  const shouldAnimate = animated && !reduceMotion;

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <AnimatedPressableBase
      {...rest}
      style={[rest.style as object, animatedStyle]}
      onPressIn={(event) => {
        if (shouldAnimate) scale.value = withTiming(scaleTo, { duration: 100 });
        if (hapticFeedback) haptic(hapticFeedback);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        if (shouldAnimate) scale.value = withTiming(1, { duration: 100 });
        onPressOut?.(event);
      }}
    >
      {children}
    </AnimatedPressableBase>
  );
}

export default React.memo(AnimatedPressable);
