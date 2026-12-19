import { memo } from 'react';

import { avatarColor } from '@/theme';
import { Avatar } from '@/ui/components';

import { useAvatar } from './useAvatar';

interface ContactAvatarProps {
  email?: string;
  name: string;
  size?: number;
  business?: boolean;
}

export const ContactAvatar = memo(function ContactAvatar({ email, name, size, business }: ContactAvatarProps) {
  const uri = useAvatar(email);
  return <Avatar uri={uri} name={name} size={size} color={avatarColor(email ?? name)} shape={business ? 'rounded' : 'circle'} business={business} />;
});
