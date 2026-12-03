import { requireOptionalNativeModule } from 'expo';

type MailPushModule = {
  start(title: string, text: string, channelName: string, stoppedText: string): boolean;
  stop(): void;
  kick(): void;
  isIgnoringBatteryOptimizations(): boolean;
};

export const MailPush = requireOptionalNativeModule<MailPushModule>('MailPush');
