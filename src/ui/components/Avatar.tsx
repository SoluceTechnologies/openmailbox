import React, { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { File } from 'expo-file-system';
import { useTheme } from 'expo-router';
import { Building2 } from 'lucide-react-native';
import Typography from './Typography';

const svgs = new Map<string, string | null>();
const ENCODED_WHITESPACE = /&#(?:x0*(?:9|a|d|20)|0*(?:9|10|13|32));/gi;

function svgAt(uri: string): string | null {
  if (!svgs.has(uri)) {
    try {
      svgs.set(uri, new File(uri).textSync().replace(ENCODED_WHITESPACE, ' '));
    } catch {
      svgs.set(uri, null);
    }
  }
  return svgs.get(uri) ?? null;
}

interface AvatarProps {
  uri?: string | null;
  name?: string;
  size?: number;
  color?: string;
  shape?: 'circle' | 'rounded';
  business?: boolean;
}

function initials(name?: string): string {
  if (!name) return '?';
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');
}

const BUSINESS_COLOR = '#8E9DB5';
const ROUNDED_RATIO = 0.225;

function Avatar({ uri, name, size = 40, color, shape = 'circle', business = false }: AvatarProps) {
  const { colors } = useTheme();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const radius = shape === 'rounded' ? size * ROUNDED_RATIO : size / 2;

  const svg = uri && uri !== failedUri && uri.endsWith('.svg') ? svgAt(uri) : null;
  if (svg) {
    return (
      <View
        testID="avatar-picture"
        style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden', backgroundColor: '#ffffff', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}
      >
        <SvgXml xml={svg} width={size} height={size} onError={() => setFailedUri(uri ?? null)} />
      </View>
    );
  }

  if (uri && uri !== failedUri && !uri.endsWith('.svg')) {
    return (
      <Image
        testID="avatar-picture"
        source={{ uri }}
        onError={() => setFailedUri(uri)}
        style={{ width: size, height: size, borderRadius: radius, backgroundColor: '#ffffff', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}
      />
    );
  }

  if (business) {
    return (
      <View
        testID="avatar-business"
        style={{ width: size, height: size, borderRadius: radius, backgroundColor: BUSINESS_COLOR, alignItems: 'center', justifyContent: 'center' }}
      >
        <Building2 size={size * 0.5} color="#ffffff" strokeWidth={2} />
      </View>
    );
  }

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: color ?? colors.primary,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Typography variant="body2" color="light" style={{ fontSize: size * 0.4, lineHeight: size }}>
        {initials(name)}
      </Typography>
    </View>
  );
}

export default React.memo(Avatar);
