import { AppRegistry } from 'react-native';

import './src/services/backgroundCheck';
import './src/services/notificationActions';
import { runPushTask } from './src/services/push';
import 'expo-router/entry';

AppRegistry.registerHeadlessTask('OpenMailboxPush', () => runPushTask);
