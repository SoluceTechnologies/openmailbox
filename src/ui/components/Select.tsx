import { useRef, useState, type ReactNode } from 'react';
import { View, Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, type ViewStyle } from 'react-native';
import { Check } from 'lucide-react-native';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useTheme } from 'expo-router';

import Typography from './Typography';
import AnimatedPressable from './AnimatedPressable';

const LIQUID_GLASS = isLiquidGlassAvailable();

export interface SelectOption<T> {
  value: T;
  label: string;
  leading?: (size: number) => ReactNode;
  description?: string;
}

interface SelectProps<T> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  variant?: 'row' | 'icon';
  icon?: (color: string) => ReactNode;
  glass?: boolean;
  accessibilityLabel?: string;
  trigger?: ReactNode;
  header?: ReactNode;
}

const ROW_HEIGHT = 58;
const MAX_VISIBLE = 5;
const MAX_LIST_HEIGHT = ROW_HEIGHT * MAX_VISIBLE;
const ICON_DROPDOWN_WIDTH = 240;
const HEADER_HEIGHT = 40;

type Anchor = { x: number; y: number; width: number; height: number };

function dropdownPosition(anchor: Anchor | null, variant: 'row' | 'icon', hasHeader: boolean, windowHeight: number): ViewStyle {
  if (!anchor) return { top: 120, left: 16, right: 16 };
  const below = anchor.y + anchor.height + 8;
  const opensUp = below + MAX_LIST_HEIGHT + (hasHeader ? HEADER_HEIGHT : 0) > windowHeight;
  const vertical = opensUp ? { bottom: windowHeight - anchor.y + 8 } : { top: below };
  if (variant === 'row') return { ...vertical, left: anchor.x, width: anchor.width };
  return { ...vertical, left: Math.max(8, anchor.x + anchor.width - ICON_DROPDOWN_WIDTH), width: ICON_DROPDOWN_WIDTH };
}

function Select<T>({
  value, options, onChange, variant = 'row', icon, glass = false, accessibilityLabel, trigger, header,
}: SelectProps<T>) {
  const { colors, dark } = useTheme();
  const onGlass = glass && LIQUID_GLASS;
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const triggerRef = useRef<View>(null);
  const { height: windowHeight } = useWindowDimensions();

  function toggle() {
    triggerRef.current?.measureInWindow?.((x, y, width, height) => setAnchor({ x, y, width, height }));
    setOpen((current) => !current);
  }

  function select(next: T) {
    setOpen(false);
    if (next !== value) onChange(next);
  }

  const position = dropdownPosition(anchor, variant, header !== undefined, windowHeight);

  return (
    <View>
      <View ref={triggerRef} collapsable={false}>
        {trigger ? (
          <AnimatedPressable
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            accessibilityState={{ expanded: open }}
            onPress={toggle}
          >
            {trigger}
          </AnimatedPressable>
        ) : variant === 'icon' ? (
          <AnimatedPressable
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            accessibilityState={{ expanded: open }}
            hitSlop={10}
            onPress={toggle}
          >
            <View
              style={[
                styles.iconButton,
                {
                  backgroundColor: onGlass ? 'transparent' : colors.surface,
                  borderWidth: onGlass ? 0 : 1.5,
                  borderColor: colors.border,
                },
              ]}
            >
              {onGlass && (
                <GlassView
                  key={dark ? 'dark' : 'light'}
                  glassEffectStyle="regular"
                  colorScheme={dark ? 'dark' : 'light'}
                  isInteractive
                  style={[StyleSheet.absoluteFill, styles.iconGlass]}
                />
              )}
              {icon?.(colors.text)}
            </View>
          </AnimatedPressable>
        ) : null}
      </View>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
        <View style={[styles.dropdown, position, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          {header ? <View style={[styles.header, { borderBottomColor: colors.border }]}>{header}</View> : null}
          <ScrollView style={{ maxHeight: MAX_LIST_HEIGHT }} bounces={false}>
            {options.map((option, index) => (
              <AnimatedPressable
                key={String(option.value)}
                accessibilityRole="button"
                accessibilityState={{ selected: option.value === value }}
                style={[
                  styles.option,
                  index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                ]}
                onPress={() => select(option.value)}
              >
                {option.leading?.(30)}
                <View style={[styles.optionBody, option.leading && styles.optionBodyIndent]}>
                  <View style={styles.optionMain}>
                    <Typography variant="body1" color="text">
                      {option.label}
                    </Typography>
                  </View>
                  {option.description ? (
                    <Typography variant="caption" color="secondary" nowrap style={styles.optionDescription}>
                      {option.description}
                    </Typography>
                  ) : null}
                </View>
                {option.value === value && <Check size={20} color={colors.primary} />}
              </AnimatedPressable>
            ))}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  iconGlass: { borderRadius: 20 },
  dropdown: {
    position: 'absolute',
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
    elevation: 8,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  optionBody: { flex: 1 },
  optionBodyIndent: { marginLeft: 14 },
  optionMain: { flexDirection: 'row', alignItems: 'center' },
  optionDescription: { marginTop: 2 },
  header: { minHeight: HEADER_HEIGHT, justifyContent: 'center', paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
});

export default Select;
