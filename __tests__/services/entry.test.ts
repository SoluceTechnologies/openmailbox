import { AppRegistry } from 'react-native';
import * as TaskManager from 'expo-task-manager';

import { main } from '../../package.json';

jest.mock('expo-router/entry', () => ({}));

describe('app entry', () => {
  it('defines the new mail task before any screen loads, for launches without the UI', () => {
    expect(main).toBe('index.ts');
    jest.isolateModules(() => {
      require('../../index');
    });
    expect(TaskManager.defineTask).toHaveBeenCalledWith('openmailbox-new-mail', expect.any(Function));
  });

  it('registers the headless push task that Android starts without the UI', () => {
    let register: jest.SpyInstance | undefined;
    jest.isolateModules(() => {
      register = jest.spyOn(require('react-native').AppRegistry as typeof AppRegistry, 'registerHeadlessTask');
      require('../../index');
    });
    expect(register).toHaveBeenCalledWith('OpenMailboxPush', expect.any(Function));
  });
});
